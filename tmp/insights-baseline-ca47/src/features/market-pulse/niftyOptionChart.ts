import { useEffect, useMemo, useState } from 'react';
import { sharedFetch } from '@/lib/requestCache';
import { parseBars, useMarketResource, type IndexBar } from './indexDataService';
import { aggregateSession } from './indexModel';
import type { NiftyTimeframe } from './indicators/niftyCandles';
import { istDate, nseCashClose, nseCashOpen } from './marketFormat';
import { number, object } from './spotMarketTransport';
import { subscribeOptionPrices } from './useIndexOptionPrices';

export interface NiftyOption {
  provider: 'upstox';
  key: string;
  expiry: string;
  strike: number;
  side: 'call' | 'put';
}

export const optionIntervals: NiftyTimeframe[] = ['1m', '5m', '15m', '30m'];
const emptyBars: IndexBar[] = [];
type LiveBar = IndexBar & { observed: number };
type Live = { key: string; status: string; time: number; seen: number; bars: Map<number, LiveBar> };

async function loadHistory(path: string, signal: AbortSignal) {
  const since = Date.now();
  const response = await sharedFetch(path, { cache: 'no-store', signal }, { ttlMs: 0 });
  signal.throwIfAborted();
  if (!response.ok) throw new Error('Option history unavailable');
  const { status, candles } = object(await response.json());
  if (status !== 'AVAILABLE' && status !== 'PLUS_REQUIRED' && status !== 'EXPIRED_UNAVAILABLE') throw new Error('Invalid option history');
  return { status, since, bars: parseBars(candles) };
}

export function mergeOptionBars(history: IndexBar[], live: ReadonlyMap<number, LiveBar> | undefined, since: number, now: number) {
  const merged = new Map(history.map((bar) => [bar.start, bar]));
  for (const [start, bar] of live ?? []) {
    const previous = merged.get(start);
    if (!previous) merged.set(start, bar);
    else if ((bar.observed >= since && start + 60_000 > since) || start + 60_000 > now) merged.set(start, {
      ...previous, high: Math.max(previous.high, bar.high), low: Math.min(previous.low, bar.low), close: bar.close,
      provisional: true,
    });
  }
  return [...merged.values()].sort((a, b) => a.start - b.start);
}

export function useNiftyOptionChart(option: NiftyOption | undefined, timeframe: NiftyTimeframe, now: number) {
  const today = istDate.format(now);
  const { key, expiry } = option ?? {};
  const expired = !!expiry && now >= nseCashClose(expiry);
  const through = expiry && expiry < today ? expiry : today;
  const from = new Date(Date.parse(through) - 7 * 86_400_000).toISOString().slice(0, 10);
  const identity = key && expiry ? `upstox:${key}:${expiry}` : null;
  const query = key && expiry && new URLSearchParams({ contract: key, expiry, from, through });
  const history = useMarketResource(query ? `/api/v1/market/upstox/indices/nifty-50/option-candles?${query}` : null,
    loadHistory, expired ? undefined : 60_000);
  const [live, setLive] = useState<Live>();
  useEffect(() => {
    if (!identity || !key || !expiry || expired) return;
    const open = nseCashOpen(today);
    const close = nseCashClose(today);
    let closed = false;
    const update = (status: string, trade?: { price: number; time: number }) => {
      if (closed) return;
      const seen = Date.now();
      setLive((state) => {
        const current = state?.key === identity ? state : undefined;
        let bars = current?.bars ?? new Map<number, LiveBar>();
        let time = current?.time ?? 0;
        if (trade && trade.time >= time) {
          const start = Math.floor(trade.time / 60_000) * 60_000;
          const previous = bars.get(start);
          if (trade.time > time || trade.price !== previous?.close) {
            bars = new Map(time < open
              ? [...bars].filter(([minute]) => minute >= nseCashOpen(from)) : bars);
            bars.set(start, { start, open: previous?.open ?? trade.price, high: Math.max(previous?.high ?? trade.price, trade.price),
              low: Math.min(previous?.low ?? trade.price, trade.price), close: trade.price, observed: seen, provisional: true });
            time = trade.time;
          }
        }
        return { key: identity, status, time, bars, seen };
      });
    };
    const unsubscribe = subscribeOptionPrices('nifty-50', expiry, {
      batch(data) {
        const event = object(data);
        if (event.expiry !== expiry || typeof event.status !== 'string') return;
        const value = event.status === 'STREAMING' && Array.isArray(event.prices)
          ? event.prices.map(object).find((entry) => entry.key === key) : undefined;
        const price = number(value?.ltp), time = number(value?.timestamp);
        const valid = price !== null && price > 0 && time !== null && time >= open && time < close;
        update(event.status, valid ? { price, time } : undefined);
      },
      error: () => update('RECONNECTING'),
    });
    return () => { closed = true; unsubscribe(); };
  }, [identity, key, expiry, expired, today, from]);

  const current = live?.key === identity ? live : undefined;
  const series = useMemo(() => {
    const past = history.value?.bars ?? emptyBars;
    const minutes = mergeOptionBars(past, current?.bars, history.value?.since ?? Infinity, now);
    const sessions = new Map<string, IndexBar[]>();
    for (const bar of minutes) {
      const date = istDate.format(bar.start);
      if (date < from || date > through) continue;
      const session = sessions.get(date) ?? [];
      session.push({ ...bar, provisional: bar.start + 60_000 > now || bar.provisional });
      sessions.set(date, session);
    }
    return Array.from(sessions, ([session, bars]) => aggregateSession(bars, timeframe, nseCashOpen(session))
      .map((bar) => ({ ...bar, session, completed: !bar.provisional }))).flat();
  }, [history.value, current?.bars, now, from, through, timeframe]);
  const historyMessage = history.value?.status === 'PLUS_REQUIRED' ? 'Expired option history requires Upstox Plus.'
    : history.value?.status === 'EXPIRED_UNAVAILABLE' ? 'Upstox has no archived history for this contract.' : undefined;
  const streaming = current?.status === 'STREAMING' && now - current.seen < 35_000;
  return { contract: option, lastTrade: current?.time, streaming, candles: series, expired, loading: history.loading, failed: history.failed, retry: history.retry, historyMessage,
    liveMessage: expired ? 'Expired' : streaming ? 'Live candles use Upstox price snapshots.' : current?.status === 'RECONNECTING'
      ? 'Upstox live prices reconnecting.' : 'Upstox live prices unavailable.' };
}
