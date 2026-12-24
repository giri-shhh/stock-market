/**
 * Order Flow's server: the page's only data source, and its host.
 *
 *   GET /api/status                  which provider, its clock, what the last build did
 *   GET /api/market                  the market file: every underlying's nearest-expiry chain
 *   GET /api/market/<date>/<HHMM>    an earlier minute of today (the 15m / 1h windows)
 *   GET /api/futures/<SYMBOL>?session=YYYY-MM-DD   its futures months and 1-minute candles
 *   GET /*                           the built page from dist/ (npm run build)
 *
 * Where the numbers come from is a provider (server/providers): the built-in
 * demo market by default, or a broker adapter chosen with MF_PROVIDER. The
 * collector asks the provider for each underlying's expiries once a session
 * and its nearest live chain each minute, eight at a time, and writes the
 * market file. Futures are read on demand and kept briefly. Session rules
 * (holidays, the close, settled expiries) come from the page's own
 * src/lib/marketSession.ts, so the server and the page never disagree.
 *
 *   PORT=8787  HOST=127.0.0.1  MF_PROVIDER=demo  MF_DATA_DIR=server/data
 *
 * Security. It listens on this machine only (HOST=127.0.0.1) unless told
 * otherwise. MF_BASIC_AUTH=user:password puts every route behind a password.
 * Market routes accept GET and HEAD. The portfolio proxy also forwards its
 * authenticated statement and refresh actions. The futures route reads only the
 * current session; no cross-origin reads unless MF_CORS_ORIGIN names one;
 * strict security headers on every answer; provider errors are logged here,
 * never sent to the browser.
 */
import { serveGlobalIndices } from './globalIndices.mjs';
import { serveStockLogo } from './stockLogos.mjs';
import crypto from 'node:crypto';
import http from 'node:http';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { encodeSeries, marketFile } from './marketFile.mjs';
import { createProvider } from './providers/index.mjs';
import { filterLiveExpiries, getLatestTradingSessionDate, isMarketSessionTime, marketParts } from '../src/lib/marketSession.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT) || 8787;
const HOST = process.env.HOST || '127.0.0.1';
const AUTH = process.env.MF_BASIC_AUTH || '';
const CORS_ORIGIN = process.env.MF_CORS_ORIGIN || '';
const TRADING_API_TARGET = process.env.TRADING_API_TARGET || 'http://127.0.0.1:8080';
if (AUTH && !/^[^:]+:.{8,}$/.test(AUTH)) throw new Error('MF_BASIC_AUTH must be user:password, with a password of at least 8 characters.');
const DATA_DIR = path.resolve(ROOT, process.env.MF_DATA_DIR || 'server/data');
const DIST = path.join(ROOT, 'dist');
const WORKERS = 8;
/** A futures read is kept this long: the page asks again every two minutes. */
const FUTURES_KEEP_MS = 60_000;

const log = (...args) => console.log(new Date().toISOString(), ...args);

const universe = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/underlyings.json'), 'utf8')).underlyings
  .filter(u => u && typeof u.symbol === 'string' && u.lot > 0);
const bySymbol = new Map(universe.map(u => [u.symbol, u]));
// `--recorded` (npm run dev:recorded / start:recorded) and `--archive` (npm run dev:archive) are shortcuts for MF_PROVIDER.
const flagged = ['recorded', 'archive'].find(id => process.argv.includes(`--${id}`));
const provider = createProvider(universe, flagged);
const now = () => (provider.now ? provider.now() : Date.now());
const SCAN_DIR = path.join(DATA_DIR, provider.id);

// ── Collector ─────────────────────────────────────────────────────────────

/** Expiries are read once a session: they change only when a contract lists or expires. */
const ladderCache = { session: '', bySymbol: new Map() };
const state = { ready: false, building: false, latestJson: null, latest: null, lastBuild: null, lastError: null };

const hhmmOf = at => { const p = marketParts(at); return `${String(Math.floor(p.minuteOfDay / 60)).padStart(2, '0')}${String(p.minuteOfDay % 60).padStart(2, '0')}`; };

