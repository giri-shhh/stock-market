import { aggregateSession, indexIntervals } from '../indexModel';
import type { IndexBar } from '../indexDataService';
import { istDate, nseCashClose, nseCashOpen } from '../marketFormat';
import type { UpstoxCandle } from '../upstoxDataService';
import type { IndicatorCandle } from './replay';
import type { PivotSession } from './pivots';

export const niftyTimeframes = ['1m', '5m', '15m', '30m', '1h', '1D'] as const;
export const usTimeframes = ['1m', '3m', '5m', '10m', '15m', '30m', '1h', '2h', '4h', '1D', '1W', '1M'] as const;
export type NiftyTimeframe = typeof usTimeframes[number];
export type NiftyCandle = IndexBar & IndicatorCandle & { marketSessionOpen?: number };

const minute = 60_000;
export function niftySessionCandles(bars: readonly UpstoxCandle[], session: string, timeframe: NiftyTimeframe,
  traded = false, bounds?: PivotSession): NiftyCandle[] {
  const latest = bars.at(-1);
  const width = indexIntervals[timeframe] * minute;
  const defaultClose = nseCashClose(session);
  const candles = timeframe === '1m' ? bars : aggregateSession(bars.slice(), timeframe, bounds?.open ?? nseCashOpen(session));
  let rawIndex = 0;
  return candles.map((bar, index) => {
    // A new bucket finalizes the previous one. An explicit final minute can also close the current bucket.
    const end = Math.min(bar.start + width, bounds?.close ?? (bar.start < defaultClose ? defaultClose : Infinity));
    const completed = index < candles.length - 1 || Boolean(latest && !latest.provisional && latest.start === end - minute);
    let volume = traded ? bar.volume : null;
    if (traded && timeframe !== '1m') {
      const availableEnd = Math.min(end, (latest?.start ?? 0) + minute);
      let expected = bar.start;
      while (rawIndex < bars.length && bars[rawIndex].start < availableEnd) {
        if (bars[rawIndex].start !== expected) volume = null;
        expected = bars[rawIndex++].start + minute;
      }
      if (expected !== availableEnd) volume = null;
    }
    return { ...bar, completed, session, volume, provisional: !completed };
  });
}

export function completeVolumeSession(bars: readonly UpstoxCandle[], session: string, through?: number, bounds?: PivotSession) {
  const first = bounds?.open ?? nseCashOpen(session);
  return bars.length > 0 && (through === undefined || bars[bars.length - 1].start >= through)
    && bars.every(({ start, volume }, index) => start === first + minute * index && volume != null);
}

export function niftyWarmupCandles(bars: readonly UpstoxCandle[], timeframe: NiftyTimeframe, traded = false,
  calendar: ReadonlyMap<string, PivotSession> = new Map()): NiftyCandle[] {
  const sessions = new Map<string, UpstoxCandle[]>();
  for (const bar of bars) {
    const date = istDate.format(bar.start);
    const session = sessions.get(date);
    if (session) session.push(bar);
    else sessions.set(date, [bar]);
  }
  return [...sessions].flatMap(([date, candles]) => {
    const bounds = calendar.get(date);
    const regular = traded || bounds ? candles.filter(({ start }) =>
      start >= (bounds?.open ?? nseCashOpen(date)) && start < (bounds?.close ?? nseCashClose(date))) : candles;
    return niftySessionCandles(regular, date, timeframe, traded, bounds).map((bar) => ({ ...bar, completed: true }));
  });
}
