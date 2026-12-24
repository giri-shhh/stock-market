import { barVolume, getSpotJson, number, object, subscribeSpot, timestamp } from './spotMarketTransport';
import { istDate } from './marketFormat';
import { quoteTimestamp } from './quoteFreshness';
import { parseBrentQuote, type BrentQuote } from './brentDataService';
import type { ChartPoint, MarketRange } from './marketTypes';

export type UpstoxConnection = 'DISABLED' | 'LOADING' | 'CONNECTED' | 'RECONNECTING' | 'UNAVAILABLE';
export type UpstoxMarketState = 'PRE_OPEN' | 'OPEN' | 'CLOSED' | 'UNKNOWN';
export interface UpstoxQuote {
  id: string;
  instrumentKey?: string;
  value: number | null;
  sessionChange: number | null;
  sessionChangePercent: number | null;
  timestamp: number | null;
  session?: string | null;
  marketState: UpstoxMarketState;
  unit?: string;
  previousClose?: number | null;
  freshnessMs?: number;
  delivery?: 'SNAPSHOT' | 'STREAM';
  contractSymbol?: string;
  expiry?: string;
  freshness?: 'LOADING' | 'LIVE' | 'MARKET_CLOSED' | 'STALE' | 'UNAVAILABLE' | 'SNAPSHOT' | 'DELAYED';
  sparkline?: ChartPoint[];
}
export interface UpstoxSnapshot {
  revision: number;
  connection: UpstoxConnection;
  freshnessMs: number;
  quotes: UpstoxQuote[];
}
export interface UpstoxCandle {
  start: number;
  open: number;
  high: number;
  low: number;
  close: number;
  provisional: boolean;
  volume?: number | null;
  revision: number;
}
export interface UpstoxHistory {
  session: string | null;
  candles: UpstoxCandle[];
  firstCandleStart?: number | null;
  lastCandleStart?: number | null;
  previousClose?: number | null;
  warmupCandles?: UpstoxCandle[];
}
export interface UpstoxHandlers {
  quotes: (data: UpstoxSnapshot) => void;
  quoteUpdate: (data: UpstoxSnapshot) => void;
  candles: (data: UpstoxHistory) => void;
  usdInrCandles?: (data: UpstoxHistory) => void;
  wtiCandles?: (data: UpstoxHistory) => void;
  brentQuote?: (data: BrentQuote) => void;
  onOpen: () => void;
  onError: () => void;
}
export interface UpstoxDataService {
  loadQuotes: (signal: AbortSignal) => Promise<UpstoxSnapshot>;
  loadHistory: (signal: AbortSignal, warmup?: boolean) => Promise<UpstoxHistory>;
  loadUsdInrHistory?: (signal: AbortSignal) => Promise<UpstoxHistory>;
  loadWtiHistory?: (signal: AbortSignal) => Promise<UpstoxHistory>;
  loadStockHistory?: (id: string, range: MarketRange, signal: AbortSignal) => Promise<ChartPoint[]>;
  subscribe: (handlers: UpstoxHandlers) => () => void;
}

export function parseQuotes(data: unknown): UpstoxSnapshot {
  const { revision, connection, freshnessMs, quotes } = object(data);
  if (typeof revision !== 'number' || !Number.isSafeInteger(revision)
    || typeof freshnessMs !== 'number' || freshnessMs <= 0 || !Array.isArray(quotes)
    || (connection !== 'DISABLED' && connection !== 'UNAVAILABLE' && connection !== 'RECONNECTING'
      && connection !== 'LOADING' && connection !== 'CONNECTED')) {
    throw new Error('Invalid Upstox quote snapshot');
  }
  return {
    revision, connection, freshnessMs,
    quotes: quotes.flatMap((value: unknown) => {
      const row = object(value);
      if (typeof row.id !== 'string' || row.provider !== 'Upstox' || typeof row.unit !== 'string' || !row.unit) return [];
      const marketState = row.marketState === 'OPEN' || row.marketState === 'CLOSED' || row.marketState === 'PRE_OPEN' ? row.marketState : 'UNKNOWN';
      const delivery = row.delivery === 'SNAPSHOT' || row.delivery === 'STREAM' ? row.delivery : undefined;
      const quoteFreshness = number(row.freshnessMs);
      const freshness = row.freshness === 'LOADING' || row.freshness === 'LIVE' || row.freshness === 'MARKET_CLOSED'
        || row.freshness === 'STALE' || row.freshness === 'UNAVAILABLE' || row.freshness === 'SNAPSHOT' || row.freshness === 'DELAYED'
        ? row.freshness : undefined;
      const expiry = typeof row.expiry === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(row.expiry)
        && Number.isFinite(Date.parse(row.expiry)) ? row.expiry : undefined;
      const sparkline = Array.isArray(row.sparkline) ? row.sparkline.flatMap((point: unknown) => {
        const { start, close } = object(point);
        const time = number(start);
        const price = number(close);
        return time !== null && Number.isSafeInteger(time) && time > 0 && time < 8.64e15
          && istDate.format(time) === row.session && price !== null && price > 0
          ? [{ timestamp: new Date(time).toISOString(), value: price }] : [];
      }) : undefined;
      return [{
        id: row.id, value: number(row.value), timestamp: quoteTimestamp(number(row.timestamp)), unit: row.unit, delivery,
        instrumentKey: typeof row.instrumentKey === 'string' ? row.instrumentKey : undefined,
        contractSymbol: typeof row.contractSymbol === 'string' ? row.contractSymbol : undefined,
        expiry, freshness, sparkline,
        previousClose: number(row.previousClose),
        session: typeof row.session === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(row.session)
          && Number.isFinite(Date.parse(row.session)) ? row.session : undefined,
        freshnessMs: quoteFreshness && quoteFreshness > 0 ? quoteFreshness : undefined,
        sessionChange: number(row.sessionChange), sessionChangePercent: number(row.sessionChangePercent), marketState,
      }];
    }),
  };
}

