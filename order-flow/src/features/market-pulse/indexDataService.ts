import { useCallback, useEffect, useState } from 'react';
import { getSpotJson, number, object } from './spotMarketTransport';
import { quoteTimestamp } from './quoteFreshness';
import { upstoxIndexList, type UpstoxRow } from './useUpstoxMarket';

export const indexTabs = {
  terminal: 'Terminal', overview: 'Overview', technicals: 'Technicals', constituents: 'Constituents',
  options: 'Options', futures: 'Futures', orders: 'Orders',
} as const;
export type IndexTab = keyof typeof indexTabs;

export interface IndexScope {
  id: string;
  label: string;
  constituents: boolean;
  history: boolean;
  futuresDepth: boolean;
  depthStream: boolean;
}

export const niftyScope: IndexScope = {
  id: 'nifty-50', label: 'NIFTY 50', constituents: true, history: true, futuresDepth: true, depthStream: true,
};

export interface IndexDefinition {
  insights?: Omit<IndexScope, 'id' | 'label'>;
  id: string;
  label: string;
  group: 'indian' | 'global';
  exchange: string | null;
  sharedCandles: boolean;
  tabs: IndexTab[];
}

const exchanges: Record<string, string> = {
  sensex: 'BSE', spx: 'S&P DJI', ndx: 'Nasdaq', ftse: 'London Stock Exchange', dax: 'Xetra',
  'nikkei-225': 'Tokyo Stock Exchange', 'gift-nifty': 'NSE IX',
};

export const fallbackIndices: IndexDefinition[] = upstoxIndexList.map(({ id, label, group }) => ({
  id, label, group: group === 'global' ? 'global' : 'indian', exchange: exchanges[id] ?? 'NSE',
  sharedCandles: id === 'nifty-50',
  tabs: id === 'nifty-50' ? Object.keys(indexTabs) as IndexTab[] : id === 'bank-nifty'
    ? ['terminal', 'overview', 'technicals', 'options'] : ['terminal', 'overview', 'technicals'],
}));

export function indexUrl(id: string, tab: IndexTab = 'terminal', params?: Record<string, string>) {
  const query = new URLSearchParams({ ...(tab !== 'terminal' && { tab }), ...params }).toString();
  return `/indices/${encodeURIComponent(id)}${query ? `?${query}` : ''}`;
}

export function indexRows(catalog: IndexDefinition[], rows: UpstoxRow[]): UpstoxRow[] {
  return catalog.map(({ id, label, group }) => rows.find((row) => row.id === id)
    ?? { id, label, group, status: 'Unavailable' });
}

export interface IndexBar { start: number; open: number; high: number; low: number; close: number; provisional?: boolean; volume?: number | null }
export interface IndexSummary {
  session: string | null; timestamp: number | null; open: number | null; low: number | null; high: number | null;
  yearLow: number | null; yearHigh: number | null;
}
export interface Constituent {
  currency?: 'USD' | 'INR';
  symbol: string; name: string; sector: string; stockId?: string; instrumentKey?: string;
  quote: null | { value: number | null; previousClose?: number | null; changePercent: number | null; timestamp: number | null; session: string | null;
    marketState: string; freshnessMs: number; streaming: boolean };
}
export interface ConstituentCloses { date: string; closes: Record<string, number> }
export interface OptionLeg {
  key: string; label: string; ltp: number | null; oi: number | null; prevOi: number | null; iv: number | null;
  delta: number | null; gamma: number | null; theta: number | null; vega: number | null; rho: number | null;
}
export interface OptionStrike { strike: number; call: OptionLeg | null; put: OptionLeg | null }
export interface OptionChain {
  expiry: string; spot: number | null; asOf: number | null; fetchedAt: number; stale: boolean; strikes: OptionStrike[];
  coverage: { expectedCalls: number; expectedPuts: number; quotedCalls: number; quotedPuts: number;
    callsWithOi: number; putsWithOi: number };
  pcr: { ratio: number | null; status: 'COMPLETE' | 'PARTIAL' | 'UNAVAILABLE';
    callTotal: number | null; putTotal: number | null };
  trend: { change: number; points: { timestamp: number; value: number }[] } | null;
}
export interface FutureQuote {
  key: string; label: string; expiry: string; ltp: number | null; change: number | null;
  changePercent: number | null; oi: number | null; timestamp: number | null; session: string | null;
}
export interface Depth {
  key: string; label: string; expiry: string; timestamp: number | null;
  bids: { price: number; quantity: number }[]; asks: { price: number; quantity: number }[];
}

function list<T>(data: unknown, entry: (value: unknown) => T | null): T[] {
  if (!Array.isArray(data)) throw new Error('Invalid index list');
  return data.flatMap((value: unknown) => {
    const parsed = entry(value);
    return parsed === null ? [] : [parsed];
  });
}

function date(value: unknown) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value))
    ? value : null;
}

