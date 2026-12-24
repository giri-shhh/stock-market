import type { UTCTimestamp } from 'lightweight-charts';
import type { NiftyTimeframe } from '@/features/market-pulse/indicators/niftyCandles';
import { pivotDateStart, type PivotSession } from '@/features/market-pulse/indicators/pivots';
import { indexIntervals } from '@/features/market-pulse/indexModel';
import { istDate, nseCashClose, nseCashOpen } from '@/features/market-pulse/marketFormat';
import type { McxWindow } from '@/features/market-pulse/mcxDataService';

export interface FutureSlot { time: UTCTimestamp; projected: true }

export function readoutStart(time: UTCTimestamp | undefined, lastStart: number | undefined) {
  if (time === undefined || lastStart === undefined) return lastStart;
  return Math.min(time * 1000, lastStart);
}

export function futureChartSlots(last: number | undefined, timeframe: NiftyTimeframe,
  cashSessions?: ReadonlyMap<string, PivotSession>, marketWindows?: readonly McxWindow[]): FutureSlot[] {
  if (last === undefined) return [];
  const duration = indexIntervals[timeframe] * 60_000;
  const count = 512;
  const daily = timeframe === '1D';
  if (marketWindows) {
    const projected: FutureSlot[] = [];
    for (const window of marketWindows) {
      const anchor = daily ? pivotDateStart(istDate.format(window.start)) : window.start;
      const start = anchor + Math.max(0, Math.floor((last - anchor) / duration) + 1) * duration;
      for (let time = start; time < window.end && projected.length < count; time += duration) {
        if (projected.at(-1)?.time === time / 1000) continue;
        projected.push({ time: (time / 1000) as UTCTimestamp, projected: true });
      }
    }
    return projected;
  }
  const dayDuration = 86_400_000;
  let start = last + duration;
  let day = istDate.format(last);
  const dailyOffset = daily ? last - pivotDateStart(day) : 0;
  let close = !cashSessions ? Infinity : daily ? pivotDateStart(day) + dayDuration
    : cashSessions.get(day)?.close ?? nseCashClose(day);
  return Array.from({ length: count }, () => {
    while (start >= close) {
      const nextDay = pivotDateStart(day) + dayDuration;
      day = istDate.format(nextDay);
      const session = cashSessions?.get(day);
      const weekday = new Date(`${day}T00:00:00Z`).getUTCDay();
      start = daily ? nextDay + dailyOffset : session?.open ?? nseCashOpen(day);
      if (!session && (weekday === 0 || weekday === 6)) close = start;
      else close = daily ? nextDay + dayDuration : session?.close ?? nseCashClose(day);
    }
    const time = (start / 1000) as UTCTimestamp;
    start += duration;
    return { time, projected: true };
  });
}
