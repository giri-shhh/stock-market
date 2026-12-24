import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HISTORY_SIZE, MockMarketDataProvider } from './MockMarketDataProvider';
import { changes, direction, formatPercent, formatPrice } from './quotes';
import { chartPath } from './SparklineChart';

it('compares with the close, rounds at quote precision and removes negative zero', () => {
  expect(changes(102.45, 100, 2)).toEqual({ change: 2.45, changePercent: 2.45 });
  expect(changes(98, 100, 0)).toEqual({ change: -2, changePercent: -2 });
  expect(changes(999.99, 1000, 2).changePercent).toBe(0);
  expect(direction(0)).toBe('neutral');
  expect(formatPercent(-0.0001)).toBe('0.00%');
});

it('formats reference values and supports fractional commodity prices', async () => {
  const quotes = await new MockMarketDataProvider().getSnapshot();
  expect(quotes.map(formatPrice)).toEqual(['25,842.30', '84,510.75', '₹1,32,480', '₹1,86,250']);
  expect(quotes.map(q => formatPercent(q.changePercent))).toEqual(['+0.62%', '+0.54%', '-0.28%', '+1.14%']);
  expect(formatPrice({ ...quotes[2]!, decimalPlaces: 2 })).toBe('₹1,32,480.00');
});

it('handles missing, invalid, single, flat and scaled series', () => {
  expect(chartPath([])).toBe('');
  expect(chartPath([NaN, Infinity])).toBe('');
  expect(chartPath([9])).toBe('M0 50H300');
  expect(chartPath([9, NaN, 9])).toBe('M0 50H300');
  expect(chartPath([2, Infinity, 4, 3])).toBe('M0.0 90.0L150.0 10.0L300.0 50.0');
});

describe('simulator lifecycle', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); });

  it('prevents duplicate timers and subscriptions, stops and resumes', async () => {
    const feed = new MockMarketDataProvider(1000);
    const listener = vi.fn();
    const unsubscribe = feed.subscribe(listener);
    feed.subscribe(listener);
    await feed.connect();
    await feed.connect();
    vi.advanceTimersByTime(1000);
    expect(listener).toHaveBeenCalledTimes(4);
    feed.disconnect();
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(5000);
    await feed.connect();
    vi.advanceTimersByTime(1000);
    expect(listener).toHaveBeenCalledTimes(8);
    unsubscribe();
    vi.advanceTimersByTime(1000);
    expect(listener).toHaveBeenCalledTimes(8);
    feed.disconnect();
  });

  it('updates the endpoint each tick, samples every ten seconds and bounds history', async () => {
    const feed = new MockMarketDataProvider(1000, 10000, 33);
    const sample = async () => (await feed.getSnapshot())[0]!;
    const start = await sample();
    await feed.connect();
    vi.advanceTimersByTime(9000);
    const nine = await sample();
    expect(nine.historicalPrices.slice(0, -1)).toEqual(start.historicalPrices.slice(0, -1));
    expect(nine.historicalPrices.at(-1)).toBe(nine.currentPrice);
    vi.advanceTimersByTime(1000);
    const ten = await sample();
    expect(ten.historicalPrices.slice(0, -1)).toEqual(nine.historicalPrices.slice(1));
    vi.advanceTimersByTime(3600000);
    for (const q of await feed.getSnapshot()) {
      expect(q.historicalPrices).toHaveLength(HISTORY_SIZE);
      expect(q.historicalPrices.at(-1)).toBe(q.currentPrice);
      expect(q.historicalPrices.every(p => p >= 0 && Number(p.toFixed(q.decimalPlaces)) === p)).toBe(true);
    }
    feed.disconnect();
  });

  it('repeats seeded ticks and produces gains, losses and unchanged prices', async () => {
    const a = new MockMarketDataProvider(1000, 10000, 17);
    const b = new MockMarketDataProvider(1000, 10000, 17);
    const movements = new Set<number>();
    let last = (await a.getSnapshot())[0]!.currentPrice;
    a.subscribe(q => {
      if (q.id !== 'nifty') return;
      if (q.currentPrice === null) throw new Error('Expected a simulated price');
      movements.add(Math.sign(q.currentPrice - last));
      last = q.currentPrice;
    });
    await a.connect();
    await b.connect();
    vi.advanceTimersByTime(100000);
    expect(movements).toEqual(new Set([-1, 0, 1]));
    expect(await a.getSnapshot()).toEqual(await b.getSnapshot());
    a.disconnect();
    b.disconnect();
  });

  it('freezes only closed instruments and resumes on reopen', async () => {
    const feed = new MockMarketDataProvider(1000);
    await feed.connect();
    feed.setClosed(true, 'nifty');
    const before = await feed.getSnapshot();
    vi.advanceTimersByTime(20000);
    const after = await feed.getSnapshot();
    expect(after[0]).toEqual(before[0]);
    expect(after[0]?.marketStatus).toBe('CLOSED');
    expect(after[1]?.lastUpdated).not.toEqual(before[1]?.lastUpdated);
    feed.setClosed(false);
    vi.advanceTimersByTime(1000);
    expect((await feed.getSnapshot())[0]?.lastUpdated).not.toEqual(before[0]?.lastUpdated);
    feed.disconnect();
  });
});
