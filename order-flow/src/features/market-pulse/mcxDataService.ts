import { useEffect, useState } from 'react';
import { parseBars, type IndexBar } from './indexDataService';
import { aggregateSession, indexIntervals } from './indexModel';
import type { NiftyCandle, NiftyTimeframe } from './indicators/niftyCandles';
import type { PivotOhlc, PivotPeriod, PivotPeriodicity } from './indicators/pivots';
import { istDate } from './marketFormat';
import { isFreshQuote, quoteTimestamp, upstoxClockSkewMs, type QuoteStatus } from './quoteFreshness';
import { barVolume, getSpotJson, number, object, subscribeSpot } from './spotMarketTransport';

const base = '/api/v1/market/upstox/mcx';
const date = /^\d{4}-\d{2}-\d{2}$/;
export const mcxProducts = {
  gold: 'Gold', silver: 'Silver', 'crude-oil': 'Crude Oil', 'natural-gas': 'Natural Gas',
  copper: 'Copper', zinc: 'Zinc', aluminium: 'Aluminium',
} as const;
export type McxProduct = keyof typeof mcxProducts;
export const mcxIntervals = ['1m', '5m', '15m', '30m', '1h', '1D'] as const;
export type McxRange = 'minute' | 'daily' | 'week';
export type McxWindow = { start: number; end: number };
type Calendar = Record<string, McxWindow[]>;
type Identity = { id: string; instrumentKey: string; expiry: string };
export type McxContract = Identity & { product: McxProduct; symbol: string; unit: string; tickSize: number | null; frontMonth: boolean };
type MarketState = 'OPEN' | 'CLOSED' | 'PRE_OPEN' | 'UNKNOWN';
export type McxQuote = Identity & {
  value: number; changePercent: number | null; volume: number | null; openInterest: number | null;
  timestamp: number; observedAt: number;
};
export type McxHistory = {
  candles: IndexBar[]; observedAt: number; sessions: Calendar; partial: boolean;
};
type LiveBar = IndexBar & { observedAt: number };
export type McxLive = {
  id: string; statusAt: number; streaming: boolean; reconnecting: boolean; market: MarketState;
  quote?: McxQuote; minute: LiveBar[]; daily: LiveBar[];
};

export const parseMcxId = (value: unknown) =>
  typeof value === 'string' && /^mcx-\d+:\d{4}-\d{2}-\d{2}$/.test(value) ? value : undefined;

export function mcxIdentity(row: { instrumentKey?: unknown; expiry?: unknown }): Identity | undefined {
  const { instrumentKey, expiry } = row;
  if (typeof instrumentKey !== 'string' || !/^MCX_FO\|\d+$/.test(instrumentKey)
    || typeof expiry !== 'string' || !date.test(expiry)) return;
  return { id: `mcx-${instrumentKey.slice(7)}:${expiry}`, instrumentKey, expiry };
}

function pathFor(id: string, operation: 'history' | 'stream', range?: McxRange) {
  const [token, expiry] = id.slice(4).split(':');
  const params = new URLSearchParams({ instrumentKey: `MCX_FO|${token}`, expiry });
  if (range) params.set('range', range);
  return `${base}/${operation}?${params}`;
}

const marketState = (value: unknown): MarketState =>
  value === 'OPEN' || value === 'CLOSED' || value === 'PRE_OPEN' ? value : 'UNKNOWN';

export async function loadMcxContracts(_key: string, signal: AbortSignal): Promise<McxContract[]> {
  const raw = await getSpotJson(`${base}/contracts`, signal);
  if (!Array.isArray(raw)) throw new Error('Invalid MCX catalog');
  return raw.flatMap((value): McxContract[] => {
    const row = object(value);
    const contract = mcxIdentity(row);
    if (!contract || typeof row.product !== 'string' || !Object.hasOwn(mcxProducts, row.product)
      || typeof row.symbol !== 'string' || typeof row.unit !== 'string' || !row.unit.startsWith('INR/')) return [];
    const tick = number(row.tickSize);
    return [{ ...contract, product: row.product as McxProduct, symbol: row.symbol, unit: row.unit,
      tickSize: tick !== null && tick > 0 ? tick : null, frontMonth: row.frontMonth === true }];
  });
}