export function parseHistory(data: unknown, expectedId: string): UpstoxHistory {
  const { instrumentId, interval, session, candles, firstCandleStart, lastCandleStart, previousClose, warmupCandles } = object(data);
  if (instrumentId !== expectedId || interval !== '1m' || !Array.isArray(candles)
    || (session !== null && (typeof session !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(session)))) {
    throw new Error('Invalid Upstox candle data');
  }
  const parseCandles = (values: unknown[], warmup = false) => values.flatMap((value): UpstoxCandle[] => {
    const row = object(value);
    const open = number(row.open);
    const high = number(row.high);
    const low = number(row.low);
    const close = number(row.close);
    if (open === null || high === null || low === null || close === null
      || typeof row.start !== 'number' || !Number.isSafeInteger(row.start) || row.start <= 0
      || row.start >= 8.64e15 || typeof row.revision !== 'number' || !Number.isSafeInteger(row.revision)
      || typeof row.provisional !== 'boolean') return [];
    const date = istDate.format(row.start);
    if (warmup ? !session || date >= session || row.provisional : date !== session) return [];
    const volume = expectedId === 'nifty-50' ? null : barVolume(row.volume);
    return [{ start: row.start, open, high, low, close, volume, provisional: row.provisional, revision: row.revision }];
  });
  return { session, firstCandleStart: number(firstCandleStart), lastCandleStart: number(lastCandleStart),
    previousClose: number(previousClose), candles: parseCandles(candles),
    ...(Array.isArray(warmupCandles) && { warmupCandles: parseCandles(warmupCandles, true) }) };
}

export function handleEvent<T>(parse: (data: unknown) => T, handle: (data: T) => void) {
  return (data: unknown) => {
    let decoded: T;
    try { decoded = parse(data); } catch { return; }
    handle(decoded);
  };
}

const path = '/api/v1/market/upstox';
const parseNifty = (data: unknown) => parseHistory(data, 'nifty-50');
const parseUsdInr = (data: unknown) => parseHistory(data, 'usd-inr');
const parseWti = (data: unknown) => parseHistory(data, 'wti');

export const upstoxDataService = {
  loadQuotes: async (signal) => parseQuotes(await getSpotJson(path, signal)),
  loadHistory: async (signal, warmup?) => parseNifty(await getSpotJson(`${path}/nifty-50/candles${warmup ? '?warmup=true' : ''}`, signal)),
  loadUsdInrHistory: async (signal) => parseUsdInr(await getSpotJson(`${path}/usd-inr/candles`, signal)),
  loadWtiHistory: async (signal) => parseWti(await getSpotJson(`${path}/wti/candles`, signal)),
  async loadStockHistory(id, range, signal) {
    const points = await getSpotJson(`${path}/stocks/${encodeURIComponent(id)}/history?range=${range}`,
      AbortSignal.any([signal, AbortSignal.timeout(20_000)]));
    if (!Array.isArray(points)) throw new Error('Invalid Upstox stock history');
    return points.flatMap((entry: unknown) => {
      const point = object(entry);
      const time = timestamp(point.timestamp);
      const value = number(point.value);
      return time && value !== null && value > 0 ? [{ timestamp: time, value }] : [];
    });
  },
  subscribe: ({ quotes, quoteUpdate, candles, usdInrCandles, wtiCandles, brentQuote, onError, onOpen }) => subscribeSpot(`${path}/stream`, {
    quotes: handleEvent(parseQuotes, quotes),
    'quote-update': handleEvent(parseQuotes, quoteUpdate),
    ...(brentQuote && {
      MARKET_QUOTE_UPDATED: handleEvent(parseBrentQuote, brentQuote),
      'market-quote-status': handleEvent(parseBrentQuote, brentQuote),
    }),
    candles: (data) => {
      const { instrumentId } = object(data);
      if (instrumentId === 'usd-inr') {
        if (usdInrCandles) handleEvent(parseUsdInr, usdInrCandles)(data);
      } else if (instrumentId === 'wti') {
        if (wtiCandles) handleEvent(parseWti, wtiCandles)(data);
      } else {
        handleEvent(parseNifty, candles)(data);
      }
    },
  }, onError, onOpen),
} satisfies UpstoxDataService;
