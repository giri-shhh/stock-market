import { describe, expect, it } from 'vitest';
import { aggregateSession, breadth, dailyPivots, futureBasis, indicatorValues,
  yearlyRange } from './indexModel';
import type { Constituent, FutureQuote } from './indexDataService';
import type { UpstoxQuote } from './upstoxDataService';

const date = '2026-11-25';
const open = Date.parse(date + 'T09:15:00+05:30');
const bars = (count: number) => Array.from({ length: count }, (_, index) => ({
  start: open + index * 60_000, open: 100 + index, high: 102 + index, low: 99 + index, close: 101 + index,
}));

describe('index analytics', () => {
  it('aggregates from the exchange open and needs enough real candles to warm up', () => {
    const minutes = bars(6);
    expect(aggregateSession(minutes, '5m', open)).toEqual([
      { ...minutes[0], high: 106, close: 105, provisional: undefined }, minutes[5],
    ]);
    const short = indicatorValues(bars(14));
    expect(short.ema14.at(-1)).not.toBeNull();
    expect(short.ema21.at(-1)).toBeNull();
    expect(short.rsi).toBeNull();
    expect(short.macd).toBeNull();
    expect(indicatorValues(bars(33)).signal).toBeNull();
    expect(indicatorValues(bars(34)).rsi).toBe(100);
    expect(indicatorValues(bars(34)).signal).toBeCloseTo(7);
  });

  it('uses the last completed daily candle before the chart session for pivots', () => {
    const prior = { ...bars(1)[0], start: Date.parse('2026-11-24T00:00:00+05:30'), high: 130, low: 90, close: 110 };
    expect(dailyPivots([prior, ...bars(1)], date)).toMatchObject({ baseline: '2026-11-24', pivot: 110, r1: 130, s1: 90 });
    expect(dailyPivots(bars(1), date)).toBeNull();
  });

  it('requires daily coverage across the trailing year and anchors the range to the quote session', () => {
    const end = Date.parse(date + 'T00:00:00+05:30');
    const daily = Array.from({ length: 53 }, (_, index) => ({
      ...bars(1)[0], start: end - (52 - index) * 604_800_000,
    }));
    expect(yearlyRange(daily, date, 90, 116)).toEqual({ low: 90, high: 116 });
    expect(yearlyRange(daily.slice(5), date, 90, 116)).toBeNull();
    expect(yearlyRange(daily.slice(0, -1), date, null, null)).toBeNull();
  });

  it('keeps missing or stale or previous-session quotes out of breadth', () => {
    const member = (changePercent: number | null, timestamp = open, session = date, marketState = 'OPEN'): Constituent => ({
      symbol: 'TEST', name: 'Company', sector: 'IT',
      quote: { value: 100, timestamp, changePercent, session, marketState, freshnessMs: 90_000, streaming: false },
    });
    expect(breadth([member(1), member(-1), member(0), member(null), member(3, open - 90_000),
      member(2, open, '2026-11-24'), member(3, open - 90_000, date, 'CLOSED')], date, open))
      .toEqual({ advancing: 2, declining: 1, flat: 1, unpriced: 3 });
  });

  it('only compares spot and futures in comparable sessions with aligned timestamps', () => {
    const spot: UpstoxQuote = { id: 'nifty-50', value: 100, timestamp: open, session: date,
      marketState: 'OPEN', sessionChange: null, sessionChangePercent: null };
    const future: FutureQuote = { key: 'NSE_FO|123', label: 'NIFTY FUT', expiry: '2026-12-29',
      ltp: 110, change: null, changePercent: null, timestamp: open + 1_000, session: date, oi: null };
    expect(futureBasis(future, spot, open + 1_000)).toBe(10);
    expect(futureBasis({ ...future, session: '2026-11-24' }, spot, open + 1_000)).toBeNull();
    expect(futureBasis(future, spot, open + 91_000)).toBeNull();
    expect(futureBasis(future, { ...spot, marketState: 'CLOSED' }, open + 91_000)).toBe(10);
  });
});
