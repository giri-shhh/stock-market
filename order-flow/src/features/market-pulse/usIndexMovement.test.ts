import { afterEach, expect, it, vi } from 'vitest';
import { movementBreadth, movementStocks } from './niftyMovementModel';
import { loadUsMembers, usIndexId } from './usIndexMovement';

afterEach(() => vi.unstubAllGlobals());

it('uses regular closes after hours, preserves missing members and isolates failed batches', async () => {
  const members = Array.from({ length: 101 }, (_, i) => ({ symbol: 'TEST' + i, name: 'Company ' + i }));
  const fetcher = vi.fn(async (url: string) => {
    if (url === '/api/global-indices?constituents=nasdaq-100') return Response.json(members);
    if (url.endsWith('=TEST100')) return new Response(null, { status: 503 });
    return Response.json([
      { symbol: 'TEST1', session: 'CLOSED', lastTrade: '2026-12-19T00:30:00Z', price: 98, previousClose: 100,
        daily: { timestamp: '2026-12-18T05:00:00Z', close: 104 } },
      { symbol: 'TEST0', session: 'REGULAR', lastTrade: '2026-12-18T18:30:00Z', price: 99, previousClose: 100,
        daily: { timestamp: '2026-12-18T05:00:00Z', close: 101 } },
    ]);
  });
  vi.stubGlobal('fetch', fetcher);
  const rows = await loadUsMembers('nasdaq-100', new AbortController().signal);
  expect(fetcher).toHaveBeenCalledTimes(3);
  expect(fetcher.mock.calls[1][0].split('=')[1].split(',')).toHaveLength(100);
  const stocks = movementStocks(rows, [], '1D', []);
  expect(stocks[1]).toMatchObject({ currency: 'USD', change: 4, quote: { value: 104, session: '2026-12-18' } });
  expect(stocks[0].change).toBe(-1);
  expect(stocks[100].change).toBeNull();
  expect(movementBreadth(stocks)).toMatchObject({ total: 101, available: 2, advancing: 1, declining: 1, unchanged: 0 });
});

it('routes only US index selections to US membership data', () => {
  expect(['ndx', 'nasdaq-100', 'spx', 'dow-jones', 'sensex', 'dax'].map(usIndexId))
    .toEqual(['nasdaq-100', 'nasdaq-100', 'spx', 'dow-jones', null, null]);
});