export function parseDirectory(data: unknown): IndexDefinition[] {
  return list(data, (value) => {
    const row = object(value);
    const { id, group } = row;
    if (typeof id !== 'string' || !/^[a-z0-9-]+$/.test(id) || typeof row.label !== 'string'
      || (group !== 'indian' && group !== 'global')) return null;
    const known = fallbackIndices.find((index) => index.id === id);
    const tabs = list(row.tabs, (tab) => typeof tab === 'string' && Object.hasOwn(indexTabs, tab) ? tab as IndexTab : null);
    const flags = object(row.insights);
    const insights = row.insights == null ? undefined : {
      constituents: flags.constituents === true, history: flags.history === true,
      futuresDepth: flags.futuresDepth === true, depthStream: flags.depthStream === true,
    };
    return { id, insights, label: known?.label ?? row.label, group, sharedCandles: row.sharedCandles === true,
      exchange: typeof row.exchange === 'string' ? row.exchange : known?.exchange ?? null, tabs };
  });
}

export function parseBars(data: unknown): IndexBar[] {
  return list(data, (value) => {
    const row = object(value);
    const start = quoteTimestamp(number(row.start));
    const open = number(row.open), high = number(row.high), low = number(row.low), close = number(row.close);
    return start === null || open === null || high === null || low === null || close === null
      ? null : { start, open, high, low, close, ...(row.volume != null ? { volume: number(row.volume) } : {}) };
  }).sort((a, b) => a.start - b.start);
}

export function parseSummary(data: unknown): IndexSummary {
  const row = object(data);
  return { session: date(row.session), timestamp: quoteTimestamp(number(row.timestamp)),
    open: number(row.open), low: number(row.low), high: number(row.high),
    yearLow: number(row.yearLow), yearHigh: number(row.yearHigh) };
}

export function parseConstituents(data: unknown): Constituent[] {
  return list(data, (value) => {
    const { symbol, name, sector, quote, stockId, instrumentKey } = object(value);
    if (typeof symbol !== 'string' || typeof name !== 'string') return null;
    const row = object(quote);
    return { symbol, name, sector: typeof sector === 'string' ? sector.trim() : '',
      stockId: typeof stockId === 'string' && /^(nse|bse)-[a-z0-9-]+$/.test(stockId) ? stockId : undefined,
      instrumentKey: typeof instrumentKey === 'string' && /^(NSE|BSE)_EQ\|IN[A-Z0-9]{10}$/.test(instrumentKey) ? instrumentKey : undefined,
      quote: quote == null ? null : {
      value: number(row.value), changePercent: number(row.changePercent), timestamp: quoteTimestamp(number(row.timestamp)),
      session: date(row.session), marketState: String(row.marketState), freshnessMs: number(row.freshnessMs) ?? 90_000,
      streaming: row.streaming === true,
    } };
  });
}

export function parseConstituentHistory(data: unknown) {
  const row = object(data);
  if (typeof row.loading !== 'boolean') throw new Error('Invalid constituent history');
  const sessions = list<ConstituentCloses>(row.sessions, (value) => {
    const { date: session, closes } = object(value);
    const day = date(session);
    if (!day) return null;
    return { date: day, closes: Object.fromEntries(Object.entries(object(closes)).flatMap(([key, value]) => {
      const close = number(value);
      return close !== null && close > 0 ? [[key, close]] : [];
    })) };
  });
  return { loading: row.loading, sessions };
}

export function parseConstituentMovement(data: unknown) {
  const row = object(data);
  if (typeof row.loading !== 'boolean' || !row.returns || typeof row.returns !== 'object'
    || Array.isArray(row.returns)) throw new Error('Invalid constituent movement');
  const returns = new Map(Object.entries(object(row.returns)).flatMap(([key, value]) => {
    const change = number(value);
    return change === null || change <= -100 ? [] : [[key, change] as const];
  }));
  return { loading: row.loading, returns };
}

export const parseExpiries = (data: unknown) => [...new Set(list(data, date))].sort();

function contract(row: Record<string, unknown>, allowBse = false) {
  const { key, label } = row;
  if (typeof key !== 'string' || typeof label !== 'string') return null;
  const pattern = allowBse ? /^(NSE|BSE)_FO\|\d+$/ : /^NSE_FO\|\d+$/;
  return pattern.test(key) ? { key, label } : null;
}

function leg(data: unknown): OptionLeg | null {
  const row = object(data);
  const id = contract(row);
  return id && { ...id, ltp: nonnegative(row.ltp), oi: nonnegative(row.oi), prevOi: nonnegative(row.prevOi),
    iv: number(row.iv), delta: number(row.delta),
    gamma: number(row.gamma), theta: number(row.theta), vega: number(row.vega), rho: number(row.rho) };
}

function nonnegative(value: unknown) {
  const parsed = number(value);
  return parsed !== null && parsed >= 0 ? parsed : null;
}

