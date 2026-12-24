import type { CandlestickData, UTCTimestamp } from 'lightweight-charts';
import type { IndexBar } from './indexDataService';
import { indexIntervals, type IndexInterval } from './indexModel';
import { getSpotJson, number, object, subscribeSpot, timestamp } from './spotMarketTransport';

export type ChartCandle = CandlestickData<UTCTimestamp | string> & { volume?: number };
export type FeedCandle = IndexBar & { revision?: number; completed?: boolean };

interface CandleHandlers {
  candles: (bars: FeedCandle[]) => void;
  onOpen: () => void;
  onError: () => void;
}

export const spotTimeframes = ['1m', '15m', '1h', '1D'] as const;

function spotCandle(data: unknown, pair: string, interval: string): FeedCandle[] {
  const bar = object(data);
  const time = timestamp(bar.openTime);
  const open = number(bar.open), high = number(bar.high), low = number(bar.low), close = number(bar.close);
  if (bar.pair !== pair || bar.interval !== interval || !time
    || open === null || high === null || low === null || close === null) return [];
  const volume = number(bar.volume);
  return [{ start: Date.parse(time), open, high, low, close, volume: volume !== null && volume >= 0 ? volume : null,
    completed: bar.completed === true }];
}

export function spotCandleFeed(pair: string, timeframe: IndexInterval, limit = 350) {
  const path = `/api/v1/market/spot/${encodeURIComponent(pair)}`;
  const interval = timeframe.toLowerCase();
  return {
    async load(signal: AbortSignal, windowEnd?: number) {
      const bounds = windowEnd === undefined ? '' : `&startTime=${windowEnd - limit * indexIntervals[timeframe] * 60_000}&endTime=${windowEnd}`;
      const data = await getSpotJson(`${path}/history?interval=${interval}&limit=${limit}${bounds}`, signal);
      if (!Array.isArray(data)) throw new Error('Invalid spot market candles');
      return data.flatMap((bar) => spotCandle(bar, pair, interval));
    },
    subscribe: ({ candles, onError, onOpen }: CandleHandlers) => subscribeSpot(`${path}/stream`, {
      candle: (data) => candles(spotCandle(data, pair, interval)),
    }, onError, onOpen),
  };
}

export function mergeChartCandles(bars: Map<number, FeedCandle>, incoming: FeedCandle[], streamedDuringRequest?: Set<number>) {
  let changed = false;
  for (const bar of incoming) {
    if (bar.high < Math.max(bar.open, bar.close) || bar.low > Math.min(bar.open, bar.close)) continue;
    const previous = bars.get(bar.start);
    if (previous) {
      if (bar.revision !== undefined && bar.revision <= (previous.revision ?? -1)) continue;
      if (previous.completed && !bar.completed) continue;
      // CoinDCX has no revision. Keep a concurrent stream update unless history finalizes the candle.
      if (bar.revision === undefined && streamedDuringRequest?.has(bar.start) && (!bar.completed || previous.completed)) continue;
    }
    bars.set(bar.start, bar);
    changed = true;
  }
  return changed;
}
