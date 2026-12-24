import { describe, expect, it } from 'vitest';
import { IndicatorReplay, type StudyPoint, type StudyRequest } from './replay';
import { atrStudy, bollingerStudy, macdStudy, smaStudy, supertrendStudy, trueRange, volumeStudy, vwapStudy,
  type StudyCalculation, type StudyCandle } from './studies';
import { niftyIntradayPreset, parseIndicators, settingsError, indicatorDefinition } from './definitions';

const candle = (close: number, fields: Partial<StudyCandle> = {}): StudyCandle => ({
  close, start: 0, high: close, low: close, completed: true, ...fields,
});

function evaluate(calculation: StudyCalculation, bars: StudyCandle[]) {
  return bars.map((bar, i) => calculation(bar, trueRange(bar, bars[i - 1]?.close), true));
}

describe('milestone 2 study references', () => {
  it('seeds SMA 9 at the ninth close and rolls the oldest close out', () => {
    const closes = Array.from({ length: 11 }, (_, i) => candle(i + 1));
    expect(evaluate(smaStudy(9), closes).map(({ values }) => values[0])).toEqual([...Array(8).fill(null), 5, 6, 7]);
  });

  it('uses population variance and keeps flat Bollinger Bands equal, even at a large price offset', () => {
    const offset = 1_000_000_000;
    const flat = evaluate(bollingerStudy(20, 2), Array.from({ length: 22 }, () => candle(offset)));
    expect(flat[18].values).toEqual([null, null, null]);
    expect(flat.slice(19).map(({ values }) => values)).toEqual(Array(3).fill([offset, offset, offset]));
    const bars = evaluate(bollingerStudy(3, 2), [2, 4, 6, 8].map((value) => candle(offset + value)));
    const width = 2 * Math.sqrt(8 / 3);
    expect(bars[2].values).toEqual([offset + 4 + width, offset + 4, offset + 4 - width]);
    expect(bars[3].values).toEqual([offset + 6 + width, offset + 6, offset + 6 - width]);
  });

  it('includes price gaps in ATR and uses the first bar range without a prior close', () => {
    const first = candle(100, { high: 101, low: 99 });
    const gap = candle(110, { high: 112, low: 109 });
    expect(trueRange(first)).toBe(2);
    expect(trueRange(gap, first.close)).toBe(12);
    const bars = [first, ...Array(12).fill(first), gap, candle(109, { high: 110, low: 108 })];
    const result = evaluate(atrStudy(14), bars).map(({ values }) => values[0]);
    expect(result.slice(0, 13)).toEqual(Array(13).fill(null));
    expect(result[13]).toBeCloseTo(38 / 14, 13);
    expect(result[14]).toBeCloseTo((13 * (38 / 14) + 2) / 14, 13);
  });

  it('matches independent Supertrend band values through six reversals', () => {
    const result = evaluate(supertrendStudy(2, 1), [100, 100, 120, 80, 140, 60, 160, 40].map((close) => candle(close)));
    expect(result.map(({ values }) => values[0])).toEqual([null, 100, 110, 105, 97.5, 121.25, 79.375, 140.3125]);
    expect(result.map(({ direction }) => direction)).toEqual([undefined, 'down', 'up', 'down', 'up', 'down', 'up', 'down']);
  });

  it('keeps direction on equality and replaces a provisional Supertrend reversal on recovery', () => {
    const trend = supertrendStudy(2, 1);
    evaluate(trend, [100, 100, 120].map((close) => candle(close)));
    expect(trend(candle(110), 10, false)).toEqual({ values: [110], direction: 'up' });
    expect(trend(candle(80), 40, false)).toEqual({ values: [105], direction: 'down' });
    expect(trend(candle(125, { high: 125, low: 80 }), 45, true)).toEqual({ values: [110], direction: 'up' });
  });

  it('seeds MACD and its signal independently and publishes histogram, MACD, signal in order', () => {
    const result = evaluate(macdStudy(2, 3, 2), [1, 2, 3, 2, 1, 4].map((close) => candle(close)));
    expect(result[1].values).toEqual([null, null, null]);
    expect(result[2].values).toEqual([null, 0.5, null]);
    const expected = [[-1 / 6, 1 / 6, 1 / 3], [-4 / 27, -1 / 9, 1 / 27], [37 / 324, 41 / 108, 43 / 162]];
    expected.forEach((row, i) => row.forEach((value, j) => expect(result[i + 3].values[j]).toBeCloseTo(value, 12)));
    expect(settingsError(indicatorDefinition('macd')!, 12, { fast: 12, signal: 9 })).toMatch(/less than/);
  });

  it('preserves missing volume and true zero, and uses HLC3, zero bars, and session rollover for VWAP', () => {
    const bars = [candle(20, { session: 'A', volume: 0 }), candle(24, { high: 33, low: 21, session: 'A', volume: 5 }),
      candle(99, { session: 'A', volume: 0 }), candle(80, { session: 'B', volume: null }),
      candle(220, { session: 'C', volume: 3 })];
    expect(evaluate(volumeStudy, bars).map(({ values }) => values[0])).toEqual([0, 5, 0, null, 3]);
    expect(evaluate(vwapStudy(), bars).map(({ values }) => values[0])).toEqual([null, 26, 26, null, 220]);
  });

  it('applies a stable preset and restores old saved EMA layouts', () => {
    const preset = niftyIntradayPreset();
    expect(preset.map(({ definitionId }) => definitionId)).toEqual(['volume', 'bollinger', 'supertrend', 'sma', 'ema', 'vwap', 'macd', 'atr', 'rsi']);
    expect(niftyIntradayPreset()).toEqual(preset);
    expect(parseIndicators(JSON.parse(JSON.stringify(preset)))).toEqual(preset);
    const legacy = { id: 'old-ema', definitionId: 'ema', definitionVersion: 1, period: 21,
      visible: false, color: '#123456', pane: 'price' };
    expect(parseIndicators([legacy])).toEqual([legacy]);
  });
});

