import { afterEach, describe, expect, it, vi } from 'vitest';
import { bitcoinDataService, bitcoinDay } from './bitcoinDataService';

afterEach(() => vi.unstubAllGlobals());

describe('Bitcoin data service', () => {
  it('windows all available history, filters invalid candles, and merges results in order', async () => {
    const now = Date.parse('2026-11-22T00:00:00Z');
    const earliest = now - 730 * bitcoinDay;
    const boundary = now - 365 * bitcoinDay;
    const candle = (time: number, close: number) => ({
      symbol: 'BTCINR', interval: '1d', openTime: new Date(time).toISOString(), close,
    });
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ intervals: { '1d': { earliest: new Date(earliest).toISOString() } } }))
      .mockResolvedValueOnce(Response.json([candle(boundary, 5), candle(earliest, 4)]))
      .mockResolvedValueOnce(Response.json([
        candle(now - bitcoinDay, 6), candle(boundary, 5), { ...candle(now, 0), symbol: 'BTCUSDT' },
      ]));
    vi.stubGlobal('fetch', fetchMock);
    const signal = new AbortController().signal;
    const points = await bitcoinDataService.loadHistory('ALL', signal, now);
    expect(points.map(({ value }) => value)).toEqual([4, 5, 6]);
    expect(fetchMock.mock.calls[0][0]).toBe('/api/v1/market/btc/history/coverage');
    const searches = fetchMock.mock.calls.slice(1).map(([url]) => new URL(String(url), 'http://localhost').searchParams);
    expect(searches.map((params) => params.get('interval'))).toEqual(['1d', '1d']);
    expect(searches.map((params) => Number(params.get('endTime')) - Number(params.get('startTime'))))
      .toEqual([365 * bitcoinDay, 365 * bitcoinDay]);
  });

  it('requires the BTC/INR contract and uses only the exchange timestamp', async () => {
    const socket = { symbol: 'BTCINR', lastPrice: '6500000', receivedAt: '2026-11-22T00:00:05Z', source: 'SOCKET' };
    vi.stubGlobal('fetch', vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ ...socket, exchangeTimestamp: '2026-11-22T00:00:00Z' }))
      .mockResolvedValueOnce(Response.json(socket))
      .mockResolvedValueOnce(Response.json({ ...socket, symbol: 'BTCUSDT', exchangeTimestamp: '2026-11-22T00:00:00Z' })));
    const signal = new AbortController().signal;
    await expect(bitcoinDataService.loadQuote(signal)).resolves.toEqual({
      value: 6500000, timestamp: '2026-11-22T00:00:00.000Z', origin: 'SOCKET', change24h: null,
    });
    await expect(bitcoinDataService.loadQuote(signal)).rejects.toThrow('BTC/INR');
    await expect(bitcoinDataService.loadQuote(signal)).rejects.toThrow('BTC/INR');
  });
});