function coverageCount(value: unknown) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new Error('Invalid option coverage');
  return value;
}

export function parseChain(data: unknown): OptionChain {
  const row = object(data);
  const expiry = date(row.expiry);
  const fetchedAt = quoteTimestamp(number(row.fetchedAt));
  const coverage = object(row.coverage);
  const pcr = object(row.pcr);
  const trend = object(row.trend);
  const { status } = pcr;
  const ratio = nonnegative(pcr.ratio);
  if (!expiry || fetchedAt === null || (status !== 'COMPLETE' && status !== 'PARTIAL' && status !== 'UNAVAILABLE')
    || (status !== 'UNAVAILABLE' && ratio === null)) throw new Error('Option chain unavailable');
  const change = number(trend.change);
  return { expiry, spot: number(row.spot), asOf: quoteTimestamp(number(row.asOf)), fetchedAt, stale: row.stale === true,
    pcr: { status, ratio: status === 'UNAVAILABLE' ? null : ratio,
      callTotal: nonnegative(pcr.callTotal), putTotal: nonnegative(pcr.putTotal) },
    coverage: { expectedCalls: coverageCount(coverage.expectedCalls), expectedPuts: coverageCount(coverage.expectedPuts),
      quotedCalls: coverageCount(coverage.quotedCalls), quotedPuts: coverageCount(coverage.quotedPuts),
      callsWithOi: coverageCount(coverage.callsWithOi), putsWithOi: coverageCount(coverage.putsWithOi) },
    trend: change === null ? null : { change, points: list(trend.points, (value) => {
      const point = object(value);
      const timestamp = quoteTimestamp(number(point.timestamp)), price = nonnegative(point.value);
      return timestamp !== null && price !== null ? { timestamp, value: price } : null;
    }) },
    strikes: list(row.strikes, (value) => {
      const strike = object(value);
      const price = number(strike.strike);
      return price !== null ? { strike: price, call: leg(strike.call), put: leg(strike.put) } : null;
    }).sort((a, b) => a.strike - b.strike) };
}

export function parseFutures(data: unknown): FutureQuote[] {
  return list(data, (value) => {
    const row = object(value);
    const id = contract(row, true), expiry = date(row.expiry);
    return id && expiry ? { ...id, expiry, ltp: number(row.ltp), change: number(row.change),
      changePercent: number(row.changePercent), oi: number(row.oi), timestamp: quoteTimestamp(number(row.timestamp)),
      session: date(row.session) } : null;
  });
}

export function parseDepth(data: unknown): Depth {
  const row = object(data);
  const id = contract(row, true), expiry = date(row.expiry);
  if (!id || !expiry) throw new Error('Market depth unavailable');
  const level = (data: unknown) => {
    const row = object(data);
    const price = number(row.price), quantity = number(row.quantity);
    return price !== null && quantity !== null ? { price, quantity } : null;
  };
  return { ...id, expiry, timestamp: quoteTimestamp(number(row.timestamp)),
    bids: list(row.bids, level), asks: list(row.asks, level) };
}

interface Resource<T> { path: string; value?: T; failed: boolean; attempt: number }
type RefreshInterval<T> = number | ((value?: T) => number);

export function useIndexResource<T>(path: string | null, parse: (data: unknown) => T, refreshMs?: RefreshInterval<T>) {
  return useUpstoxResource(path === null ? null : `/indices${path}`, parse, refreshMs);
}

export function useUpstoxResource<T>(path: string | null, parse: (data: unknown) => T, refreshMs?: RefreshInterval<T>) {
  const load = useCallback(async (key: string, signal: AbortSignal) => parse(
    await getSpotJson(`/api/v1/market/upstox${key}`, signal)), [parse]);
  return useMarketResource(path, load, refreshMs);
}

export function useMarketResource<T>(path: string | null, load: (key: string, signal: AbortSignal) => Promise<T>,
  refreshMs?: RefreshInterval<T>) {
  const [state, setState] = useState<Resource<T>>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (path === null) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      let value: T | undefined;
      try {
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(35_000)]);
        value = await load(path, signal);
        signal.throwIfAborted();
        if (!controller.signal.aborted) setState({ path, value, failed: false, attempt });
      } catch {
        if (!controller.signal.aborted) setState((previous) => ({
          path, failed: true, attempt, value: previous?.path === path ? previous.value : undefined,
        }));
      }
      const interval = typeof refreshMs === 'function' ? refreshMs(value) : refreshMs;
      if (!controller.signal.aborted && interval) timer = setTimeout(() => void refresh(), interval);
    };
    void refresh();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [path, load, refreshMs, attempt]);
  const current = state?.path === path ? state : undefined;
  const loading = path !== null && (!current || (current.value === undefined && current.attempt !== attempt));
  return { value: current?.value, failed: !loading && (current?.failed ?? false), loading,
    retry: () => setAttempt((value) => value + 1) };
}