/** Today's stored minutes, ascending, as [HHMM, epoch ms]: an index beside them, not a read of every file. */
function readMinutes(date) {
  try { return JSON.parse(fs.readFileSync(path.join(SCAN_DIR, date, 'index.json'), 'utf8')); } catch { return []; }
}
function storeMinute(date, at, json) {
  const dir = path.join(SCAN_DIR, date);
  fs.mkdirSync(dir, { recursive: true });
  const hhmm = hhmmOf(at);
  fs.writeFileSync(path.join(dir, `${hhmm}.json`), json);
  const minutes = readMinutes(date).filter(entry => entry[0] !== hhmm);
  minutes.push([hhmm, at]);
  minutes.sort((a, b) => a[1] - b[1]);
  fs.writeFileSync(path.join(dir, 'index.json'), JSON.stringify(minutes));
  return minutes;
}

async function build() {
  if (state.building) return;
  state.building = true;
  const started = Date.now();
  const clock = now();
  const session = getLatestTradingSessionDate(new Date(clock));
  if (ladderCache.session !== session) { ladderCache.session = session; ladderCache.bySymbol.clear(); }
  const series = [];
  const ladders = {};
  const failed = [];
  let firstError = null;
  let cursor = 0;
  const worker = async () => {
    while (cursor < universe.length) {
      const u = universe[cursor++];
      try {
        let ladder = ladderCache.bySymbol.get(u.symbol);
        if (!ladder) {
          ladder = await provider.expiries(u);
          if (ladder.length) ladderCache.bySymbol.set(u.symbol, ladder);
        }
        const live = filterLiveExpiries(ladder, clock);
        ladders[u.symbol] = live;
        if (!live[0]) continue;
        const chain = await provider.optionChain(u, live[0]);
        const encoded = encodeSeries(u, { ...chain, expiry: chain.expiry || live[0] }, now());
        if (encoded) series.push(encoded); else failed.push(u.symbol);
      } catch (error) {
        failed.push(u.symbol);
        firstError ??= String(error?.message || error);
      }
    }
  };
  try {
    await Promise.all(Array.from({ length: WORKERS }, worker));
    if (!series.length) throw new Error(firstError ? `No underlying answered: ${firstError}` : 'No underlying answered.');
    const at = now();
    const sorted = series.sort((a, b) => a.s.localeCompare(b.s));
    // Only a reading taken in session is a minute the windows can measure from.
    const minutes = isMarketSessionTime(at)
      ? storeMinute(session, at, JSON.stringify(marketFile({ at, date: session, series: sorted, minutes: [], ladders })))
      : readMinutes(session);
    const file = marketFile({ at, date: session, series: sorted, minutes, ladders });
    state.latest = file;
    state.latestJson = JSON.stringify(file);
    fs.mkdirSync(SCAN_DIR, { recursive: true });
    fs.writeFileSync(path.join(SCAN_DIR, 'latest.json'), state.latestJson);
    pruneOldDays(session);
    state.lastBuild = { at, ms: Date.now() - started, series: series.length, failed: failed.length, failedSymbols: failed.slice(0, 20), firstError };
    state.lastError = null;
    log(`market file: ${series.length} series, ${failed.length} failed, ${Date.now() - started} ms${firstError ? ` (first error: ${firstError})` : ''}`);
  } catch (error) {
    // The detail (which may quote the provider's own error) stays in this log; the page gets a plain line.
    log('market file failed:', String(error?.message || error));
    state.lastError = { at: Date.now(), message: 'The data provider did not answer. The server log has the detail.' };
  } finally {
    state.building = false;
  }
}

/** Earlier sessions' minutes are never read again: keep today only. */
function pruneOldDays(today) {
  if (!fs.existsSync(SCAN_DIR)) return;
  for (const entry of fs.readdirSync(SCAN_DIR)) {
    if (/^\d{4}-\d{2}-\d{2}$/.test(entry) && entry < today) fs.rmSync(path.join(SCAN_DIR, entry), { recursive: true, force: true });
  }
}

