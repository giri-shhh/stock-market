export const pivotLevels = ['P', 'R1', 'R2', 'R3', 'R4', 'R5', 'S1', 'S2', 'S3', 'S4', 'S5'] as const;
export const pivotTimeframes = ['Auto', 'Daily', 'Weekly', 'Monthly'] as const;
export const maxPivotSets = 24;

export type PivotLevel = typeof pivotLevels[number];
export type PivotTimeframe = typeof pivotTimeframes[number];
export type PivotPeriodicity = Exclude<PivotTimeframe, 'Auto'>;
export type PivotValues = Record<PivotLevel, number>;
export type PivotMethod = (bar: PivotOhlc) => PivotValues;
export interface PivotOhlc { high: number; low: number; close: number }
export interface PivotSession { date: string; open: number; close: number }
export interface PivotPeriod { date: string; next: string; completed: PivotOhlc | null }
export interface PivotHistory { periods: PivotPeriod[]; sessions: PivotSession[] }
export interface PivotSet { date: string; next: string; source?: string; values?: PivotValues }

export function dailyPivotPeriods(bars: readonly (PivotOhlc & { session?: string; completed: boolean })[],
  last: string, resolution: PivotPeriodicity): PivotPeriod[] {
  const day = 86_400_000;
  const date = (time: number) => new Date(time).toISOString().slice(0, 10);
  const periodStart = (session: string) => {
    const time = Date.parse(`${session}T00:00:00Z`);
    const utc = new Date(time);
    if (resolution === 'Weekly') return time - (utc.getUTCDay() + 6) % 7 * day;
    if (resolution === 'Monthly') return Date.UTC(utc.getUTCFullYear(), utc.getUTCMonth(), 1);
    return time;
  };
  const current = periodStart(last);
  const periods = new Map<number, PivotOhlc>();
  for (const bar of bars) {
    if (!bar.completed || !bar.session || bar.session >= last) continue;
    const time = periodStart(bar.session);
    const previous = periods.get(time);
    periods.set(time, { high: Math.max(bar.high, previous?.high ?? bar.high),
      low: Math.min(bar.low, previous?.low ?? bar.low), close: bar.close });
  }
  const starts = [...new Set([...periods.keys(), current])];
  return starts.map((start, index) => {
    const utc = new Date(start);
    const next = resolution === 'Monthly' ? Date.UTC(utc.getUTCFullYear(), utc.getUTCMonth() + 1, 1)
      : start + (resolution === 'Weekly' ? 7 : 1) * day;
    return { date: date(start), next: date(next),
      completed: start < current && (index > 0 || resolution === 'Daily') ? periods.get(start) ?? null : null };
  });
}

export interface PivotSettings {
  timeframe: PivotTimeframe;
  levels: PivotLevel[];
  labels: boolean;
  prices: boolean;
  width: number;
}

export function pivotSettings(raw: unknown): PivotSettings {
  const saved = (raw && typeof raw === 'object' ? raw : {}) as Partial<PivotSettings>;
  return {
    timeframe: saved.timeframe && pivotTimeframes.includes(saved.timeframe) ? saved.timeframe : 'Auto',
    levels: Array.isArray(saved.levels) ? pivotLevels.filter((level) => saved.levels!.includes(level)) : [...pivotLevels],
    labels: typeof saved.labels === 'boolean' ? saved.labels : true,
    prices: typeof saved.prices === 'boolean' ? saved.prices : false,
    width: Number.isInteger(saved.width) && saved.width! >= 1 && saved.width! <= 4 ? saved.width! : 1,
  };
}

export function resolvePivotTimeframe(timeframe: PivotTimeframe, chartMinutes: number): PivotPeriodicity {
  if (timeframe !== 'Auto') return timeframe;
  return chartMinutes <= 15 ? 'Daily' : chartMinutes < 1440 ? 'Weekly' : 'Monthly';
}

export const traditionalPivots: PivotMethod = ({ high, low, close }) => {
  const P = (high + low + close) / 3;
  const up = P - low, down = high - P, range = high - low;
  return {
    P, R1: P + up, R2: P + range, R3: high + 2 * up, R4: high + 3 * up, R5: high + 4 * up,
    S1: P - down, S2: P - range, S3: low - 2 * down, S4: low - 3 * down, S5: low - 4 * down,
  };
};

export function createPivotCalculator(method: PivotMethod = traditionalPivots) {
  let cache = new Map<string, { bar: PivotOhlc; values: PivotValues }>();
  return (periods: readonly PivotPeriod[], count: number): PivotSet[] => {
    const first = Math.max(0, periods.length - count);
    const used = new Map<string, { bar: PivotOhlc; values: PivotValues }>();
    const sets = periods.slice(first).map(({ date, next }, index): PivotSet => {
      const previous = periods[first + index - 1];
      if (!previous?.completed) return { date, next, source: previous?.date };
      const { high, low, close } = previous.completed;
      const cached = cache.get(previous.date);
      const reading = cached && cached.bar.high === high && cached.bar.low === low && cached.bar.close === close
        ? cached : { bar: previous.completed, values: method(previous.completed) };
      used.set(previous.date, reading);
      return { date, next, source: previous.date, values: reading.values };
    });
    cache = used;
    return sets;
  };
}

export const pivotDateStart = (date: string) => Date.parse(`${date}T00:00:00+05:30`);

export function pivotSetAt(sets: readonly PivotSet[], date: string) {
  return sets.find(({ date: start, next }) => date >= start && date < next);
}
