/**
 * Upstox (https://upstox.com/developer/api-documentation/).
 *
 * Live option chains and one-minute futures candles from the v2/v3 REST APIs.
 * See PROVIDERS.md for setup and verification.
 */
import { gunzipSync } from 'node:zlib';

const API = 'https://api.upstox.com';
const INSTRUMENTS = 'https://assets.upstox.com/market-quote/instruments/exchange';
const DEFAULT_SYMBOLS = 'NIFTY,BANKNIFTY,RELIANCE,HDFCBANK,TCS';
// Up to 20 chains and 40 fresh futures reads per minute with the server's cache.
const MAX_SYMBOLS = 20;
const REQUEST_SPACING_MS = 100;
const DAY = 86_400_000;

const ymdIst = ms => new Date(ms + 330 * 60_000).toISOString().slice(0, 10);
const positivePrice = value => Number(value) > 0 && Number.isFinite(Number(value)) ? Number(value) : null;

export function createUpstoxProvider(universe) {
  const token = process.env.UPSTOX_ACCESS_TOKEN?.trim();
  const symbols = [...new Set((process.env.UPSTOX_SYMBOLS ?? DEFAULT_SYMBOLS).toUpperCase().split(',').map(s => s.trim()).filter(Boolean))];
  const map = new Map();
  const dailyCache = new Map();
  let dailySession;
  let quoteCache;
  let requestSlot = Promise.resolve();

  async function get(path) {
    const slot = requestSlot;
    requestSlot = slot.then(() => new Promise(resolve => setTimeout(resolve, REQUEST_SPACING_MS)));
    await slot;
    const res = await fetch(`${API}${path}`, { headers: { Accept: 'application/json', Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(20_000) });
    if (res.status === 401) throw new Error('Upstox rejected the access token. Update UPSTOX_ACCESS_TOKEN and restart Order Flow.');
    if (!res.ok) throw new Error(`Upstox HTTP ${res.status} from ${path.split('?')[0]}.`);
    const body = await res.json();
    if (body.status !== 'success') throw new Error(`Upstox request failed for ${path.split('?')[0]}.`);
    return body.data;
  }

  function underlyingQuotes() {
    const date = ymdIst(Date.now());
    if (quoteCache?.date === date) return quoteCache.value;
    const keys = [...map.values()].map(entry => entry.key);
    const value = get(`/v3/market-quote/quotes?instrument_key=${encodeURIComponent(keys.join(','))}`)
      .then(quotes => new Map(Object.values(quotes ?? {}).map(quote => [quote.instrument_token, quote])));
    quoteCache = { date, value };
    value.catch(() => { if (quoteCache?.value === value) quoteCache = null; });
    return value;
  }

  function previousFutureCandle(key, session) {
    if (dailySession !== session) {
      dailyCache.clear();
      dailySession = session;
    }
    if (dailyCache.has(key)) return dailyCache.get(key);
    const start = Date.parse(`${session}T00:00:00+05:30`);
    const before = ymdIst(start - DAY);
    const from = ymdIst(start - 15 * DAY);
    const value = get(`/v3/historical-candle/${encodeURIComponent(key)}/days/1/${before}/${from}`)
      .then(daily => (daily?.candles ?? []).reduce((latest, candle) =>
        !latest || Date.parse(candle[0]) > Date.parse(latest[0]) ? candle : latest, null));
    dailyCache.set(key, value);
    value.catch(() => { if (dailyCache.get(key) === value) dailyCache.delete(key); });
    return value;
  }

  return {
    id: 'upstox',
    label: 'Upstox',
    symbols,

    async init() {
      if (!token) throw new Error('Set UPSTOX_ACCESS_TOKEN (see PROVIDERS.md).');
      if (!symbols.length || symbols.length > MAX_SYMBOLS) throw new Error(`Set UPSTOX_SYMBOLS to between 1 and ${MAX_SYMBOLS} symbols.`);
      const wanted = universe.filter(u => symbols.includes(u.symbol));
      const unknown = symbols.filter(symbol => !wanted.some(u => u.symbol === symbol));
      if (unknown.length) throw new Error(`Unknown UPSTOX_SYMBOLS: ${unknown.join(', ')}.`);
      for (const exch of new Set(wanted.map(u => u.exch))) {
        const res = await fetch(`${INSTRUMENTS}/${exch}.json.gz`, { signal: AbortSignal.timeout(60_000) });
        if (!res.ok) throw new Error(`Upstox ${exch} instrument list returned HTTP ${res.status}.`);
        const bytes = Buffer.from(await res.arrayBuffer());
        const rows = JSON.parse((bytes[0] === 0x1f && bytes[1] === 0x8b ? gunzipSync(bytes) : bytes).toString('utf8'));
        const exchangeSymbols = new Set(wanted.filter(u => u.exch === exch).map(u => u.symbol));
        for (const row of rows) {
          const symbol = row.underlying_symbol;
          if (row.segment !== `${exch}_FO` || !exchangeSymbols.has(symbol) || !row.underlying_key || !row.instrument_key) continue;
          if (!Number.isFinite(Number(row.expiry)) || Number(row.expiry) <= 0) continue;
          const held = map.get(symbol) ?? { key: row.underlying_key, futures: [], expiries: new Set() };
          const expiry = ymdIst(Number(row.expiry));
          if (row.instrument_type === 'FUT') held.futures.push({ key: row.instrument_key, expiry });
          else if (row.instrument_type === 'CE' || row.instrument_type === 'PE') held.expiries.add(expiry);
          map.set(symbol, held);
        }
      }
      for (const held of map.values()) held.futures.sort((a, b) => a.expiry.localeCompare(b.expiry));
      const missing = symbols.filter(symbol => !map.get(symbol)?.expiries.size);
      if (missing.length === symbols.length) throw new Error('Upstox has no listed options for the configured symbols.');
      if (missing.length) console.warn(`Upstox has no listed options for ${missing.join(', ')}.`);
      await underlyingQuotes();
    },

    async expiries(u) {
      return [...(map.get(u.symbol)?.expiries ?? [])].sort();
    },

    async optionChain(u, expiry) {
      const key = map.get(u.symbol)?.key;
      if (!key) throw new Error(`Upstox has no instrument for ${u.symbol}.`);
      const q = encodeURIComponent(key);
      const [rows, quotes] = await Promise.all([
        get(`/v2/option/chain?instrument_key=${q}&expiry_date=${expiry}`),
        underlyingQuotes(),
      ]);
      const quote = quotes.get(key);
      const spot = Number(rows?.[0]?.underlying_spot_price);
      const prevClose = positivePrice(quote?.prev_close_price);
      const leg = side => {
        if (!side?.market_data) return undefined;
        const m = side.market_data;
        const g = side.option_greeks ?? {};
        return {
          ltp: Number(m.ltp) || 0,
          prevClose: Number(m.close_price) || null,
          oi: Number(m.oi) || 0,
          prevOi: Number.isFinite(m.prev_oi) ? Number(m.prev_oi) : null,
          volume: Number(m.volume) || 0,
          prevVolume: null,
          avgPrice: Number(m.ltp) || 0,
          iv: Number.isFinite(g.iv) ? Number(g.iv) : null,
          bid: Number(m.bid_price) || 0,
          ask: Number(m.ask_price) || 0,
          bidQty: Number(m.bid_qty) || 0,
          askQty: Number(m.ask_qty) || 0,
          dayHigh: null,
          dayLow: null,
          lastTradeAt: null,
          delta: Number.isFinite(g.delta) ? Number(g.delta) : null,
        };
      };
      return {
        expiry, at: Date.now(), spot, prevClose, atm: null,
        strikes: (rows ?? []).map(row => ({ strike: Number(row.strike_price), call: leg(row.call_options), put: leg(row.put_options) })),
      };
    },

    async futures(u, session) {
      const held = map.get(u.symbol);
      const months = (held?.futures ?? []).filter(f => f.expiry >= session).slice(0, 2);
      const today = ymdIst(Date.now());
      return Promise.all(months.map(async ({ key, expiry }) => {
        const q = encodeURIComponent(key);
        const [last, minute] = await Promise.all([
          previousFutureCandle(key, session),
          session === today
            ? get(`/v3/historical-candle/intraday/${q}/minutes/1`)
            : get(`/v3/historical-candle/${q}/minutes/1/${session}/${session}`),
        ]);
        const candles = (minute?.candles ?? [])
          .map(c => ({ at: Date.parse(c[0]), close: Number(c[4]), oi: c[6] }))
          .filter(c => Number.isFinite(c.at) && c.close > 0 && Number.isFinite(c.oi))
          .sort((a, b) => a.at - b.at);
        return { date: expiry, prevClose: positivePrice(last?.[4]), prevOi: last && Number.isFinite(last[6]) ? last[6] : null, candles };
      }));
    },
  };
}