const sessions = [{ start: 0, session: 'A' }, { start: 60_000, session: 'A' }];

it('commits the revised VWAP volume snapshot exactly once', () => {
  const replay = new IndicatorReplay();
  const studies = [{ id: 'vwap', definitionId: 'vwap', period: 1, generation: 1 }];
  const sync = (from: number, candles: StudyCandle[]) => replay.sync({ from, candles, studies, visibleFrom: 0 });
  const first = candle(100, { ...sessions[0], volume: 10 });
  const revision = candle(110, { ...sessions[1], volume: 5, completed: false });
  sync(0, [first]);
  expect(sync(1, [revision])[0].points[0].value).toBeCloseTo(103.333333333333, 10);
  expect(sync(1, [{ ...revision, volume: 10 }])[0].points[0].value).toBe(105);
  const final = { ...revision, volume: 10, completed: true };
  expect(sync(1, [final])[0].points[0].value).toBe(105);
  expect(sync(1, [final])[0].points.at(-1)?.value).toBe(105);
  expect(sync(2, [candle(100, { ...sessions[1], start: 120_000, volume: 10 })])[0].points[0].value).toBeCloseTo(3100 / 30, 11);
});

it('matches historical and live finalized outputs within 1e-10, including price gaps, missing volume, and trend direction', () => {
  const studies: StudyRequest[] = niftyIntradayPreset().map(({ id, definitionId, period, settings }) => ({
    id, definitionId, period, settings, generation: 1,
  }));
  const recorded = Array.from({ length: 80 }, (_, i) => {
    const close = 100 + (i % 11) * 2 + (i % 2 ? -8 : 26);
    return candle(close, { start: (i + Number(i > 34)) * 60_000, open: close - 2, high: close + 2, low: close - 3,
      session: i < 50 ? 'A' : 'B', sessionComplete: i !== 35, volume: i === 35 ? null : i % 7 });
  });
  const historical = new IndicatorReplay().sync({ from: 0, candles: recorded, visibleFrom: 0, studies });
  const live = new IndicatorReplay();
  const finalized = new Map(studies.map(({ id }) => [id, new Map<number, StudyPoint>()]));
  recorded.forEach((bar, from) => {
    for (const revision of [{ ...bar, close: bar.close - 1, volume: 1, completed: false },
      { ...bar, close: bar.close + 1, completed: false }, bar]) {
      const result = live.sync({ from, candles: [revision], visibleFrom: 0, studies });
      if (revision.completed) for (const { id, points } of result) for (const point of points) finalized.get(id)!.set(point.start, point);
    }
    expect(live.sync({ from: from + 1, candles: [], visibleFrom: 0, studies })).toEqual([]);
  });
  for (const { id, points } of historical) for (const expected of points) {
    const actual = finalized.get(id)!.get(expected.start)!;
    expect(actual.direction).toEqual(expected.direction);
    (expected.outputs ?? [expected.value]).forEach((value, index) => {
      const received = (actual.outputs ?? [actual.value])[index];
      if (value === null) expect(received).toBeNull();
      else { expect(received).not.toBeNull(); expect(Math.abs(received! - value)).toBeLessThanOrEqual(1e-10); }
    });
  }
});
