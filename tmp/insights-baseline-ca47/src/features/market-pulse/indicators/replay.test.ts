import { describe, expect, it } from 'vitest';
import { createEma, createRsi, evaluateCloses } from './calculations';
import { IndicatorReplay, type IndicatorCandle, type ReplayRequest } from './replay';

describe('indicator calculations', () => {
  it('seeds EMA 9 with the first nine closes and smooths subsequent closes', () => {
    const closes = [1, 2, 3, 4, 5, 6, 7, 8, 9, 15, 2];
    expect(evaluateCloses(createEma(9), closes)).toEqual([...Array(8).fill(null), 5, 7, 6]);
    expect(evaluateCloses(createEma(1), [15, 2])).toEqual([15, 2]);
  });

  it('uses 14 changes to seed RSI and then applies Wilder smoothing', () => {
    const closes = [100, 102, 101, 103, 102, 104, 103, 105, 104, 106, 105, 107, 106, 108, 107, 111, 108];
    const values = evaluateCloses(createRsi(14), closes);
    expect(values.slice(0, 14)).toEqual(Array(14).fill(null));
    expect(values[14]).toBeCloseTo(100 * 14 / 21, 10);
    expect(values[15]).toBeCloseTo(100 * 17 / 23.5, 10);
    expect(values[16]).toBeCloseTo(100 * 221 / 347.5, 10);
  });

  it('handles flat, gain-only, and loss-only markets and rejects invalid lengths', () => {
    for (const [closes, expected] of [[[4, 4, 4], 50], [[4, 5, 6], 100], [[4, 3, 2], 0]] as const) {
      expect(evaluateCloses(createRsi(2), [...closes])).toEqual([null, null, expected]);
    }
    for (const period of [0, -1, 0.5, NaN, Infinity]) {
      expect(() => createEma(period)).toThrow(RangeError);
      expect(() => createRsi(period)).toThrow(RangeError);
    }
  });
});

const candle = (start: number, close: number, completed = true): IndicatorCandle => ({ start, close, completed });
const ema = { id: 'first', definitionId: 'ema', period: 9, generation: 1 };
const rsi = { id: 'second', definitionId: 'rsi', period: 14, generation: 1 };

function run(replay: IndicatorReplay, studies = [ema], visibleFrom = 0) {
  return (from: number, candles: IndicatorCandle[], applied: ReplayRequest['studies'] = studies) =>
    replay.sync({ from, candles, visibleFrom, studies: applied });
}

describe('indicator replay', () => {
  it('rebuilds an already-plotted preview when earlier history arrives', () => {
    const update = run(new IndicatorReplay(), [{ id: 'volume', definitionId: 'volume', period: 1, generation: 1 }]);
    const current = { ...candle(2, 102, false), volume: 12 };
    update(0, [current]);
    expect(update(0, [{ ...candle(1, 101), volume: 20 }, current])).toEqual([
      { id: 'volume', generation: 1, rebuild: true,
        points: [{ start: 1, value: 20, falling: false }, { start: 2, value: 12, falling: false }] },
    ]);
  });

  it('replaces previews and commits an explicitly finalized candle once', () => {
    const update = run(new IndicatorReplay());
    const history = Array.from({ length: 9 }, (_, index) => candle(index, 100));
    update(0, history);
    expect(update(9, [candle(9, 105, false)])[0].points).toEqual([{ start: 9, value: 101 }]);
    expect(update(9, [candle(9, 110, false)])[0].points).toEqual([{ start: 9, value: 102 }]);
    expect(update(9, [candle(9, 110)])[0].points).toEqual([{ start: 9, value: 102 }]);
    expect(update(10, [])).toEqual([]);
    expect(update(10, [candle(10, 100, false)])[0].points).toEqual([{ start: 10, value: 101.6 }]);
  });

  it('matches a clean replay after inferred finality, overlapping revisions, and a committed correction', () => {
    const history = Array.from({ length: 19 }, (_, index) => candle(index, 100 + (index % 4)));
    const applied = [ema, rsi];
    const update = run(new IndicatorReplay(), applied, 15);
    update(0, [...history.slice(0, 18), candle(18, 105, false)]);
    update(18, [candle(18, 110, false)]);
    const current = candle(19, 104, false);
    const appended = update(19, [current]);
    const clean = run(new IndicatorReplay(), applied, 15);
    expect(appended.map(({ points }) => points)).toEqual(clean(0, [...history.slice(0, 18), candle(18, 110), current])
      .map(({ points }) => points.slice(-2)));
    const corrected = [...history.slice(0, 17), candle(17, 99), candle(18, 110), current];
    expect(update(17, corrected.slice(17))).toEqual(run(new IndicatorReplay(), applied, 15)(0, corrected));
  });

  it('uses pre-visible closes without rendering them and rebuilds only the edited instance', () => {
    const closes = Array.from({ length: 16 }, (_, index) => candle(index, index + 1));
    const update = run(new IndicatorReplay(), [ema, rsi], 15);
    const [first, second] = update(0, closes);
    expect(first.points).toEqual([{ start: 15, value: 12 }]);
    expect(second.points).toEqual([{ start: 15, value: 100 }]);
    expect(update(16, [], [{ ...ema, period: 21, generation: 2 }, rsi])).toEqual([
      { id: ema.id, generation: 2, rebuild: true, points: [{ start: 15, value: null }] },
    ]);
  });
});
