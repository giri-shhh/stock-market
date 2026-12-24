import { getSpotJson, number, object, timestamp } from './spotMarketTransport';
import { quoteTimestamp } from './quoteFreshness';

export const brentIntervals = ['1m', '5m', '15m', '30m', '1h', '1d', '1w', '1mo'] as const;
export const brentRanges = ['1D', '5D', '1M', '3M', '6M', '1Y'] as const;
export type BrentInterval = typeof brentIntervals[number];
export type BrentRange = typeof brentRanges[number];

export interface BrentQuote {
  displayName: string;
  price: number | null;
  previousClose: number | null;
  open: number | null;
  high: number | null;
  low: number | null;
  change: number | null;
  changePercent: number | null;
  marketStatus: 'OPEN' | 'CLOSED' | 'UNKNOWN';
  dataStatus: 'UPDATING' | 'DELAYED' | 'STALE' | 'UNAVAILABLE';
  providerRefreshIntervalSeconds: number;
  transport?: 'WEBSOCKET' | 'REST_POLLING';
  source: 'LAST_TRADE' | 'UNTIMESTAMPED_QUOTE' | 'CANDLE_CLOSE' | null;
  sourceTimestamp: string | null;
  evaluatedAt: string;
}

export interface BrentCandle {
  timestamp: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number | null;
  complete: boolean;
}

export interface BrentHistory {
  candles: BrentCandle[];
  pending: boolean;
  partial: boolean;
}

export interface BrentDataService {
  loadQuote(signal: AbortSignal): Promise<BrentQuote>;
  loadHistory(interval: BrentInterval, range: BrentRange, signal: AbortSignal): Promise<BrentHistory>;
}

const path = '/api/v1/market/commodities/brent';

export function newerBrentQuote(previous?: BrentQuote, next?: BrentQuote) {
  if (!next) return previous;
  if (!previous) return next;
  if (previous.price === null && next.price !== null) return next;
  if (previous.price !== null && next.price === null) return previous;
  const previousTime = quoteTimestamp(previous.sourceTimestamp) ?? 0;
  const nextTime = quoteTimestamp(next.sourceTimestamp) ?? 0;
  if (previousTime !== nextTime) return nextTime > previousTime ? next : previous;
  return next.evaluatedAt >= previous.evaluatedAt ? next : previous;
}

export function parseBrentQuote(value: unknown): BrentQuote {
  const row = object(value);
  const { displayName, marketStatus, dataStatus, source } = row;
  const cadence = number(row.providerRefreshIntervalSeconds);
  const evaluatedAt = timestamp(row.evaluatedAt);
  if (row.symbol !== 'BRENT' || row.provider !== 'UPSTOX' || typeof displayName !== 'string'
      || cadence === null || cadence <= 0 || !evaluatedAt
      || (marketStatus !== 'OPEN' && marketStatus !== 'CLOSED' && marketStatus !== 'UNKNOWN')
      || (dataStatus !== 'UPDATING' && dataStatus !== 'DELAYED' && dataStatus !== 'STALE' && dataStatus !== 'UNAVAILABLE')) {
    throw new Error('Invalid Brent quote');
  }
  return {
    displayName, price: number(row.price), previousClose: number(row.previousClose), open: number(row.open),
    high: number(row.high), low: number(row.low), change: number(row.change), changePercent: number(row.changePercent),
    marketStatus, dataStatus, providerRefreshIntervalSeconds: cadence, evaluatedAt,
    transport: row.transport === 'WEBSOCKET' || row.transport === 'REST_POLLING' ? row.transport : undefined,
    source: source === 'CANDLE_CLOSE' || source === 'LAST_TRADE' || source === 'UNTIMESTAMPED_QUOTE' ? source : null,
    sourceTimestamp: timestamp(row.sourceTimestamp),
  };
}

function parseHistory(value: unknown, interval: BrentInterval, range: BrentRange): BrentHistory {
  const { candles, pending, partial, interval: actualInterval, range: actualRange } = object(value);
  if (actualInterval !== interval || actualRange !== range || !Array.isArray(candles)
      || typeof pending !== 'boolean' || typeof partial !== 'boolean') throw new Error('Invalid Brent candles');
  return { pending, partial, candles: candles.flatMap((value: unknown) => {
    const row = object(value);
    const time = timestamp(row.timestamp);
    const open = number(row.open);
    const high = number(row.high);
    const low = number(row.low);
    const close = number(row.close);
    if (!time || open === null || high === null || low === null || close === null
        || typeof row.complete !== 'boolean' || low > Math.min(open, close) || high < Math.max(open, close)) return [];
    return [{ timestamp: time, open, high, low, close, volume: number(row.volume), complete: row.complete }];
  }) };
}

export const brentDataService: BrentDataService = {
  loadQuote: async (signal) => parseBrentQuote(await getSpotJson(path, signal)),
  loadHistory: async (interval, range, signal) => parseHistory(await getSpotJson(
    `${path}/candles?${new URLSearchParams({ interval, range })}`, signal), interval, range),
};
