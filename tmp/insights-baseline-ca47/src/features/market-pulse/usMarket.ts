import { useRememberedChoice } from '@/lib/remembered';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { NiftyCandle, NiftyTimeframe } from './indicators/niftyCandles';
import { indexIntervals } from './indexModel';

export const usApi = '/api/v1/market/us';
export const iexNotice = 'IEX is one exchange. Volume excludes activity on other US exchanges.';
export type UsInstrument = { symbol: string; name?: string; exchange?: string; instrumentType?: string };
export type UsPrice = {
  symbol: string; price: number | null; previousClose: number | null; change: number | null; percent: number | null;
  bid?: number | null; ask?: number | null; spread?: number | null;
  source: string; session: string; feed: string; lastTrade: string | null; revision: number;
  daily: { timestamp: string; high: number; low: number; open: number; close: number; vwap?: number | null; volume: number } | null;
  candle: NiftyCandle | null;
};
type Prices = Record<string, UsPrice>;
type History = { candles: NiftyCandle[]; syncStatus: string; feed: string };
type Listener = (prices: Prices, disconnected: boolean) => void;
const streams = new Map<string, { stop: () => void; listeners: Set<Listener>; latest: Prices; disconnected: boolean }>();

function openStream(url: string) {
  let source: EventSource;
  let attempts = 0;
  let retry: ReturnType<typeof setTimeout>;
  const entry = {
    latest: {} as Prices, disconnected: false, listeners: new Set<Listener>(),
    stop: () => { clearTimeout(retry); source.close(); },
  };
  function connect() {
    source = new EventSource(url);
    source.onmessage = ({ data }) => {
      const rows: UsPrice[] = JSON.parse(data);
      const changed: Prices = {};
      for (const row of rows) {
        const last = entry.latest[row.symbol];
        if (last?.lastTrade && (!row.lastTrade || Date.parse(row.lastTrade) < Date.parse(last.lastTrade))) continue;
        if (last && JSON.stringify(last) === JSON.stringify(row)) continue;
        changed[row.symbol] = row;
      }
      attempts = 0;
      if (!entry.disconnected && !Object.keys(changed).length) return;
      entry.disconnected = false;
      entry.latest = { ...entry.latest, ...changed };
      entry.listeners.forEach(update => update(changed, false));
    };
    source.onerror = () => {
      source.close();
      entry.disconnected = true;
      entry.listeners.forEach(update => update({}, true));
      retry = setTimeout(connect, Math.min(30000, 1000 * 2 ** attempts++));
    };
  }
  connect();
  return entry;
}

function listen(url: string, listener: Listener) {
  const entry = streams.get(url) ?? openStream(url);
  streams.set(url, entry);
  entry.listeners.add(listener);
  if (entry.disconnected || Object.keys(entry.latest).length) listener(entry.latest, entry.disconnected);
  return () => {
    entry.listeners.delete(listener);
    if (!entry.listeners.size) {
      entry.stop();
      streams.delete(url);
    }
  };
}

export function useUsPrices(symbols: string[], priority: number, interval = '1m', extended = false) {
  const key = [...new Set(symbols)].sort().join(',');
  const scope = [key, priority, interval, extended].join('/');
  const [state, setState] = useState<{ scope: string; prices: Prices; disconnected: boolean }>({
    scope, prices: {}, disconnected: false,
  });
  useEffect(() => {
    if (!key || typeof EventSource === 'undefined') return;
    const rows = key.split(',');
    const dispose: (() => void)[] = [];
    for (let i = 0; i < rows.length; i += 100) {
      const params = new URLSearchParams({ symbols: rows.slice(i, i + 100).join(','), priority: String(priority),
        interval, extended: String(extended) });
      dispose.push(listen(`${usApi}/stream?${params}`, (prices, disconnected) =>
        setState(previous => ({ scope, prices: { ...(previous.scope === scope ? previous.prices : {}), ...prices }, disconnected }))));
    }
    return () => dispose.forEach(stop => stop());
  }, [scope, key, priority, interval, extended]);
  return scope === state.scope ? state : { prices: {} as Prices, disconnected: false };
}

export async function usSearch(q: string, signal: AbortSignal): Promise<UsInstrument[]> {
  const response = await fetch(`${usApi}/instruments/search?${new URLSearchParams({ q })}`, { signal });
  if (!response.ok) throw new Error('US instruments unavailable');
  return response.json();
}

