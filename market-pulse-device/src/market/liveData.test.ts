// @vitest-environment jsdom
import { afterEach, expect, it } from 'vitest';
import { downsample, mergePoints, order, parseQuote, placeholder, summarize } from './liveData';
import { marketCache } from './MarketDataCacheService';
import { retryDelay } from './LiveMarketDataProvider';
import type { MarketInstrument } from './types';

const now = Date.parse('2026-12-24T08:00:00Z');
const quote: MarketInstrument = {
  ...placeholder('NIFTY50'), currentPrice: 100, previousClose: 95, lastUpdated: now, change: 5, changePercent: 5.26,
  sessionDate: '2026-12-24', source: 'UPSTOX', marketStatus: 'OPEN', dataStatus: 'FRESH',
};

afterEach(() => localStorage.clear());

it('bounds reconnect delays and adds jitter', () => {
  expect([0, 1, 2, 3, 4, 5, 60].map(n => retryDelay(n, .5))).toEqual([1000, 2000, 4000, 8000, 16000, 30000, 30000]);
  expect(retryDelay(2, 0)).toBeLessThan(retryDelay(2, 1));
});

it('does not mix sessions, duplicate a minute or overwrite a newer quote', () => {
  const prices = mergePoints(quote, [
    { timestamp: now - 86400000, price: 1 }, { timestamp: now - 120000, price: 90 },
    { timestamp: now - 60000, price: 91 }, { timestamp: now + 60000, price: 99 },
    { timestamp: now, price: 101 }, { timestamp: now - 180000, price: Infinity },
  ], [{ timestamp: now - 51000, price: 93 }]);
  expect(prices.map(p => p.price)).toEqual([90, 93, 100]);
  const session = Array.from({ length: 900 }, (_, timestamp) => ({
    timestamp, price: timestamp === 178 ? 0.1 : timestamp === 179 ? 300 : 100,
  }));
  const reduced = downsample(session);
  expect(reduced.length).toBeLessThanOrEqual(120);
  expect(reduced).toEqual(expect.arrayContaining([session[0], session[178], session[179], session.at(-1)]));
});

it('restores only validated live data with original time and a cached indicator', () => {
  marketCache.save([{ quote, points: [{ timestamp: now - 60000, price: 95 }] }]);
  expect(marketCache.load()[0]?.quote).toMatchObject({ lastUpdated: now, dataStatus: 'CACHED', historicalPrices: [95, 100] });
  const key = localStorage.key(0)!;
  for (const invalid of ['[', '{"version":2}', '{"version":1,"rows":[null]}']) {
    localStorage.setItem(key, invalid);
    expect(marketCache.load()).toEqual([]);
  }
  expect(parseQuote({ ...quote, currentPrice: -2 })).toBeNull();
  expect(parseQuote({ ...quote, source: 'MOCK' })).toBeNull();
  expect(parseQuote({ ...quote, symbol: 'GOLD', exchange: 'MCX', contract: {} })).toBeNull();
  expect(parseQuote({ ...quote, previousClose: 0 })?.changePercent).toBeNull();
});

it('requires fresh open markets for LIVE and separates provider failure from closures', () => {
  const rows = order.map(symbol => ({ ...quote, symbol }));
  expect(summarize(rows, 'CONNECTED')).toBe('CONNECTED');
  expect(summarize(rows, 'AUTH_REQUIRED')).toBe('STALE');
  rows[0]!.dataStatus = 'DELAYED';
  expect(summarize(rows, 'CONNECTED')).toBe('DELAYED');
  rows[0]!.dataStatus = 'STALE';
  expect(summarize(rows, 'CONNECTED')).toBe('PARTIAL');
  rows.forEach(row => { row.marketStatus = 'CLOSED'; row.dataStatus = 'CACHED'; });
  expect(summarize(rows, 'CONNECTED')).toBe('MARKET_CLOSED');
});