/** Live (in session, or a provider that is always live): every minute, a few seconds past the boundary. Otherwise hourly. */
function schedule(lastAttempt = Date.now()) {
  const clock = Date.now();
  const wait = 60_000 - (clock % 60_000) + 3_000;
  setTimeout(async () => {
    const now = Date.now();
    if (provider.alwaysLive || isMarketSessionTime(now) || now - lastAttempt >= 60 * 60_000) {
      await build();
      schedule(now);
    } else {
      schedule(lastAttempt);
    }
  }, wait);
}

// ── Futures, on demand ──────────────────────────────────────────────────────

const futuresCache = new Map();
async function futuresFor(symbol, session) {
  const key = `${symbol}|${session}`;
  const held = futuresCache.get(key);
  const live = provider.alwaysLive || isMarketSessionTime(Date.now());
  if (held && (!live || Date.now() - held.at < FUTURES_KEEP_MS)) return held.value;
  const value = provider.futures(bySymbol.get(symbol), session).then(months => ({ symbol, session, months }));
  futuresCache.set(key, { at: Date.now(), value });
  value.catch(() => futuresCache.delete(key));
  if (futuresCache.size > 4000) futuresCache.delete(futuresCache.keys().next().value);
  return value;
}

// ── HTTP ──────────────────────────────────────────────────────────────────

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.png': 'image/png', '.webp': 'image/webp', '.woff2': 'font/woff2', '.ico': 'image/x-icon' };

/** Allow same-origin resources and Market Pulse's public quote feed. */
const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': CORS_ORIGIN ? 'cross-origin' : 'same-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self' https://api.coingecko.com; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  ...(CORS_ORIGIN ? { 'Access-Control-Allow-Origin': CORS_ORIGIN, Vary: 'Origin' } : {}),
};

function send(res, status, body, type = 'application/json', extra = {}) {
  res.writeHead(status, { ...SECURITY_HEADERS, 'Content-Type': type, 'Cache-Control': 'no-store', ...extra });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}

function serveFile(res, file, cache = 'no-cache') {
  res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': cache });
  const stream = fs.createReadStream(file);
  stream.on('error', () => res.destroy());
  stream.pipe(res);
}

