import type { ChartPoint, MarketQuote, MarketRange } from './marketTypes';

export type WatchlistGroup = 'global' | 'us-stocks';

export interface WatchlistRow {
  feed?: string;
  alpaca?: boolean;
  id: string;
  label: string;
  group: WatchlistGroup;
  status: 'Unavailable' | 'Rate limited' | 'Stale' | 'Closed' | 'As reported' | 'Delayed' | 'Latest';
  quote: (MarketQuote & {
    timestamp: string | null;
    timed: boolean;
    name: string;
    exchange: string;
    low: number | null;
    high: number | null;
  }) | null;
}

export interface WatchlistDataService {
  load(signal: AbortSignal): Promise<{ enabled: boolean; rows: WatchlistRow[] }>;
  history(id: string, range: MarketRange, signal: AbortSignal): Promise<ChartPoint[]>;
}

export function usStockUrl(id: string) {
  return `/stocks/us/${id}`;
}

const path = '/api/v1/market/watchlist';
const ranges: Record<MarketRange, string> = {
  '1D': 'DAY', '1W': 'WEEK', '1M': 'MONTH', '3M': 'QUARTER', '1Y': 'YEAR', ALL: 'ALL',
};
const statuses = ['Unavailable', 'Rate limited', 'Stale', 'Closed', 'As reported', 'Delayed', 'Latest'] as const;

function isPoint(point: unknown): point is ChartPoint {
  if (!point || typeof point !== 'object') return false;
  const { timestamp, value } = point as Record<string, unknown>;
  return typeof timestamp === 'string' && Number.isFinite(Date.parse(timestamp))
    && typeof value === 'number' && Number.isFinite(value);
}

function parseRow(row: unknown): WatchlistRow | null {
  if (!row || typeof row !== 'object') return null;
  const { id, label, group, unit, status, quote } = row as Record<string, unknown>;
  if (typeof id !== 'string' || !/^[a-z0-9-]+$/.test(id) || typeof label !== 'string'
    || (group !== 'global' && group !== 'us-stocks') || (unit !== 'USD' && unit !== 'points')) return null;
  const parsedStatus = statuses.find((item) => item === status);
  if (!parsedStatus) return null;
  if (quote === null) return { id, label, group, status: parsedStatus, quote: null };
  const { value, timestamp, sessionChangePercent, timed, name, exchange, low, high } =
    (quote ?? {}) as Record<string, unknown>;
  if (typeof value !== 'number' || !Number.isFinite(value) || typeof sessionChangePercent !== 'number'
    || !Number.isFinite(sessionChangePercent)) {
    return { id, label, group, status: 'Unavailable', quote: null };
  }
  return {
    id, label, group, status: parsedStatus,
    quote: {
      id, label, group, unit, precision: 2, value, sessionChangePercent,
      timestamp: typeof timestamp === 'string' && Number.isFinite(Date.parse(timestamp)) ? timestamp : null,
      timed: timed === true, name: typeof name === 'string' ? name : '', exchange: typeof exchange === 'string' ? exchange : '',
      low: typeof low === 'number' && Number.isFinite(low) ? low : null,
      high: typeof high === 'number' && Number.isFinite(high) ? high : null,
    },
  };
}

async function read(endpoint: string, signal: AbortSignal) {
  const response = await fetch(endpoint, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
  });
  if (!response.ok) throw new Error('Watchlist data unavailable');
  return response.json();
}

export async function usRangeHistory(id: string, range: MarketRange, signal: AbortSignal): Promise<ChartPoint[]> {
  const days = { '1D': 1, '1W': 7, '1M': 30, '3M': 90, '1Y': 365, ALL: 3652 }[range];
  const now = Date.now();
  const query = new URLSearchParams({ interval: '1D', from: new Date(now - days * 86_400_000).toISOString(),
    to: new Date(now).toISOString() });
  const response = await fetch('/api/v1/market/us/stocks/' + id.toUpperCase().replace('-', '.') + '/history?' + query, { signal });
  if (!response.ok) throw new Error('US history unavailable');
  const data = await response.json();
  if (!data.candles.length && data.syncStatus === 'SYNCING') throw new Error('US history syncing');
  return data.candles.map(({ start, close }: { start: number; close: number }) => ({
    timestamp: new Date(start).toISOString(), value: close,
  }));
}

export const watchlistDataService: WatchlistDataService = {
  async load(signal) {
    const [data, symbols] = await Promise.all([
      read(path, signal).catch(() => null),
      fetch('/api/v1/market/us/watchlist', { signal }).then(r => r.ok ? r.json() : []).catch(() => []),
    ]);
    if (Array.isArray(symbols) && symbols.length) {
      const all = (Array.isArray(data?.rows) ? data.rows : []).map(parseRow).filter((row: WatchlistRow | null) => row);
      const us: WatchlistRow[] = symbols.map((label: string) => all.find((r: WatchlistRow) => r.group === 'us-stocks' && r.label === label)
        ?? { label, id: label.toLowerCase().replace('.', '-'), group: 'us-stocks', quote: null, status: 'Unavailable' });
      return { enabled: true, rows: [...all.filter((row: WatchlistRow) => row.group === 'global'), ...us.map(row => ({ ...row, alpaca: true }))] };
    }
    if (typeof data?.enabled !== 'boolean' || !Array.isArray(data.rows)) {
      throw new Error('Invalid watchlist response');
    }
    return {
      enabled: data.enabled,
      rows: (data.rows as unknown[]).map(parseRow).filter((row) => row !== null),
    };
  },
  async history(id, range, signal) {
    const points = await read(`${path}/${encodeURIComponent(id)}/history?range=${ranges[range]}`, signal);
    if (!Array.isArray(points)) throw new Error('Invalid watchlist history');
    return (points as unknown[]).filter(isPoint);
  },
};
