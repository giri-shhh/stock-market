import { parse } from 'parse5';

const sources = new Map([
  ['nasdaq-100', ['https://api.nasdaq.com/api/quote/list-type/nasdaq100', 100]],
  ['spx', ['https://en.wikipedia.org/wiki/List_of_S%26P_500_companies', 500]],
  ['dow-jones', ['https://en.wikipedia.org/wiki/List_of_Dow_Jones_Industrial_Average_companies', 30]],
]);
const cache = new Map();

function* elements(node, tag) {
  if (node.tagName === tag) yield node;
  else for (const child of node.childNodes ?? []) yield* elements(child, tag);
}

function content(node) {
  if (node.tagName === 'sup') return '';
  return node.value ?? (node.childNodes ?? []).map(content).join('').trim();
}

export function tableMembers(html) {
  const table = [...elements(parse(html), 'table')].find(node =>
    node.attrs.some(attr => attr.name === 'id' && attr.value === 'constituents'));
  if (!table) throw new Error('Missing membership table');
  const [head, ...rows] = elements(table, 'tr');
  const headers = [...elements(head, 'th')].map(content);
  const symbol = headers.indexOf('Symbol');
  const name = headers.findIndex(text => ['Security', 'Company'].includes(text));
  const sector = headers.findIndex(text => ['Sector', 'GICS Sector'].includes(text));
  return rows.map(row => {
    const cells = [...elements(row, 'td')].map(content);
    return { symbol: cells[symbol], name: cells[name], sector: cells[sector] ?? '' };
  });
}

async function download(id) {
  const [url, size] = sources.get(id);
  const response = await fetch(url, { signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw new Error('Membership request failed');
  const rows = id === 'nasdaq-100'
    ? (await response.json()).data.data.rows.map(({ symbol, companyName, sector }) =>
      ({ symbol, name: companyName, sector: sector ?? '' }))
    : tableMembers(await response.text());
  if (rows.length < size || rows.length > size + (size === 30 ? 0 : 10)
    || new Set(rows.map(row => row.symbol)).size !== rows.length
    || rows.some(row => !row.name || !/^[A-Z][A-Z0-9]{0,9}([.-][A-Z0-9]{1,4})?$/.test(row.symbol))) {
    throw new Error('Invalid index membership');
  }
  return rows;
}

export async function serveUsMembers(id, res) {
  if (!sources.has(id)) return res.writeHead(404).end();
  const now = Date.now();
  let entry = cache.get(id);
  if (!entry || now >= entry.refresh) {
    const previous = entry;
    entry = { refresh: now + 4 * 3600_000, updated: now };
    entry.pending = download(id).catch(() => {
      entry.refresh = Date.now() + 60_000;
      entry.updated = previous?.updated ?? 0;
      return now - entry.updated < 86400_000 ? previous?.pending : null;
    });
    cache.set(id, entry);
  }
  const rows = await entry.pending;
  res.writeHead(rows ? 200 : 503, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(rows ?? []));
}