function parseQuote(data: unknown): McxQuote | undefined {
  const row = object(data);
  const contract = mcxIdentity(row), value = number(row.value);
  const timestamp = quoteTimestamp(number(row.timestamp)), observedAt = quoteTimestamp(number(row.observedAt));
  if (!contract || value === null || value <= 0 || timestamp === null || observedAt === null) return;
  return { ...contract, value, timestamp, observedAt, changePercent: number(row.changePercent),
    volume: barVolume(row.volume), openInterest: barVolume(row.openInterest) };
}

export async function loadMcxQuotes(_key: string, signal: AbortSignal) {
  const raw = object(await getSpotJson(`${base}/quotes`, signal));
  if (!Array.isArray(raw.quotes)) throw new Error('Invalid MCX quotes');
  const quotes = new Map<string, McxQuote>();
  for (const value of raw.quotes) {
    const quote = parseQuote(value);
    if (quote) quotes.set(quote.id, quote);
  }
  return { quotes, market: marketState(raw.marketState) };
}

export async function loadMcxHistory(id: string, range: McxRange, signal: AbortSignal): Promise<McxHistory> {
  const raw = object(await getSpotJson(pathFor(id, 'history', range), signal));
  const observedAt = quoteTimestamp(number(raw.observedAt));
  if (mcxIdentity(raw)?.id !== id || !Array.isArray(raw.candles) || observedAt === null) throw new Error('Invalid MCX history');
  const sessions: Calendar = {};
  for (const [day, entries] of Object.entries(object(raw.sessions))) {
    if (!date.test(day) || !Array.isArray(entries)) continue;
    sessions[day] = entries.flatMap((entry): McxWindow[] => {
      const window = object(entry);
      const start = quoteTimestamp(number(window.start)), end = quoteTimestamp(number(window.end));
      return start !== null && end !== null && end > start && istDate.format(start) === day ? [{ start, end }] : [];
    });
  }
  return { candles: parseBars(raw.candles), observedAt, sessions, partial: raw.partial === true };
}

export function mcxQuoteStatus(quote: McxQuote | undefined, market: MarketState, now: number, live?: McxLive): QuoteStatus {
  if (!quote) return 'Unavailable';
  const currentMarket = live && live.market !== 'UNKNOWN' ? live.market : market;
  if (currentMarket === 'CLOSED') return 'Market closed';
  if (!isFreshQuote(quote.timestamp, now, 90_000, upstoxClockSkewMs)) return 'Delayed';
  if (live?.reconnecting) return 'Reconnecting';
  return live?.streaming && live.quote === quote ? 'Live' : 'Snapshot';
}

export function newerMcxQuote(snapshot?: McxQuote, live?: McxQuote) {
  if (!live) return snapshot;
  if (!snapshot || live.timestamp > snapshot.timestamp
    || live.timestamp === snapshot.timestamp && live.observedAt >= snapshot.observedAt) return live;
  return snapshot;
}

function mergeLive(previous: LiveBar[], raw: unknown, observedAt: number) {
  if (!Array.isArray(raw)) return previous;
  const candles = parseBars(raw);
  if (!candles.length) return previous;
  const byStart = new Map(previous.map((bar) => [bar.start, bar]));
  for (const bar of candles) {
    if (observedAt >= (byStart.get(bar.start)?.observedAt ?? 0)) byStart.set(bar.start, { ...bar, observedAt });
  }
  return [...byStart.values()].sort((a, b) => a.start - b.start).slice(-1_000);
}

const initialLive = (id: string): McxLive => ({
  id, statusAt: 0, streaming: false, reconnecting: false, market: 'UNKNOWN', minute: [], daily: [],
});

