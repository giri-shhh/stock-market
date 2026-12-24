import { config } from '../config';
import type { Contract, MarketInstrument, MarketConnectionStatus, Point } from './types';

export const symbols = {
  NIFTY50: ['nifty', 'NIFTY 50', 'NSE', undefined],
  SENSEX: ['sensex', 'SENSEX', 'BSE', undefined],
  GOLD: ['gold', 'GOLD', 'MCX', '10 g'],
  SILVER: ['silver', 'SILVER', 'MCX', '1 kg'],
} as const;
export type SymbolId = keyof typeof symbols;
export const order = Object.keys(symbols) as SymbolId[];

export function placeholder(symbol: SymbolId): MarketInstrument {
  const [id, displayName, exchange, unit] = symbols[symbol];
  return {
    id, symbol, displayName, exchange, unit, currency: 'INR', decimalPlaces: unit ? 0 : 2,
    currentPrice: null, previousClose: null, change: null, changePercent: null,
    historicalPrices: [], marketStatus: 'UNKNOWN', lastUpdated: 0, dataStatus: 'UNAVAILABLE',
  };
}

const positive = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n > 0;

export function istDate(timestamp: number) {
  return new Date(timestamp + 19800000).toISOString().slice(0, 10);
}

function validContract(c: Contract, symbol: SymbolId) {
  return c && /^\d{4}-\d{2}-\d{2}$/.test(c.expiry) && Number.isFinite(Date.parse(c.expiry))
    && /^MCX_FO\|\d+$/.test(c.instrumentKey) && typeof c.tradingSymbol === 'string'
    && c.tradingSymbol.startsWith(symbol + ' FUT ')
    && c.quoteUnit === (symbol === 'GOLD' ? 'INR/10 g' : 'INR/kg')
    && c.lotSize === (symbol === 'GOLD' ? 1 : 30);
}

export function parseQuote(raw: unknown): MarketInstrument | null {
  if (!raw || typeof raw !== 'object') return null;
  const q = raw as MarketInstrument;
  const symbol = q.symbol as SymbolId;
  if (!order.includes(symbol) || q.source !== 'UPSTOX') return null;
  const base = placeholder(symbol);
  const price = q.currentPrice ?? null;
  const date = q.sessionDate ?? undefined;
  const lastUpdated = typeof q.lastUpdated === 'string' ? Date.parse(q.lastUpdated) : q.lastUpdated;
  if (base.exchange !== q.exchange || typeof q.displayName !== 'string' || !q.displayName.trim()
    || q.displayName.length > 10 || ![0, 1, 2].includes(q.decimalPlaces)
    || !['OPEN', 'CLOSED', 'HOLIDAY', 'HALTED', 'PRE_OPEN', 'UNKNOWN'].includes(q.marketStatus)
    || !['FRESH', 'STALE', 'DELAYED', 'UNAVAILABLE', 'CACHED'].includes(q.dataStatus ?? '')
    || (price !== null && (!positive(price) || !Number.isSafeInteger(lastUpdated)
      || lastUpdated <= 0 || lastUpdated > 8640000000000000 - 19800000 || istDate(lastUpdated) !== date))
    || (base.unit && (price !== null || q.contract) && (!q.contract || !validContract(q.contract, symbol)
      || (date && date > q.contract.expiry)))) return null;
  const previousClose = positive(q.previousClose) ? q.previousClose : null;
  const calculated = price !== null && previousClose !== null;
  const received = typeof q.receivedAt === 'string' ? Date.parse(q.receivedAt) : q.receivedAt;
  return {
    ...base, currentPrice: price, previousClose, lastUpdated: price === null ? 0 : lastUpdated,
    change: calculated && Number.isFinite(q.change) ? q.change : null,
    changePercent: calculated && Number.isFinite(q.changePercent) ? q.changePercent : null,
    source: 'UPSTOX', displayName: q.displayName, decimalPlaces: q.decimalPlaces,
    marketStatus: q.marketStatus, dataStatus: price === null ? 'UNAVAILABLE' : q.dataStatus,
    sessionDate: date, contract: base.unit ? q.contract ?? undefined : undefined,
    staleAfterMs: positive(q.staleAfterMs) ? q.staleAfterMs : 90000,
    receivedAt: Number.isFinite(received) ? received : undefined,
  };
}

export function sameSession(q: MarketInstrument, other: Pick<MarketInstrument, 'sessionDate' | 'contract'>) {
  return q.sessionDate === other.sessionDate && q.contract?.instrumentKey === other.contract?.instrumentKey
    && q.contract?.expiry === other.contract?.expiry;
}

export function downsample(points: Point[], limit = config.points) {
  if (points.length <= limit) return points;
  const buckets = Math.floor((limit - 2) / 2);
  const result = [points[0]!];
  for (let i = 0; i < buckets; i++) {
    const from = 1 + Math.floor(i * (points.length - 2) / buckets);
    const to = 1 + Math.floor((i + 1) * (points.length - 2) / buckets);
    let min = from, max = from;
    for (let j = from + 1; j < to; j++) {
      if (points[j]!.price < points[min]!.price) min = j;
      if (points[j]!.price >= points[max]!.price) max = j;
    }
    result.push(points[Math.min(min, max)]!);
    if (min !== max) result.push(points[Math.max(min, max)]!);
  }
  result.push(points.at(-1)!);
  return result;
}

// At most one close per IST minute. Downsample only for rendering and persistence.
export function mergePoints(q: MarketInstrument, history: Point[], ticks: Point[]) {
  if (q.currentPrice === null || !q.sessionDate) return [];
  const minutes = new Map<number, Point>();
  const end = q.lastUpdated;
  for (const point of [...history, ...ticks, { timestamp: end, price: q.currentPrice }]) {
    if (!point || !positive(point.price) || !Number.isSafeInteger(point.timestamp)
      || point.timestamp <= 0 || point.timestamp > end || istDate(point.timestamp) !== q.sessionDate) continue;
    const key = Math.floor(point.timestamp / 60000);
    if ((minutes.get(key)?.timestamp ?? 0) <= point.timestamp) minutes.set(key, point);
  }
  return [...minutes.values()].sort((a, b) => a.timestamp - b.timestamp);
}

export function summarize(rows: MarketInstrument[], provider: string): MarketConnectionStatus {
  const present = rows.filter(r => r.currentPrice !== null && r.dataStatus !== 'UNAVAILABLE');
  if (!present.length) return 'UNAVAILABLE';
  if (present.length !== order.length) return 'PARTIAL';
  if (provider !== 'CONNECTED' || present.every(q => q.dataStatus === 'STALE')) return 'STALE';
  if (present.some(q => q.dataStatus === 'STALE')) return 'PARTIAL';
  const trading = present.filter(q => !['CLOSED', 'HOLIDAY'].includes(q.marketStatus));
  if (!trading.length) return 'MARKET_CLOSED';
  if (trading.some(q => q.marketStatus !== 'OPEN' || !['FRESH', 'DELAYED'].includes(q.dataStatus ?? ''))) return 'PARTIAL';
  return trading.some(q => q.dataStatus === 'DELAYED') ? 'DELAYED' : 'CONNECTED';
}
