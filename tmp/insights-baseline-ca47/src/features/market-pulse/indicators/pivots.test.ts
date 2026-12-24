import { describe, expect, it, vi } from 'vitest';
import { createIndicator, indicatorDefinition, indicatorTitle, parseIndicators } from './definitions';
import { parsePivotHistory } from './pivotDataService';
import { createPivotCalculator, pivotLevels, pivotSetAt, resolvePivotTimeframe, traditionalPivots, type PivotPeriod } from './pivots';

const golden = { high: 110, low: 90, close: 106 };
const period = (date: string, completed: PivotPeriod['completed']): PivotPeriod => ({
  date, next: new Date(Date.parse(date) + 86_400_000).toISOString().slice(0, 10), completed,
});

describe('Traditional pivots', () => {
  it('matches the eleven golden values and supports a flat candle', () => {
    expect(traditionalPivots(golden)).toEqual({ P: 102, R1: 114, R2: 122, R3: 134, R4: 146, R5: 158,
      S1: 94, S2: 82, S3: 74, S4: 66, S5: 58 });
    expect(Object.values(traditionalPivots({ high: 95, low: 95, close: 95 }))).toEqual(Array(11).fill(95));
    expect(traditionalPivots({ high: 3, low: 1, close: 1 }).P).toBe(5 / 3);
  });

  it('resolves Auto at 15m, and explicitly daily pivots agree between 5m and 15m', () => {
    expect(resolvePivotTimeframe('Auto', 15)).toBe('Daily');
    expect(resolvePivotTimeframe('Auto', 30)).toBe('Weekly');
    expect(resolvePivotTimeframe('Auto', 1440)).toBe('Monthly');
    const source = [period('2026-11-20', golden), period('2026-11-23', null)];
    const displayed = [5, 15].map((interval) => {
      expect(resolvePivotTimeframe('Daily', interval)).toBe('Daily');
      return createPivotCalculator()(source, 1);
    });
    expect(displayed[0]).toEqual(displayed[1]);
    expect(displayed[0][0].values?.P).toBe(102);
  });

  it('uses the preceding exchange session after a holiday and leaves a missing predecessor unavailable', () => {
    const fixture = [period('2026-11-20', golden), period('2026-11-24', null),
      period('2026-11-25', { high: 210, low: 180, close: 198 }), period('2026-11-26', null)];
    const sets = createPivotCalculator()(fixture, 3);
    expect(sets.map(({ source }) => source)).toEqual(['2026-11-20', '2026-11-24', '2026-11-25']);
    expect(sets.map(({ values }) => values?.P)).toEqual([102, undefined, 196]);
    expect(pivotSetAt(sets, '2026-11-23')).toBeUndefined();
    expect(pivotSetAt(sets, '2026-11-24')?.values?.P).toBe(102);
  });

  it('is stable at midday, rolls once, and recalculates only the dependent set after a correction', () => {
    const formula = vi.fn(traditionalPivots);
    const calculate = createPivotCalculator(formula);
    const prior = period('2026-11-20', golden);
    const monday = period('2026-11-23', null);
    const opening = calculate([prior, monday], 2);
    const midday = calculate([prior, { ...monday, completed: { high: 130, low: 99, close: 101 } }], 2);
    expect(midday[1].values).toBe(opening[1].values);
    expect(formula).toHaveBeenCalledTimes(1);

    const finalizedMonday = { ...monday, completed: { high: 131, low: 99, close: 103 } };
    const tuesday = period('2026-11-24', null);
    const rolled = calculate([prior, finalizedMonday, tuesday], 2);
    expect(rolled.map(({ date }) => date)).toEqual(['2026-11-23', '2026-11-24']);
    expect(rolled[1].values?.P).toBe(111);
    expect(calculate([prior, finalizedMonday, tuesday], 2)).toEqual(rolled);
    expect(formula).toHaveBeenCalledTimes(2);
    const corrected = calculate([prior, { ...finalizedMonday, completed: { ...finalizedMonday.completed, close: 106 } }, tuesday], 2);
    expect(corrected[0].values).toBe(rolled[0].values);
    expect(corrected[1].values?.P).toBe(112);
    expect(formula).toHaveBeenCalledTimes(3);
  });

  it('restores the default legend and independent style settings alongside an older saved EMA', () => {
    const definition = indicatorDefinition('pivots')!;
    const legacy = createIndicator(indicatorDefinition('ema')!, []);
    const instance = createIndicator(definition, []);
    expect(indicatorTitle(definition, instance)).toBe('Pivots Traditional Auto 3');
    expect(instance.pivot).toEqual({ timeframe: 'Auto', labels: true, prices: false, width: 1, levels: pivotLevels });
    const customized = { ...instance, period: 4, color: '#e8a252', visible: false,
      pivot: { timeframe: 'Weekly', levels: ['P', 'R2'], labels: false, prices: true, width: 3 } };
    expect(parseIndicators(JSON.parse(JSON.stringify([legacy, customized])))).toEqual([legacy, customized]);
  });

  it('retains the calendar slot even when the source arrives invalid or missing', () => {
    const data = parsePivotHistory({ periods: [{ ...period('2026-12-02', golden), completed: { ...golden, close: 120 } },
      period('2026-12-03', null)], sessions: [] });
    expect(data.periods).toEqual([period('2026-12-02', null), period('2026-12-03', null)]);
  });
});
