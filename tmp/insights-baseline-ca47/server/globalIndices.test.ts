import { expect, it, vi } from 'vitest';
import { serveGlobalIndices } from './globalIndices.mjs';

it('shares one batch, isolates provider failures and skips missing chart closes', async () => {
  const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async url => {
    const symbol = decodeURIComponent(new URL(String(url)).pathname.split('/').pop()!);
    if (symbol === '^HSI') return new Response(null, { status: 503 });
    return Response.json({ chart: { result: [{
      meta: { symbol, regularMarketPrice: 101, regularMarketTime: 900, previousClose: 100 },
      timestamp: [300, 600, 900], indicators: { quote: [{ close: [99, null, 101] }] },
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
      points: [{ value: 99 }, { value: 101 }] });
  } finally { fetcher.mockRestore(); }
});