export function useMcxStream(id?: string) {
  const [state, setState] = useState<McxLive>();
  useEffect(() => {
    if (!id) return;
    let active = true;
    const accept = (raw: unknown) => {
      const row = object(raw);
      const observedAt = quoteTimestamp(number(row.observedAt));
      if (!active || mcxIdentity(row)?.id !== id || observedAt === null) return;
      const quote = parseQuote(row.quote);
      setState((previous) => {
        const current = previous?.id === id ? previous : initialLive(id);
        const status = observedAt >= current.statusAt
          ? { statusAt: observedAt, streaming: row.streaming === true, market: marketState(row.marketState), reconnecting: false }
          : {};
        return { ...current, ...status, quote: newerMcxQuote(current.quote, quote?.id === id ? quote : undefined),
          minute: mergeLive(current.minute, row.minute, observedAt), daily: mergeLive(current.daily, row.daily, observedAt) };
      });
    };
    const unsubscribe = subscribeSpot(pathFor(id, 'stream'), { quotes: accept, 'mcx-update': accept }, () => {
      if (active) setState((previous) => ({ ...(previous?.id === id ? previous : initialLive(id)), reconnecting: true, streaming: false }));
    });
    return () => { active = false; unsubscribe(); };
  }, [id]);
  return state?.id === id ? state : undefined;
}

export function mcxCandles(history: McxHistory | undefined, live: LiveBar[] | undefined, timeframe: NiftyTimeframe): NiftyCandle[] {
  const raw = new Map(history?.candles.map((bar) => [bar.start, bar]));
  const observedAt = Math.max(history?.observedAt ?? 0, live?.at(-1)?.observedAt ?? 0);
  for (const bar of live ?? []) {
    if (!raw.has(bar.start) || bar.observedAt >= (history?.observedAt ?? 0)) raw.set(bar.start, bar);
  }
  const daily = timeframe === '1D', width = indexIntervals[timeframe] * 60_000;
  const sessions = new Map<number, { date: string; close: number; bars: IndexBar[] }>();
  for (const bar of [...raw.values()].sort((a, b) => a.start - b.start)) {
    const date = istDate.format(bar.start);
    const midnight = Date.parse(`${date}T00:00:00+05:30`);
    const windows = history?.sessions[date];
    const window = windows?.find(({ start, end }) => bar.start >= start && bar.start < end);
    if (daily ? windows?.length === 0 : windows && !window) continue;
    const start = daily ? midnight : window?.start ?? midnight;
    const close = daily ? windows?.at(-1)?.end ?? midnight + width : window?.end ?? midnight + 86_400_000;
    const session = sessions.get(start) ?? { date, close, bars: [] };
    session.bars.push({ ...bar, volume: bar.volume ?? null });
    sessions.set(start, session);
  }
  return [...sessions].flatMap(([start, session]) => {
    const bars = timeframe === '1m' || daily ? session.bars : aggregateSession(session.bars, timeframe, start);
    return bars.map((bar) => {
      const completed = observedAt >= Math.min(bar.start + width, session.close);
      return { ...bar, completed, provisional: !completed, session: session.date, marketSessionOpen: start };
    });
  });
}

export function mcxPivotPeriods(history: McxHistory, end: string, resolution: PivotPeriodicity): PivotPeriod[] {
  const dayMs = 86_400_000;
  const startOfPeriod = (day: string) => {
    const time = Date.parse(`${day}T00:00:00Z`);
    const utc = new Date(time);
    if (resolution === 'Weekly') return time - (utc.getUTCDay() + 6) % 7 * dayMs;
    if (resolution === 'Monthly') return Date.UTC(utc.getUTCFullYear(), utc.getUTCMonth(), 1);
    return time;
  };
  const periods = new Map<number, PivotOhlc>();
  const endPeriod = startOfPeriod(end);
  for (const bar of history.candles) {
    const day = istDate.format(bar.start);
    if (day >= end) break;
    const start = startOfPeriod(day);
    const prior = periods.get(start);
    periods.set(start, { high: Math.max(prior?.high ?? bar.high, bar.high),
      low: Math.min(prior?.low ?? bar.low, bar.low), close: bar.close });
  }
  const starts = [...new Set([...periods.keys(), endPeriod])].sort((left, right) => left - right);
  const label = (time: number) => new Date(time).toISOString().slice(0, 10);
  return starts.map((start, index) => {
    const utc = new Date(start);
    const next = resolution === 'Monthly' ? Date.UTC(utc.getUTCFullYear(), utc.getUTCMonth() + 1, 1)
      : start + (resolution === 'Weekly' ? 7 : 1) * dayMs;
    return { date: label(start), next: label(next),
      completed: start < endPeriod && (index > 0 || resolution === 'Daily') ? periods.get(start) ?? null : null };
  });
}