export function withMinute(bars: NiftyCandle[], minute?: NiftyCandle | null) {
  const last = bars.at(-1);
  if (!minute || (last && last.start > minute.start)) return bars;
  if (!last || last.start < minute.start) return [...bars, minute];
  return [...bars.slice(0, -1), { ...minute, open: last.open, high: Math.max(last.high, minute.high),
    low: Math.min(last.low, minute.low), volume: (last.volume ?? 0) + (minute.volume ?? 0) }];
}

export function useUsChart(symbol: string | undefined, interval: NiftyTimeframe) {
  const [zone, setZone] = useRememberedChoice('marketPulse:usTimeZone:v1', ['Asia/Kolkata', 'America/New_York', 'UTC'] as const, 'Asia/Kolkata');
  const [extended, setExtended] = useState(false);
  const [adjusted, setAdjusted] = useState(false);
  const [revision, setRevision] = useState(0);
  const { prices, disconnected } = useUsPrices(symbol && !adjusted ? [symbol] : [], 0, interval, extended);
  const quote = symbol && !adjusted ? prices[symbol] : undefined;
  const key = [symbol, interval, extended, adjusted].join('/');
  const [history, setHistory] = useState<History & { key: string }>();
  const [failed, setFailed] = useState(false);
  const older = useRef<() => void>(() => {});
  const update = useRef<() => void>(() => {});
  useEffect(() => {
    if (!symbol) return;
    const controller = new AbortController();
    const minutes = indexIntervals[interval];
    const day = 86_400_000;
    const span = (minutes < 5 ? 7 : minutes < 1440 ? 28 : 730) * day;
    const floor = Date.now() - (minutes < 5 ? 90 : minutes < 1440 ? 365 : 3652) * day;
    let oldest = Date.now();
    let busy = false;
    let pending = false;
    const timers = new Set<ReturnType<typeof setTimeout>>();
    const waiting = new Set<number>();
    const bars = new Map<number, NiftyCandle>();
    async function load(to: number, back: boolean) {
      if (controller.signal.aborted) return;
      if (busy) { if (!back) pending = true; else waiting.add(to); return; }
      if (to <= floor) return;
      busy = true;
      const from = Math.max(floor, to - span);
      const params = new URLSearchParams({ from: new Date(from).toISOString(), to: new Date(to).toISOString(),
        interval, extended: String(extended), adjustment: adjusted ? 'split' : 'raw' });
      try {
        const result = await fetch(`${usApi}/stocks/${symbol}/history?${params}`, { signal: controller.signal });
        if (!result.ok) throw new Error();
        const data: History = await result.json();
        if (controller.signal.aborted) return;
        for (const bar of data.candles) if (!back || !bars.has(bar.start)) bars.set(bar.start, bar);
        oldest = Math.min(oldest, from);
        setHistory({ ...data, key, candles: [...bars.values()].sort((a, b) => a.start - b.start) });
        setFailed(false);
        if (data.syncStatus === 'SYNCING') {
          const timer = setTimeout(() => {
            timers.delete(timer);
            void load(to, back);
          }, 2500);
          timers.add(timer);
        }
      } catch {
        if (!controller.signal.aborted) setFailed(true);
      } finally {
        busy = false;
        if (waiting.size) {
          const next = [...waiting][0];
          waiting.delete(next);
          void load(next, true);
        } else if (pending && !controller.signal.aborted) { pending = false; void load(Date.now(), false); }
      }
    }
    older.current = () => { if (!busy && !timers.size) void load(oldest, true); };
    update.current = () => void load(Date.now(), false);
    update.current();
    return () => { controller.abort(); timers.forEach(timer => clearTimeout(timer)); };
  }, [symbol, key, interval, extended, adjusted, revision]);
  useEffect(() => { if (quote?.revision) update.current(); }, [quote?.revision]);
  const loadOlder = useCallback(() => older.current(), []);
  const active = history?.key === key ? history : undefined;
  const candles = useMemo(() => withMinute(active?.candles ?? [], quote?.candle), [active, quote?.candle]);
  return symbol ? { candles, quote, zone, setZone, disconnected, extended, setExtended, adjusted, setAdjusted, loadOlder,
    feed: active?.feed ?? quote?.feed, status: active?.syncStatus, loading: !active && !failed,
    failed, retry: () => setRevision(v => v + 1) } : undefined;
}