async function serveTradingData(req, res, path, search) {
  const chat = path === '/api/ai/chat';
  const isStream = chat || path.endsWith('/stream');
  const screener = path.startsWith('/api/v1/screener/');
  const csv = path === '/api/v1/screener/export';
  const portfolio = path.startsWith('/api/v1/portfolio/');
  const pdf = path.startsWith('/api/v1/market/ipos/') && /\/(?:view|download)$/.test(path) && path.includes('/documents/');
  const jsonWrite = (screener && ['POST', 'PUT'].includes(req.method))
    || portfolio && (path.startsWith('/api/v1/portfolio/journal/') || path === '/api/v1/portfolio/chart-orders/command') && req.method === 'POST';
  const preview = portfolio && path.endsWith('/imports/preview');
  const unlock = path === '/api/v1/portfolio/unlock';
  const indmoneyCallback = path === '/api/v1/portfolio/connections/indmoney/callback';
  const name = screener ? 'stock screener' : chat ? 'Market Pulse AI' : portfolio ? 'portfolio' : path.startsWith('/api/market-events') ? 'market events'
    : path.startsWith('/api/v1/market/ipos') ? 'IPO data'
    : path.startsWith('/api/v1/market/mutual-funds') ? 'mutual fund data'
    : path.startsWith('/api/youtube/') ? 'Market TV'
    : path === '/api/market-news/latest' ? 'market news'
    : path.startsWith('/api/v1/market/forex') ? 'Forex data'
    : path.startsWith('/api/v1/market/watchlist') ? 'watchlist data'
    : path.startsWith('/api/v1/market/market-wars/') ? 'Market Wars feed'
    : path.startsWith('/api/v1/market/delta/') ? 'Delta India market data'
    : (path.startsWith('/api/v1/market/upstox') || path.startsWith('/api/v1/market/commodities/')) ? 'Upstox data'
    : path.startsWith('/api/v1/market/crude/brent') ? 'Brent data'
    : path === '/api/v1/market/treasury-yields' ? 'Treasury data' : 'spot market data';
  const unavailable = { error: `${name[0].toUpperCase()}${name.slice(1)} unavailable.` };
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), portfolio && path.endsWith('/refresh') ? 120_000 : 20_000);
  const disconnect = () => controller.abort();
  res.once('close', disconnect);
  try {
    const upstream = await fetch(new URL(path + search, TRADING_API_TARGET), {
      method: req.method,
      redirect: indmoneyCallback ? 'manual' : 'error',
      signal: controller.signal,
      headers: {
        Accept: csv ? 'text/csv, application/problem+json' : pdf ? 'application/pdf' : chat ? 'text/event-stream, application/problem+json' : isStream ? 'text/event-stream' : 'application/json',
        ...(pdf && req.headers.range && { Range: req.headers.range }),
        ...(path.startsWith('/api/v1/market/us/') && req.headers['x-watchlist'] && { 'X-Watchlist': req.headers['x-watchlist'] }),
        ...(unlock && req.headers['x-portfolio-pin'] && { 'X-Portfolio-Pin': req.headers['x-portfolio-pin'] }),
        ...((chat || path.startsWith('/api/youtube/') || path.startsWith('/api/admin/ipos/') || path.startsWith('/api/v1/market/us/sync/') || screener || (portfolio && !unlock)) && req.headers['x-portfolio-session'] && { 'X-Portfolio-Session': req.headers['x-portfolio-session'] }),
        ...((chat || jsonWrite) && { 'Content-Type': 'application/json' }),
        ...(preview && { 'Content-Type': 'text/csv; charset=utf-8' }),
      },
      ...((preview || chat || jsonWrite) && { body: req, duplex: 'half' }),
    });
    if (indmoneyCallback) {
      const location = upstream.headers.get('location');
      await upstream.body?.cancel();
      if (upstream.status !== 303 || !/^\/portfolio\?tab=connections&indmoney=(?:connected|failed)$/.test(location || '')) {
        return send(res, 502, { error: 'INDmoney authorization unavailable.' });
      }
      res.writeHead(303, { ...SECURITY_HEADERS, Location: location, 'Cache-Control': 'no-store' });
      return res.end();
    }
    if (!upstream.ok && !portfolio && !chat && !screener) {
      await upstream.body?.cancel();
      return send(res, upstream.status, unavailable);
    }
    if ((portfolio || screener) && upstream.status === 204) {
      res.writeHead(204, { ...SECURITY_HEADERS, 'Cache-Control': 'no-store' });
      return res.end();
    }
    const streaming = isStream && upstream.ok;
    const type = csv && upstream.ok ? 'text/csv' : pdf ? 'application/pdf' : streaming ? 'text/event-stream'
      : (portfolio || chat || screener) && !upstream.ok && upstream.headers.get('content-type')?.startsWith('application/problem+json')
        ? 'application/problem+json' : 'application/json';
    if (!upstream.headers.get('content-type')?.startsWith(type)) {
      await upstream.body?.cancel();
      return send(res, 502, { error: `Invalid ${name} response.` });
    }
    if (streaming || pdf) clearTimeout(timeout);
    const fileHeaders = pdf ? Object.fromEntries(['content-disposition', 'content-length', 'accept-ranges', 'content-range']
      .filter((key) => upstream.headers.has(key)).map((key) => [key, upstream.headers.get(key)])) : {};
    res.writeHead(upstream.status, {
      ...SECURITY_HEADERS, 'Content-Type': type, 'Cache-Control': 'no-store',
      ...(streaming && { 'X-Accel-Buffering': 'no' }),
      ...(pdf && { ...fileHeaders, 'X-Frame-Options': 'SAMEORIGIN',
        'Content-Security-Policy': "default-src 'none'; frame-ancestors 'self'" }),
    });
    res.flushHeaders();
    if (upstream.body) await pipeline(Readable.fromWeb(upstream.body), res);
    else res.end();
  } catch {
    if (res.destroyed) return;
    if (!res.headersSent) send(res, 502, unavailable);
    else res.destroy();
  } finally {
    clearTimeout(timeout);
    res.removeListener('close', disconnect);
  }
}

