import { barVolume, getSpotJson, number, object, timestamp } from './spotMarketTransport';
import type { QuoteStatus } from './quoteFreshness';
import type { NiftyCandle, NiftyTimeframe } from './indicators/niftyCandles';
import { formatQuotePrice } from './marketFormat';

const path = '/api/v1/market/forex';
const intervals = { '1m': 'M1', '5m': 'M5', '15m': 'M15', '30m': 'M30', '1h': 'H1', '1D': 'D1' } as const;
export const forexIntervals = Object.keys(intervals) as (keyof typeof intervals)[];
export const usdInr = { id: 'usd-inr', label: 'USD/INR', base: 'USD', currency: 'INR', precision: 4 };
export const forexHighlights = [usdInr,
  { id: 'eur-usd', label: 'EUR/USD', base: 'EUR', currency: 'USD', precision: 4 },
  { id: 'gbp-usd', label: 'GBP/USD', base: 'GBP', currency: 'USD', precision: 4 },
  { id: 'usd-jpy', label: 'USD/JPY', base: 'USD', currency: 'JPY', precision: 2 },
];

export type ForexPair = typeof usdInr;
export interface ForexQuote {
  value: number;
  timestamp: string | number;
  changePercent: number | null;
  bid: number | null;
  ask: number | null;
  low: number | null;
  high: number | null;
}

export interface ForexRow extends ForexPair {
  instrumentId: string;
  source: 'Twelve Data' | 'Upstox';
  status: QuoteStatus;
  quote?: ForexQuote;
}

export function formatForexPrice(value: number, precision: number, currency: string) {
  if (currency === 'INR' || currency === 'USD') return formatQuotePrice(value, precision, currency);
  return new Intl.NumberFormat('en-US', {
    style: 'currency', currency, minimumFractionDigits: precision, maximumFractionDigits: precision,
  }).format(value);
}

function price(value: unknown) {
  const parsed = number(value);
  return parsed !== null && parsed > 0 ? parsed : null;
}

function parseQuote(value: unknown): ForexQuote | undefined {
  const raw = object(value);
  const rate = price(raw.value), time = timestamp(raw.timestamp);
  if (rate === null || !time) return;
  return { value: rate, timestamp: time, changePercent: number(raw.changePercent), bid: price(raw.bid),
    ask: price(raw.ask), low: price(raw.low), high: price(raw.high) };
}

const providerStatus = (status: unknown): QuoteStatus => {
  switch (status) {
    case 'Latest': case 'As reported': return 'Snapshot';
    case 'Closed': return 'Market closed';
    case 'Delayed': case 'Stale': return status;
    default: return 'Unavailable';
  }
};

export async function loadForexQuotes(_key: string, signal: AbortSignal): Promise<ForexRow[]> {
  const raw = await getSpotJson(path, signal);
  if (!Array.isArray(raw)) throw new Error('Invalid spot FX catalog');
  return raw.flatMap((value): ForexRow[] => {
    const row = object(value);
    if (typeof row.base !== 'string' || typeof row.currency !== 'string'
      || !/^[A-Z]{3}$/.test(row.base) || !/^[A-Z]{3}$/.test(row.currency) || row.base === row.currency) return [];
    const label = `${row.base}/${row.currency}`;
    const id = label.toLowerCase().replace('/', '-');
    if (row.id !== id || row.instrumentId !== label || typeof row.precision !== 'number'
      || !Number.isInteger(row.precision) || row.precision < 0 || row.precision > 8) return [];
    return [{ id, label, base: row.base, currency: row.currency, precision: row.precision,
      instrumentId: label, source: 'Twelve Data', status: providerStatus(row.status), quote: parseQuote(row.quote) }];
  });
}

export function forexHistoryKey(pair: Pick<ForexRow, 'id' | 'instrumentId' | 'source'>, interval: NiftyTimeframe) {
  return pair.source === 'Twelve Data' ? `${pair.id}:${pair.instrumentId}:${interval}` : null;
}

export async function loadForexHistory(key: string, signal: AbortSignal): Promise<NiftyCandle[]> {
  const [id, instrumentId, interval] = key.split(':');
  const providerInterval = intervals[interval as keyof typeof intervals];
  const raw = object(await getSpotJson(`${path}/${encodeURIComponent(id)}/candles?interval=${providerInterval}`, signal));
  if (raw.id !== id || raw.instrumentId !== instrumentId || raw.interval !== providerInterval || !Array.isArray(raw.candles)) {
    throw new Error('Invalid spot FX history');
  }
  const now = Date.now();
  const candles = new Map<number, NiftyCandle>();
  for (const value of raw.candles) {
    const bar = object(value);
    const start = Date.parse(timestamp(bar.start) ?? ''), end = Date.parse(timestamp(bar.end) ?? '');
    const open = price(bar.open), high = price(bar.high), low = price(bar.low), close = price(bar.close);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start || start > now
      || open === null || high === null || low === null || close === null
      || high < Math.max(open, close) || low > Math.min(open, close)
      || typeof bar.session !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(bar.session)) continue;
    candles.set(start, { start, open, high, low, close, session: bar.session, volume: barVolume(bar.volume),
      completed: end <= now, provisional: end > now });
  }
  return [...candles.values()].sort((left, right) => left.start - right.start);
}

export const forexDailyRefresh = (candles: NiftyCandle[] | undefined) => candles?.length ? 30 * 60_000 : 60_000;
