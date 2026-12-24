import { quoteTimestamp } from './quoteFreshness';
import { number, object, timestamp } from './spotMarketTransport';
import { parseStockListing } from './stockDataService';

export const scans = {
  ALL: 'All Stocks', GAINERS: 'Top Gainers', LOSERS: 'Top Losers', HIGH: '52W High',
  LOW: '52W Low', ACTIVE: 'Most Active', BREAKOUT: 'Volume Breakout',
} as const;
export const groups = { NONE: 'None', SECTOR: 'Sector', INDUSTRY: 'Industry', CAP: 'Market-cap bucket' } as const;
export const sorts = {
  STOCK: 'Stock', PRICE: 'LTP', CHANGE: 'Day Change %', VOLUME: 'Volume', VALUE: 'Traded Value',
  CAP: 'Market Cap', RELATIVE: 'Relative Volume', HIGH: 'Distance to 52W High', LOW: 'Distance to 52W Low',
} as const;
const directions = { ASC: 'Ascending', DESC: 'Descending' } as const;
export const filterLabels = {
  sector: 'Sector', cap: 'Market-cap bucket', minPrice: 'Min price', maxPrice: 'Max price', minVolume: 'Min volume',
} as const;
export type Scan = keyof typeof scans;
export type Group = keyof typeof groups;
export type Sort = keyof typeof sorts;
export type Direction = keyof typeof directions;
export type Filter = keyof typeof filterLabels;
export const pageSize = 25;
const keys = <T extends string>(value: Record<T, unknown>) => Object.keys(value) as T[];
export const scanKeys = keys(scans);
export const groupKeys = keys(groups);
export const sortKeys = keys(sorts);
export const filterKeys = keys(filterLabels);

function choice<T extends string>(options: Record<T, unknown>, value: unknown): T | null {
  return typeof value === 'string' && Object.hasOwn(options, value) ? value as T : null;
}

export const directionFor = (sort: Sort): Direction => sort === 'STOCK' || sort === 'HIGH' || sort === 'LOW' ? 'ASC' : 'DESC';

function numericFilter(value: string | null) {
  return value && /^\d{1,16}(?:\.\d{1,8})?$/.test(value) && Number(value) <= 1e15 ? value : '';
}

export function readScreenerView(params: URLSearchParams) {
  const page = Number(params.get('page') ?? 1);
  return {
    scan: choice(scans, params.get('scan')) ?? 'ALL' as const,
    group: choice(groups, params.get('group')) ?? 'SECTOR' as const,
    sort: choice(sorts, params.get('sort')),
    direction: choice(directions, params.get('direction')),
    sector: params.get('sector')?.slice(0, 120) ?? '',
    cap: params.get('cap')?.slice(0, 60) ?? '',
    minPrice: numericFilter(params.get('minPrice')),
    maxPrice: numericFilter(params.get('maxPrice')),
    minVolume: numericFilter(params.get('minVolume')),
    page: Number.isSafeInteger(page) && page >= 1 && page <= 10_001 ? page - 1 : 0,
  };
}

export type ScreenerView = ReturnType<typeof readScreenerView>;

export function screenerPath(view: ScreenerView) {
  const { page, sort, direction, ...rest } = view;
  const params = new URLSearchParams({ ...rest, universe: 'ALL', page: String(page), size: String(pageSize) });
  if (sort) params.set('sort', sort);
  if (direction) params.set('direction', direction);
  for (const [key, value] of Array.from(params)) if (!value) params.delete(key);
  return '/stocks/screener?' + params;
}

const stringOrNull = (value: unknown) => typeof value === 'string' && value.trim() ? value : null;
const strings = (input: unknown) => Array.isArray(input) ? input.filter((item): item is string => typeof item === 'string') : [];
const signal = (value: unknown) => value === 'NEW' || value === 'AT' || value === 'NEAR' ? value : null;

function serveRow(input: unknown) {
  const row = object(input);
  const stock = parseStockListing(row.stock);
  if (!stock) return [];
  const sparkline = Array.isArray(row.sparkline) ? row.sparkline.flatMap((value: unknown) => {
    const point = object(value);
    const time = typeof point.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(point.date)
      ? timestamp(point.date + 'T00:00:00+05:30') : null;
    const close = number(point.close);
    return time && close !== null && close > 0 ? [{ timestamp: time, value: close }] : [];
  }) : [];
  stock.isin ??= stringOrNull(row.isin) ?? undefined;
  return [{ stock, sparkline, sector: stringOrNull(row.sector), industry: stringOrNull(row.industry),
    capBucket: stringOrNull(row.capBucket), ltp: number(row.ltp), change: number(row.changePercent),
    volume: number(row.volume), tradedValue: number(row.tradedValue), marketCap: number(row.marketCap),
    yearLow: number(row.yearLow), yearHigh: number(row.yearHigh), dayLow: number(row.dayLow), dayHigh: number(row.dayHigh),
    averageVolume: number(row.averageVolume), relativeVolume: number(row.relativeVolume),
    highDistance: number(row.highDistance), lowDistance: number(row.lowDistance),
    highSignal: signal(row.highSignal), lowSignal: signal(row.lowSignal),
    timestamp: quoteTimestamp(number(row.timestamp)), stale: row.stale === true, marketState: row.marketState,
  }];
}

export type ScreenerRow = ReturnType<typeof serveRow>[number];

export function parseScreenerPage(input: unknown, selectedId?: string) {
  const data = object(input);
  const coverage = object(data.coverage);
  const sort = choice(sorts, data.sort), direction = choice(directions, data.direction), total = number(data.total);
  // Support the previous Trading response while the two apps are upgraded independently.
  const selectedMatches = typeof data.selectedMatches === 'boolean' ? data.selectedMatches
    : Array.isArray(data.matchingIds) ? !!selectedId && data.matchingIds.includes(selectedId) : null;
  if (!sort || !direction || total === null || total < 0 || !Array.isArray(data.rows) || selectedMatches === null) {
    throw new Error('Invalid stock screener data');
  }
  return {
    sort, direction, total, rows: data.rows.flatMap(serveRow), selectedId, selectedMatches, refreshing: data.refreshing === true,
    groups: new Map(Object.entries(object(data.groups)).flatMap(([key, value]) => typeof value === 'number' ? [[key, value]] : [])),
    coverage: {
      sectors: strings(coverage.sectors), buckets: strings(coverage.buckets), industries: coverage.industries === true,
      sorts: new Set(strings(coverage.sorts)), activeSort: coverage.activeSort === 'VALUE' ? 'VALUE' as const : 'VOLUME' as const,
      quoted: number(coverage.quoted) ?? 0, universeSize: number(coverage.universeSize) ?? 0,
      marketCapDate: typeof coverage.marketCapDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(coverage.marketCapDate)
        && Number.isFinite(Date.parse(coverage.marketCapDate)) ? coverage.marketCapDate : null,
      stale: coverage.stale === true, timestamp: quoteTimestamp(number(coverage.timestamp)),
    },
  };
}

export type ScreenerPage = ReturnType<typeof parseScreenerPage>;

export function rowGroup(row: ScreenerRow, group: Group) {
  if (group === 'NONE') return '';
  return (group === 'SECTOR' ? row.sector : group === 'INDUSTRY' ? row.industry : row.capBucket) ?? 'Unclassified';
}
