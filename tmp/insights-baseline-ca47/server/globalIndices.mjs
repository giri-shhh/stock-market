const symbols = {
  'nasdaq-100': '^NDX', 'dow-jones': '^DJI', 'hang-seng': '^HSI', shanghai: '000001.SS',
  kospi: '^KS11', 'cac-40': '^FCHI', 'asx-200': '^AXJO',
};

async function readIndex(id, symbol) {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=5m&range=1d`;
  const response = await fetch(url, { signal: AbortSignal.timeout(6000), headers: { 'User-Agent': 'Mozilla/5.0' } });
  if (!response.ok) throw new Error(`Index request failed (${response.status})`);
  const { meta, timestamp = [], indicators } = (await response.json()).chart.result[0];
  const { regularMarketPrice: value, regularMarketTime, previousClose } = meta;
  if (meta.symbol !== symbol || ![value, regularMarketTime, previousClose].every(n => Number.isFinite(n) && n > 0)) {
    throw new Error('Invalid index quote');
  }
  const closes = indicators?.quote?.[0]?.close ?? [];
  const points = timestamp.flatMap((time, i) => Number.isFinite(time) && Number.isFinite(closes[i])
    ? [{ timestamp: new Date(time * 1000).toISOString(), value: closes[i] }] : []);
  return { id, value, timestamp: regularMarketTime * 1000, previousClose, points };
}

let pending;
let expires = 0;
export async function serveGlobalIndices(req, res) {
  if (req.method !== 'GET') return res.writeHead(405, { Allow: 'GET' }).end();
  if (Date.now() >= expires) {
    expires = Date.now() + 60_000;
    pending = Promise.allSettled(Object.entries(symbols).map(([id, symbol]) => readIndex(id, symbol)))
      .then(results => results.flatMap(result => result.status === 'fulfilled' ? [result.value] : []));
  }
  const rows = await pending;
  res.writeHead(rows.length ? 200 : 503, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(rows));
}
