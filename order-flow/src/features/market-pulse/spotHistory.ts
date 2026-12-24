import type { ChartPoint, MarketRange } from './marketTypes';
import { getSpotJson, number, object, timestamp } from './spotMarketTransport';

export const spotDay = 86_400_000;
export const spotQuarterHour = 900_000;
const hour = 3_600_000;
const historyRanges = {
  '1D': { interval: '15m', step: spotQuarterHour, duration: spotDay + 2 * spotQuarterHour },
  '1W': { interval: '1h', step: hour, duration: 7 * spotDay },
  '1M': { interval: '1h', step: hour, duration: 30 * spotDay },
  '3M': { interval: '1d', step: spotDay, duration: 90 * spotDay },
  '1Y': { interval: '1d', step: spotDay, duration: 365 * spotDay },
  ALL: { interval: '1d', step: spotDay, duration: 365 * spotDay },
} as const;

export function spotHistoryBucket(range: MarketRange, time: number) {
  return Math.floor(time / historyRanges[range].step);
}

export async function loadCandleHistory(endpoint: string, market: { field: 'pair' | 'symbol'; value: string },
  range: MarketRange, signal: AbortSignal, now: number, resolution?: { interval: string; step: number }): Promise<ChartPoint[]> {
  const { duration } = historyRanges[range];
  const { interval, step } = resolution ?? historyRanges[range];
  let from = now - duration;
  if (range === 'ALL') {
    try {
      const coverage = object(await getSpotJson(`${endpoint}/history/coverage`, signal));
      const earliest = timestamp(object(object(coverage.intervals)['1d']).earliest);
      if (earliest && Date.parse(earliest) < now) from = Date.parse(earliest);
    } catch {
      signal.throwIfAborted();
    }
  }

  const candles = new Map<string, number>();
  for (let start = from; start < now;) {
    const end = Math.min(now, start + 365 * spotDay);
    const params = new URLSearchParams({
      interval, startTime: String(start), endTime: String(end), limit: String(Math.ceil((end - start) / step) + 1),
    });
    const data = await getSpotJson(`${endpoint}/history?${params}`, signal);
    if (!Array.isArray(data)) throw new Error('Invalid spot market history.');
    for (const entry of data) {
      const candle = object(entry);
      const time = timestamp(candle.openTime);
      const close = number(candle.close);
      if (candle[market.field] === market.value && candle.interval === interval && time && close !== null && close > 0) {
        const openTime = Date.parse(time);
        if (openTime >= from && openTime <= now) candles.set(time, close);
      }
    }
    start = end;
  }
  return [...candles].sort(([a], [b]) => a.localeCompare(b))
    .map(([time, value]) => ({ timestamp: time, value }));
}
