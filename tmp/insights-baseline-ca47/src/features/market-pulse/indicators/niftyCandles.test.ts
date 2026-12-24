import { expect, it } from 'vitest';
import { mergeUpstoxCandles } from '../useUpstoxMarket';
import { parseHistory, type UpstoxCandle } from '../upstoxDataService';
import { completeVolumeSession, niftySessionCandles } from './niftyCandles';

const session = '2026-12-04';
const start = Date.parse(`${session}T09:15:00+05:30`);
const bar = (minute: number, provisional = false): UpstoxCandle => ({
  start: start + minute * 60_000, open: 100, high: 130, low: 90, close: 100 + minute, revision: 1, provisional,
});

it('rebuilds the chosen timeframe from its session-open buckets and finalizes on rollover', () => {
  const minutes = Array.from({ length: 16 }, (_, minute) => bar(minute, true));
  expect(niftySessionCandles(minutes, session, '5m').map(({ close }) => close)).toEqual([104, 109, 114, 115]);
  expect(niftySessionCandles(minutes, session, '15m').map(({ start, close, completed }) => ({ start, close, completed }))).toEqual([
    { start, close: 114, completed: true }, { start: start + 15 * 60_000, close: 115, completed: false },
  ]);
  expect(niftySessionCandles([bar(13)], session, '15m')[0].completed).toBe(false);
  expect(niftySessionCandles([bar(14)], session, '15m')[0].completed).toBe(true);
});

it('preserves earlier candles while merging duplicate finals, stale previews, and finalized corrections', () => {
  const previous = { session, candles: [bar(0)] };
  const warmup = { ...bar(0), start: start - 86_400_000 };
  const snapshot = parseHistory({ instrumentId: 'nifty-50', interval: '1m', ...previous,
    warmupCandles: [warmup, bar(0)] }, 'nifty-50');
  const cached = mergeUpstoxCandles(previous, snapshot);
  expect(cached.warmupCandles).toEqual([{ ...warmup, volume: null }]);
  expect(mergeUpstoxCandles(cached, previous)).toBe(cached);
  expect(mergeUpstoxCandles(cached, { ...previous, candles: [{ ...bar(0, true), revision: 2 }] })).toBe(cached);
  const corrected = mergeUpstoxCandles(cached, { ...previous, candles: [{ ...bar(0), close: 101, revision: 3 }] });
  expect(corrected.candles[0].close).toBe(101);
  expect(corrected.warmupCandles).toBe(cached.warmupCandles);
});

it('keeps zero volume, ignores cumulative session volume, and waits for the missing cash minutes', () => {
  const minutes = Array.from({ length: 14 }, (_, minute) => ({ ...bar(minute + 1), volume: minute ? 10 : 0 }));
  const first = { ...bar(0), volume: 0 };
  const snapshot = { instrumentId: 'reliance', interval: '1m', session, candles: [first,
    { ...bar(1), vtt: 500 }, { ...bar(2), volume: 8, vtt: 508 }] };
  expect(parseHistory(snapshot, 'reliance').candles.map(({ volume }) => volume)).toEqual([0, null, 8]);
  expect(parseHistory({ ...snapshot, instrumentId: 'nifty-50' }, 'nifty-50').candles.map(({ volume }) => volume))
    .toEqual([null, null, null]);
  expect(completeVolumeSession(minutes, session)).toBe(false);
  expect(niftySessionCandles(minutes, session, '15m', true)[0].volume).toBeNull();
  expect(completeVolumeSession([first, ...minutes], session, bar(15).start)).toBe(false);
  expect(completeVolumeSession([first, ...minutes], session)).toBe(true);
  expect(niftySessionCandles([first, ...minutes], session, '15m', true)[0].volume).toBe(130);
});
