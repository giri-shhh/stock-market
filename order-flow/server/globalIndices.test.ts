import { expect, it, vi } from 'vitest';
import { serveGlobalIndices } from './globalIndices.mjs';
import { tableMembers } from './usIndexMembers.mjs';

it('reads US tickers by column name and ignores unrelated tables and citations', () => {
  expect(tableMembers(`<table><tr><td>Other</td></tr></table>
    <table id="constituents"><tr><th>Company</th><th>Symbol</th><th>Sector</th></tr>
    <tr><td>A &amp; B</td><td><a>ABC</a><sup>1</sup></td><td>Energy</td></tr></table>`))
    .toEqual([{ name: 'A & B', symbol: 'ABC', sector: 'Energy' }]);
});

it('allows only known rosters and shares a validated Nasdaq batch', async () => {
  const rows = Array.from({ length: 101 }, (_, i) => ({ symbol: 'TEST' + i, companyName: 'Company ' + i }));
  const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({ data: { data: { rows } } }));
  try {
    const response = { writeHead: vi.fn().mockReturnThis(), end: vi.fn() };
    const request = (id: string) => serveGlobalIndices({ method: 'GET', url: '/?constituents=' + id }, response);
    await request('unknown');
    expect(response.writeHead).toHaveBeenCalledWith(404);
    await Promise.all([request('nasdaq-100'), request('nasdaq-100')]);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(JSON.parse(response.end.mock.calls[1][0])).toHaveLength(101);
  } finally { fetcher.mockRestore(); }
});

it('shares one batch, isolates failures and preserves complete index candles alongside closes', async () => {
  const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async url => {
    const symbol = decodeURIComponent(new URL(String(url)).pathname.split('/').pop()!);
    if (symbol === '^HSI') return new Response(null, { status: 503 });
    return Response.json({ chart: { result: [{
      meta: { symbol, regularMarketPrice: 101, regularMarketTime: 900, previousClose: 100 },
      timestamp: [300, 600, 900, 1200], indicators: { quote: [{
        open: [98, 99, null, 100], high: [100, 103, 103, 99], low: [97, 98, 99, 98], close: [99, null, 101, 100],
      }] },
    }] } });
  });
  try {
    const response = { writeHead: vi.fn(), end: vi.fn() };
    await Promise.all([1, 2].map(() => serveGlobalIndices({ method: 'GET' }, response)));
    expect(fetcher).toHaveBeenCalledTimes(7);
    const rows = JSON.parse(response.end.mock.calls[0][0]);
    expect(rows.map((row: { id: string }) => row.id)).toEqual([
      'nasdaq-100', 'dow-jones', 'shanghai', 'kospi', 'cac-40', 'asx-200',
    ]);
    expect(rows[0]).toMatchObject({ timestamp: 900000, value: 101, previousClose: 100,
      points: [{ value: 99 }, { value: 101 }, { value: 100 }],
      candles: [{ start: 300000, open: 98, high: 100, low: 97, close: 99 }] });
  } finally { fetcher.mockRestore(); }
});
