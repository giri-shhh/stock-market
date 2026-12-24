import type { UTCTimestamp } from 'lightweight-charts';
import { describe, expect, it } from 'vitest';
import { rulerMeasurement } from './niftyRuler';

const at = (iso: string) => (Date.parse(iso) / 1_000) as UTCTimestamp;
const first = at('2026-12-04T15:23:00+05:30');
const last = at('2026-12-04T15:29:00+05:30');
const next = at('2026-12-07T09:15:00+05:30');
const times = Array.from({ length: 7 }, (_, index) => (first + index * 60) as UTCTimestamp).concat(next);
const displayed = new Map(times.map((time, index) => [time, index]));

describe('Nifty ruler readout', () => {
  it('uses the first anchor as the percentage denominator in either direction', () => {
    const a = { time: first, price: 25_600 }, b = { time: last, price: 25_728 };
    expect(rulerMeasurement([a, b], displayed, 2)).toEqual({ text: '+128.00 pts · +0.50% · 6 bars', direction: 'up' });
    expect(rulerMeasurement([b, a], displayed, 2)).toEqual({ text: '−128.00 pts · −0.50% · 6 bars', direction: 'down' });
    expect(rulerMeasurement([{ ...b, price: 120 }, { ...a, price: 100 }], displayed, 2)?.text)
      .toBe('−20.00 pts · −16.67% · 6 bars');
  });

  it('counts adjacent candles across sessions and skips missing candle slots', () => {
    const a = { time: last, price: 100 }, b = { time: next, price: 100 };
    expect(rulerMeasurement([a, b], displayed, 2)).toEqual({ text: '0.00 pts · 0.00% · 1 bar', direction: 'neutral' });
    const missing = at('2026-12-04T15:28:00+05:30');
    const withGap = new Map(times.filter((time) => time !== missing).map((time, index) => [time, index]));
    expect(rulerMeasurement([{ ...a, time: first }, b], withGap, 2)?.text).toBe('0.00 pts · 0.00% · 6 bars');
    expect(rulerMeasurement([{ ...a, time: missing }, b], withGap, 2)).toBeUndefined();
  });

  it('measures two prices on the same candle and handles a zero baseline', () => {
    expect(rulerMeasurement([{ time: next, price: 0 }, { time: next, price: 1.125 }], displayed, 3)?.text)
      .toBe('+1.125 pts · — · 0 bars');
  });
});
