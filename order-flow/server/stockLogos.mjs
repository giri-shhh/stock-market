// Keep the provider off the browser's critical path and never forward arbitrary URLs.
const cache = new Map();
const pending = new Map();
const limit = 128 * 1024;

async function download(isin) {
  const response = await fetch(`https://company-logo.shareperks.in/logo/${isin}/icon.svg`, {
    redirect: 'error', signal: AbortSignal.timeout(5000),
  });
  if (!response.ok || response.headers.has('x-logo-fallback')
    || !/^image\/svg\+xml(?:;|$)/i.test(response.headers.get('content-type') ?? '')
    || Number(response.headers.get('content-length')) > limit) {
    await response.body?.cancel();
    return null;
  }
  const chunks = [];
  let length = 0;
  for await (const chunk of response.body) {
    length += chunk.length;
    if (length > limit) return null;
    chunks.push(chunk);
  }
  const svg = Buffer.concat(chunks);
  return /<svg[\s>]/i.test(svg.toString('utf8', 0, 1024)) ? svg : null;
}

function lookup(isin) {
  const cached = cache.get(isin);
  if (cached?.expires > Date.now()) return cached;
  if (pending.has(isin)) return pending.get(isin);
  if (pending.size >= 64) return null;
  const request = download(isin).catch(() => null).then(svg => {
    const entry = { svg, expires: Date.now() + (svg ? 86400000 : 300000) };
    cache.delete(isin);
    if (cache.size >= 512) cache.delete(cache.keys().next().value);
    cache.set(isin, entry);
    return entry;
  }).finally(() => pending.delete(isin));
  pending.set(isin, request);
  return request;
}

export async function serveStockLogo(req, res) {
  if (!['GET', 'HEAD'].includes(req.method)) return res.writeHead(405, { Allow: 'GET, HEAD' }).end();
  const isin = /^\/stock-logos\/(IN[A-Z0-9]{9}[0-9])\.svg$/.exec(req.url)?.[1];
  if (!isin) return res.writeHead(404).end();
  const entry = await lookup(isin);
  if (!entry) return res.writeHead(503).end();
  const { svg, expires } = entry;
  // Apply a restrictive policy even if a third-party SVG is opened as a document.
  res.writeHead(svg ? 200 : 404, {
    'Content-Type': 'image/svg+xml',
    'Content-Security-Policy': "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:",
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'public, max-age=' + Math.max(0, Math.floor((expires - Date.now()) / 1000)),
  });
  res.end(req.method === 'HEAD' ? undefined : svg);
}

export function stockLogoMiddleware(req, res, next) {
  if (!req.url.startsWith('/stock-logos/')) return next();
  serveStockLogo(req, res).catch(next);
}
