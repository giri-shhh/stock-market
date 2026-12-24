import { useMarketResource, type ConstituentCloses } from './indexDataService';
import { istDate } from './marketFormat';
import type { ChartPoint } from './marketTypes';
import type { MovementPeriod, MovementStock } from './niftyMovementModel';
import type { MovementRange } from './niftyMovementRange';
import { getSpotJson } from './spotMarketTransport';
import { parseStats, regularEquityCandles } from './stockDataService';
import { parseHistory, parseQuotes } from './upstoxDataService';

const cache = new Map<string, { data: unknown; expires: number }>();
async function loadDetail(path: string, signal: AbortSignal) {
  const cached = cache.get(path);
  if (cached && cached.expires > Date.now()) return cached.data;
  const data = await getSpotJson(`/api/v1/market/upstox${path}`, signal);
  signal.throwIfAborted();
  if (cache.size >= 150) cache.delete(cache.keys().next().value!);
  cache.set(path, { data, expires: Date.now() + 25_000 });
  return data;
}

async function loadStats(path: string, signal: AbortSignal) {
  return parseStats(await loadDetail(path, signal));
}

async function loadQuote(path: string, signal: AbortSignal) {
  return parseQuotes(await loadDetail(path, signal)).quotes;
}

async function loadMinute(path: string, signal: AbortSignal) {
  const quoteId = path.split('/')[2].slice(4);
  return parseHistory(await loadDetail(path, signal), quoteId);
}

export function useMovementStockDetail(stock: MovementStock, period: MovementPeriod, range: MovementRange | undefined,
  history: readonly ConstituentCloses[]) {
  const path = stock.stockId ? `/stocks/${stock.stockId}` : null;
  const quoteId = stock.stockId?.slice(4);
  const cached = stock.quote;
  const { value: quotes } = useMarketResource(path && (cached?.value == null || cached.previousClose == null)
    ? `${path}/quote` : null, loadQuote);
  const fetched = quotes?.find(({ id, instrumentKey }) => id === quoteId
    && (!stock.id.includes('|') || instrumentKey === stock.id));
  const quote = fetched?.value != null && (fetched.timestamp ?? 0) >= (cached?.timestamp ?? 0) ? fetched : cached;
  const { value: sessionStats } = useMarketResource(path && `${path}/stats`, loadStats);
  const matched = sessionStats?.session && sessionStats.session === quote?.session ? sessionStats : undefined;
  const stats = sessionStats && { ...matched, yearLow: sessionStats.yearLow, yearHigh: sessionStats.yearHigh };
  const performance = range ?? stock.performance;
  const intraday = !range && period === '1D';
  const session = performance?.end;
  const cachedPoints = cached?.session === session ? cached?.sparkline ?? [] : [];
  const { value: minute } = useMarketResource(path && intraday && session && cachedPoints.length < 2
    ? `${path}/minute` : null, loadMinute);
  let points: ChartPoint[] = [];
  if (intraday) {
    points = cachedPoints.length >= 2 ? cachedPoints : minute?.session && minute.session === session
      ? regularEquityCandles(minute.candles, session).map(({ start, close }) => ({
        timestamp: new Date(start).toISOString(), value: close,
      })).filter(({ value }) => value > 0) : [];
  } else if (performance) {
    points = history.flatMap(({ date, closes }) => {
      const value = closes[stock.id];
      return date >= performance.start && date <= performance.end && Number.isFinite(value) && value > 0
        ? [{ timestamp: `${date}T15:30:00+05:30`, value }] : [];
    });
    if (!range && cached?.value != null && session && cached.timestamp && istDate.format(cached.timestamp) === session) {
      points = points.filter(({ timestamp }) => istDate.format(new Date(timestamp)) !== session);
      points.push({ timestamp: new Date(cached.timestamp).toISOString(), value: cached.value });
    }
  }
  return { quote, stats, performance, points: [...points].sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp)) };
}
