import { formatValue } from './marketFormat';
import { usApi, type UsPrice } from './usMarket';

export const columns = {
  price: 'Price (USD)', percent: 'Day %', trend: '1D Trend', range: 'Day Range', volume: 'Volume',
  cap: 'Market Cap', pe: 'P/E', ytd: 'YTD %', change: 'Change', open: 'Open', high: 'High', low: 'Low',
  previous: 'Prev Close', pre: 'Pre-Market', prePct: 'Pre-Market %', after: 'After Hours', afterPct: 'After Hours %',
  week: '1W %', month: '1M %', quarter: '3M %', half: '6M %', year: '1Y %', avg: 'Avg Vol (20D)', rvol: 'RVOL',
  bid: 'Bid', ask: 'Ask', spread: 'Spread', dollar: 'Dollar Volume', forward: 'Forward P/E', eps: 'EPS',
  pb: 'P/B', yield: 'Dividend Yield', growth: 'Revenue Growth', beta: 'Beta', rsi: 'RSI (14)',
  sma20: 'SMA 20', sma50: 'SMA 50', sma200: 'SMA 200', vwap: 'VWAP', atr: 'ATR (14)',
  yearRange: '52W Range', fromHigh: 'From 52W High %', fromLow: 'From 52W Low %',
  sector: 'Sector', industry: 'Industry', exchange: 'Exchange', country: 'Country',
};
export type Field = keyof typeof columns;
export const fields = Object.keys(columns) as Field[];
export const defaults = fields.slice(0, 8);
export const unsupported = ['cap', 'pe', 'forward', 'eps', 'pb', 'yield', 'growth', 'beta', 'sector', 'industry', 'country'];
export const unavailable = 'No US fundamentals or company classification feed configured';
export const scans = ['All Stocks', 'Watchlist', 'Gainers', 'Losers', 'Most Active', '52W High', '52W Low'];
export type Stock = {
  symbol: string; name: string; exchange?: string; feed: string; date?: string; lastTrade?: string;
  adjustedPrevious?: boolean; source?: string; trend?: number[]; yearHigh?: number; yearLow?: number;
} & Partial<Record<Exclude<Field, 'trend' | 'exchange' | 'country' | 'sector' | 'industry'>, number | null>>;
export type Page = {
  rows: Stock[]; total: number; exchanges: string[]; coverage: number; universe: number;
  pending: boolean; warning?: string; date: string;
};
export const stockPath = (symbol: string) => '/stocks/us/' + symbol.toLowerCase().replace('.', '-');
export const etDate = (at: string) => new Date(at).toLocaleDateString('sv-SE', { timeZone: 'America/New_York' });
export const tone = (n?: number | null) => !n ? '' : n > 0 ? 'positive' : 'negative';
export const usd = (n?: number | null) => n == null ? '—' : '$' + formatValue(n, 2);
export const signed = (n?: number | null, unit = '%') => n == null ? '—' : (n > 0 ? '+' : '') + formatValue(n, 2) + unit;
export function compact(n: number) {
  for (const [value, suffix] of [[1e12, 'T'], [1e9, 'B'], [1e6, 'M'], [1e3, 'K']] as const) {
    if (n >= value) return formatValue(n / value, 2) + suffix;
  }
  return formatValue(n, 0);
}
export function display(row: Stock, field: Field): string {
  if (field === 'yearRange') return row.yearLow != null && row.yearHigh != null ? usd(row.yearLow) + ' – ' + usd(row.yearHigh) : '—';
  if (field === 'pe' && row.eps != null && row.eps <= 0) return 'N/M';
  if (field === 'trend' || field === 'sector' || field === 'industry' || field === 'country') return '—';
  const n = row[field];
  if (n == null) return '—';
  if (typeof n === 'string') return n;
  if (columns[field].endsWith('%')) return signed(n);
  if (field === 'change') return signed(n, '');
  if (field === 'volume' || field === 'avg') return compact(n);
  if (field === 'cap' || field === 'dollar') return '$' + compact(n);
  if (field === 'pe' || field === 'forward') return formatValue(n, 1);
  if (field === 'rsi' || field === 'rvol' || field === 'atr') return formatValue(n, 2);
  return usd(n);
}

export async function getUs<T>(path: string, signal: AbortSignal, init?: RequestInit): Promise<T> {
  const response = await fetch(usApi + path, { ...init, signal: AbortSignal.any([signal, AbortSignal.timeout(25000)]) });
  if (!response.ok) throw new Error(response.status === 429 ? 'Rate limit reached. Try again shortly.' : 'US market data unavailable.');
  return response.json();
}

export function overlay(row: Stock, live?: UsPrice): Stock {
  if (!live?.daily || !live.lastTrade || (row.lastTrade && Date.parse(live.lastTrade) < Date.parse(row.lastTrade))
      || etDate(live.daily.timestamp) !== row.date) return row;
  const sameDay = etDate(live.lastTrade) === row.date;
  const { high, low, open, close, volume, vwap } = live.daily;
  const price = live.session === 'REGULAR' && sameDay && live.price != null ? live.price : close;
  const previous = row.adjustedPrevious ? row.previous : live.previousClose ?? row.previous;
  const change = previous && previous > 0 ? price - previous : null;
  const pct = (base?: number | null) => live.price != null && base && base > 0 ? 100 * (live.price / base - 1) : null;
  const result = { ...row, price, open, high: Math.max(high, price), low: Math.min(low, price), volume, vwap,
    previous, change, percent: change != null && previous ? 100 * change / previous : null,
    rvol: row.avg ? volume / row.avg : null, dollar: vwap ? vwap * volume : null,
    bid: live.bid, ask: live.ask, spread: live.spread, lastTrade: live.lastTrade, source: live.source };
  if (live.session === 'PRE_MARKET' && !sameDay) Object.assign(result, { pre: live.price, prePct: pct(price) });
  if (live.session === 'AFTER_HOURS' && sameDay) Object.assign(result, { after: live.price, afterPct: pct(price) });
  for (const field of ['week','month','quarter','half','year','ytd','fromHigh','fromLow'] as const) {
    const old = row[field];
    if (old != null && row.price) result[field] = (100 + old) * price / row.price - 100;
  }
  return result;
}