/** Basic auth, compared in constant time; on when MF_BASIC_AUTH is set. */
const authDigest = AUTH ? crypto.createHash('sha256').update(AUTH).digest() : null;
function authorised(req) {
  if (!authDigest) return true;
  const header = req.headers.authorization ?? '';
  if (!header.startsWith('Basic ')) return false;
  const given = crypto.createHash('sha256').update(Buffer.from(header.slice(6), 'base64').toString('utf8')).digest();
  return crypto.timingSafeEqual(given, authDigest);
}

/** A path under `base`, or null when it would leave it. */
function inside(base, rel) {
  const full = path.normalize(path.join(base, rel));
  return full.startsWith(base + path.sep) || full === base ? full : null;
}

const server = http.createServer((req, res) => {
  // A bad request never takes the server down: anything thrown is answered, and logged here.
  handle(req, res).catch(error => {
    log('request failed:', req.method, String(req.url).split('?')[0].slice(0, 200), error?.message || error);
    if (!res.headersSent) send(res, 500, { error: 'Something went wrong.' });
    else res.destroy();
  });
});
// Slow or idle clients are cut off rather than held open.
server.headersTimeout = 15_000;
server.requestTimeout = 30_000;
server.keepAliveTimeout = 5_000;

async function handle(req, res) {
  if (!authorised(req)) return send(res, 401, { error: 'Sign in.' }, 'application/json', { 'WWW-Authenticate': 'Basic realm="Order Flow", charset="UTF-8"' });
  if (req.method === 'OPTIONS' && CORS_ORIGIN) return send(res, 204, '', 'text/plain', { 'Access-Control-Allow-Methods': 'GET, HEAD', 'Access-Control-Max-Age': '600' });
  let url;
  let p;
  try {
    url = new URL(req.url, 'http://localhost');
    p = decodeURIComponent(url.pathname);
  } catch {
    return send(res, 400, { error: 'Bad request.' });
  }
  if (p.includes('\0')) return send(res, 400, { error: 'Bad request.' });
  if (p.startsWith('/api/v1/screener/')) {
    const allowed = /^(search|visualization|export)$/.test(p.slice('/api/v1/screener/'.length)) ? ['POST']
      : p === '/api/v1/screener/saved' ? ['GET', 'POST']
      : /^\/api\/v1\/screener\/saved\/[a-f0-9-]+$/.test(p) ? ['PUT', 'DELETE']
      : /^\/api\/v1\/screener\/(metrics|universes|stocks\/[a-z0-9-]+)$/.test(p) ? ['GET'] : [];
    if (!allowed.includes(req.method)) return send(res, 405, { error: 'Method unavailable.' });
    return serveTradingData(req, res, p, '');
  }
  if (p === '/api/ai/chat') {
    if (req.method !== 'POST') return send(res, 405, { error: 'Use POST.' }, 'application/json', { Allow: 'POST' });
    if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) {
      return send(res, 415, { error: 'Send a JSON chat request.' });
    }
    return serveTradingData(req, res, p, '');
  }
  if (p.startsWith('/api/v1/market/us/')) {
    if (req.method === 'PUT' && /^\/api\/v1\/market\/us\/favorites\/[A-Z0-9.-]+$/.test(p)) {
      return serveTradingData(req, res, p, url.search);
    }
    if (req.method === 'GET' || (req.method === 'POST' && /^\/api\/v1\/market\/us\/sync\/[A-Za-z0-9.-]+$/.test(p))) {
      return serveTradingData(req, res, p, url.search);
    }
    return send(res, 405, { error: 'Method unavailable.' });
  }
  if (p.startsWith('/api/youtube/')) {
    if (req.method !== (p === '/api/youtube/sync' ? 'POST' : 'GET')) return send(res, 405, { error: 'Method unavailable.' });
    return serveTradingData(req, res, p, url.search);
  }
  if (p === '/api/admin/ipos/extraction/statistics' || /^\/api\/admin\/ipos\/documents\/[a-f0-9-]+\/reprocess$/.test(p)) {
    const method = p.endsWith('/statistics') ? 'GET' : 'POST';
    if (req.method !== method) return send(res, 405, { error: 'Method unavailable.' });
    return serveTradingData(req, res, p, '');
  }
  if (p.startsWith('/api/v1/portfolio/')) {
    const read = /^\/api\/v1\/portfolio\/(?:chart-orders\/(?:accounts|stream|snapshot|instrument)|journal\/(?:accounts|calendar|daily|trades|analytics|candles|book)|dashboard|summary|history|allocation|holdings|positions|ipo-accounts|ipo-applications|connections(?:\/indmoney\/callback)?)$/.test(p);
    const write = /^\/api\/v1\/portfolio\/(?:chart-orders\/command|journal\/(?:import|execution|review|reflection|strategy|preferences)|unlock|lock|refresh|connections\/indmoney\/connect|imports\/(?:preview|[a-f0-9]{64}\/confirm))$/.test(p);
    if (!read && !write) return send(res, 404, { error: 'Portfolio endpoint unavailable.' });
    const allowed = read ? ['GET', 'HEAD'] : ['POST'];
    if (!allowed.includes(req.method)) return send(res, 405, { error: 'Method unavailable.' }, 'application/json', { Allow: allowed.join(', ') });
    if (p.endsWith('/imports/preview') && !/^text\/csv(?:;|$)/i.test(req.headers['content-type'] || '')) {
      return send(res, 415, { error: 'Upload a UTF-8 holdings CSV.' });
    }
    return serveTradingData(req, res, p, url.search);
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { error: 'Use GET.' }, 'application/json', { Allow: 'GET, HEAD' });

  if (/^\/api\/v1\/market\/(?:btc\/(?:quote|history(?:\/coverage)?|stream)|eth\/(?:quote|stream)|spot(?:\/stream|\/[A-Za-z0-9_-]+\/(?:quote|stream|candles|history(?:\/coverage)?|trades(?:\/history)?|storage\/status))?)$/.test(p)) {
    return serveTradingData(req, res, p, p.endsWith('/history') ? url.search : '');
  }
  if (p === '/api/global-indices') return serveGlobalIndices(req, res);
  if (p === '/api/v1/market/treasury-yields') return serveTradingData(req, res, p, '');
  if (/^\/api\/v1\/market\/delta\/[A-Za-z0-9_-]{1,24}\/(?:catalog|options\/stream|futures(?:\/\d+)?\/stream)$/.test(p)) {
    return serveTradingData(req, res, p, url.search);
  }
  if (/^\/api\/v1\/market\/ipos(?:\/[a-z0-9-]+(?:\/documents(?:\/(?:latest|status|[a-f0-9-]+\/(?:view|download|extraction|quality|extraction-runs|search|pages\/[0-9]+|(?:sections|tables)(?:\/[a-z0-9-]+)?)))?)?|\/documents\/summary)?$/.test(p)) {
    return serveTradingData(req, res, p, url.search);
  }
  if (/^\/api\/v1\/market\/mutual-funds(?:\/(?:categories|[0-9]+(?:\/holdings)?))?$/.test(p)) return serveTradingData(req, res, p, url.search);
  if (p === '/api/v1/market/upstox/indices/nifty-50/option-candles') return serveTradingData(req, res, p, url.search);
  if (/^\/api\/v1\/market\/upstox\/mcx\/(?:contracts|quotes|history|stream)$/.test(p)) return serveTradingData(req, res, p, url.search);

  if (p === '/api/v1/market/market-wars/stream' || /^\/api\/v1\/market\/watchlist(?:\/[a-z0-9-]+\/history)?$/.test(p)
    || /^\/api\/v1\/market\/forex(?:\/[a-z]{3}-[a-z]{3}\/candles)?$/.test(p)
    || /^\/api\/v1\/market\/upstox(?:\/order-book\/(?:stream|history)|\/stream|\/pivot-history|\/(?:nifty-50|usd-inr|wti)\/candles|\/stocks(?:\/catalog|\/screener|\/[a-z0-9-]+\/(?:listing|history|quote|stream|minute|daily|stats|depth|fundamentals|financials|corporate-actions|news|expiries|chain|futures|contract-depth))?|\/indices(?:\/[a-z0-9-]+\/(?:summary|daily|minute|constituents|constituent-history|constituent-movement|expiries|chain(?:\/stream)?|futures|depth(?:\/stream)?))?)?$/.test(p)
    || /^\/api\/v1\/market\/crude\/brent(?:\/history)?$/.test(p)
    || /^\/api\/v1\/market\/commodities\/[a-z0-9-]+(?:\/(?:candles|status|metrics))?$/.test(p)
    || p === '/api/market-news/latest' || p === '/api/market-events' || p === '/api/market-events/range') {
    return serveTradingData(req, res, p, url.search);
  }

  if (p === '/api/status') {
    return send(res, 200, {
      provider: { id: provider.id, label: provider.label, alwaysLive: Boolean(provider.alwaysLive) },
      ready: state.ready, clock: now(), session: getLatestTradingSessionDate(new Date(now())),
      market: state.latest ? { at: state.latest.t, date: state.latest.date, series: state.latest.series.length } : null,
      lastBuild: state.lastBuild && { at: state.lastBuild.at, series: state.lastBuild.series, failed: state.lastBuild.failed },
      lastError: state.lastError && { at: state.lastError.at, message: state.lastError.message }, universe: universe.length,
    });
  }

  if (p === '/api/market') {
    if (!state.latestJson) return send(res, 503, { error: state.lastError?.message ?? 'The first market file is still being built.' }, 'application/json', { 'Retry-After': '5' });
    return send(res, 200, state.latestJson);
  }
  const minute = p.match(/^\/api\/market\/(\d{4}-\d{2}-\d{2})\/(\d{4})$/);
  if (minute) {
    const file = path.join(SCAN_DIR, minute[1], `${minute[2]}.json`);
    return fs.existsSync(file) ? serveFile(res, file, 'public, max-age=86400') : send(res, 404, { error: 'No such minute.' });
  }

  const futures = p.match(/^\/api\/futures\/([A-Za-z0-9&._-]{1,40})$/);
  if (futures) {
    const symbol = futures[1].toUpperCase();
    // Only the current session: the page never asks for another, and no visitor can spend the provider's quota on history.
    const current = getLatestTradingSessionDate(new Date(now()));
    const session = url.searchParams.get('session') ?? current;
    if (!bySymbol.has(symbol)) return send(res, 404, { error: 'Unknown underlying.' });
    if (session !== current) return send(res, 400, { error: `Only the current session (${current}) is served.` });
    try {
      return send(res, 200, await futuresFor(symbol, session));
    } catch (error) {
      log(`futures ${symbol} failed:`, error?.message || error);
      return send(res, 502, { error: 'The data provider did not answer for this underlying.' });
    }
  }

  if (p.startsWith('/stock-logos/')) return serveStockLogo(req, res);
  if (p === '/underlyings.json') return serveFile(res, path.join(ROOT, 'public/underlyings.json'), 'public, max-age=3600');

  // The built page; any other path is the page itself (its router is in memory).
  if (fs.existsSync(DIST)) {
    const file = inside(DIST, p === '/' ? 'index.html' : p.slice(1));
    if (file && fs.existsSync(file) && fs.statSync(file).isFile()) return serveFile(res, file, p.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache');
    return serveFile(res, path.join(DIST, 'index.html'));
  }
  send(res, 404, { error: 'Not found. Run `npm run build` to serve the page from here, or `npm run dev`.' });
}

// Start from the file on disk so a restart serves at once.
try {
  state.latestJson = fs.readFileSync(path.join(SCAN_DIR, 'latest.json'), 'utf8');
  state.latest = JSON.parse(state.latestJson);
} catch { /* first run */ }

const LOOPBACK = ['127.0.0.1', '::1', 'localhost'];
server.listen(PORT, HOST, async () => {
  log(`Order Flow on http://${HOST.includes(':') ? `[${HOST}]` : HOST}:${PORT} · provider: ${provider.label} (${provider.id}) · ${universe.length} underlyings${AUTH ? ' · password on' : ''}`);
  if (!LOOPBACK.includes(HOST) && !AUTH) log('WARNING: listening beyond this machine with no password. Set MF_BASIC_AUTH=user:password, or put the server behind a proxy that signs people in.');
  try {
    await provider.init?.();
    state.ready = true;
  } catch (error) {
    state.lastError = { at: Date.now(), message: `Provider failed to start: ${error?.message || error}` };
    log(state.lastError.message);
    return;
  }
  await build();
  schedule();
});
