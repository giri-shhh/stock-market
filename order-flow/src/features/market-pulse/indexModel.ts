import { istDate } from './marketFormat';
import { isFreshQuote } from './quoteFreshness';
import type { Constituent, FutureQuote, IndexBar } from './indexDataService';
import type { UpstoxQuote } from './upstoxDataService';
import { createEma, createRsi, evaluateCloses } from './indicators/calculations';

export const indexIntervals = { '1m': 1, '5m': 5, '15m': 15, '30m': 30, '1h': 60, '1D': 1440, '3m': 3, '10m': 10, '2h': 120, '4h': 240, '1W': 10080, '1M': 43200 } as const;
export type IndexInterval = keyof typeof indexIntervals;

export function aggregateSession(bars: IndexBar[], interval: IndexInterval, start: number) {
  const width = indexIntervals[interval] * 60_000;
  const result: IndexBar[] = [];
  for (const candle of bars) {
    const bucket = Math.floor((candle.start - start) / width) * width + start;
    const last = result.at(-1);
    if (last?.start === bucket) {
      last.high = Math.max(last.high, candle.high);
      last.low = Math.min(last.low, candle.low);
      last.close = candle.close;
      if (last.volume !== undefined || candle.volume !== undefined) {
        last.volume = last.volume == null || candle.volume == null ? null : last.volume + candle.volume;
      }
      last.provisional ||= candle.provisional;
    } else {
      result.push({ ...candle, start: bucket });
    }
  }
  return result;
}

export function ema(values: number[], period: number): (number | null)[] {
  return evaluateCloses(createEma(period), values);
}

export function rsiSeries(closes: number[], period = 14): (number | null)[] {
  return evaluateCloses(createRsi(period), closes);
}

export function indicatorValues(bars: IndexBar[]) {
  const closes = bars.map(({ close }) => close);
  const fast = ema(closes, 12), slow = ema(closes, 26);
  const macd = slow.flatMap((value, index) => value === null ? [] : [fast[index]! - value]);
  const signal = ema(macd, 9).at(-1) ?? null;
  const line = macd.at(-1) ?? null;
  return { ema14: ema(closes, 14), ema21: ema(closes, 21), rsi: rsiSeries(closes).at(-1) ?? null, macd: line, signal,
    histogram: line !== null && signal !== null ? line - signal : null };
}

export function classicLevels(baseline: IndexBar) {
  const { high, low, close } = baseline;
  const pivot = (high + low + close) / 3;
  const range = high - low;
  return { baseline: istDate.format(baseline.start), pivot, r1: 2 * pivot - low, s1: 2 * pivot - high,
    r2: pivot + range, s2: pivot - range, r3: high + 2 * (pivot - low), s3: low - 2 * (high - pivot) };
}

export function dailyPivots(dailyBars: IndexBar[], session: string | null) {
  const baseline = session && [...dailyBars].reverse().find((bar) => istDate.format(bar.start) < session);
  return baseline ? classicLevels(baseline) : null;
}

export function yearlyRange(dailyBars: IndexBar[], session: string | null, currentLow: number | null, currentHigh: number | null) {
  if (!session || !dailyBars.length) return null;
  const day = 86_400_000;
  const end = Date.parse(session + 'T00:00:00+05:30');
  const start = end - 364 * day;
  const window = dailyBars.filter(({ start: time }) => time >= start && time <= end);
  const first = window[0], last = window.at(-1);
  if (!first || !last || first.start - start > 7 * day || end - last.start > 7 * day) return null;
  const hasToday = istDate.format(last.start) === session;
  if (!hasToday && (currentLow === null || currentHigh === null)) return null;
  return { low: Math.min(...window.map((bar) => bar.low), currentLow ?? Infinity),
    high: Math.max(...window.map((bar) => bar.high), currentHigh ?? -Infinity) };
}

export function memberSessionQuote(member: Constituent, session: string | null, now: number) {
  const quote = member.quote;
  if (!session || !quote || quote.value === null || quote.timestamp === null || quote.session !== session) return null;
  return quote.marketState === 'CLOSED' || isFreshQuote(quote.timestamp, now, quote.freshnessMs) ? quote : null;
}

export function breadth(members: Constituent[], session: string | null, now: number) {
  const counts = { advancing: 0, declining: 0, flat: 0, unpriced: 0 };
  for (const member of members) {
    const change = memberSessionQuote(member, session, now)?.changePercent;
    if (change == null) counts.unpriced++;
    else if (change > 0) counts.advancing++;
    else if (change < 0) counts.declining++;
    else counts.flat++;
  }
  return counts;
}

export function futureBasis(future: FutureQuote, spot: UpstoxQuote | undefined, now: number) {
  if (!spot?.session || spot.session !== future.session || spot.value === null || future.ltp === null
      || spot.timestamp === null || future.timestamp === null || Math.abs(spot.timestamp - future.timestamp) > 90_000) return null;
  if (spot.marketState !== 'CLOSED' && (!isFreshQuote(spot.timestamp, now, 90_000)
      || !isFreshQuote(future.timestamp, now, 90_000))) return null;
  return future.ltp - spot.value;
}
