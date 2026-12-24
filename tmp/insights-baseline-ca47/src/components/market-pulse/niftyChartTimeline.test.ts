import { expect, it } from 'vitest';
import { futureChartSlots, readoutStart } from './niftyChartTimeline';

it('keeps future readouts on the latest traded candle as new candles arrive', () => {
  const last = Date.parse('2026-12-04T15:15:00+05:30');
  const [next, later] = futureChartSlots(last, '30m', new Map());
  expect(readoutStart(undefined, last)).toBe(last);
  expect(readoutStart(later.time, last)).toBe(last);
  expect(readoutStart(later.time, next.time * 1000)).toBe(next.time * 1000);
  expect(readoutStart(next.time, later.time * 1000)).toBe(next.time * 1000);
  expect(readoutStart(later.time, undefined)).toBeUndefined();
});

it('continues the interval and rolls the NSE grid from Friday through the next session', () => {
  const last = Date.parse('2026-12-04T14:45:00+05:30');
  expect(futureChartSlots(last, '30m', new Map()).slice(0, 3)).toEqual([
    { time: Date.parse('2026-12-04T15:15:00+05:30') / 1000, projected: true },
    { time: Date.parse('2026-12-07T09:15:00+05:30') / 1000, projected: true },
    { time: Date.parse('2026-12-07T09:45:00+05:30') / 1000, projected: true },
  ]);
  expect(futureChartSlots(last, '30m')[1].time).toBe(last / 1000 + 3_600);
});

it('provides daily slots for future NSE sessions and retains the daily candle timestamp convention', () => {
  const last = Date.parse('2026-12-04T00:00:00+05:30');
  expect(futureChartSlots(last, '1D', new Map()).slice(0, 2)).toEqual([
    { time: Date.parse('2026-12-07T00:00:00+05:30') / 1000, projected: true },
    { time: Date.parse('2026-12-08T00:00:00+05:30') / 1000, projected: true },
  ]);
  expect(futureChartSlots(last, '1D')[0].time).toBe(last / 1000 + 86_400);
});
