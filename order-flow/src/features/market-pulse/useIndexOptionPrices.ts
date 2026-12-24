import { useEffect, useMemo, useState } from 'react';
import { quoteTimestamp } from './quoteFreshness';
import { number, object, subscribeSpot } from './spotMarketTransport';

type ChainStatus = 'SNAPSHOT' | 'RECONNECTING' | 'STREAMING';
interface OptionPrice {
  key: string; ltp: number | null; timestamp: number | null;
  oi: number | null; oiTimestamp: number | null; revision: number;
}
interface Subscription { underlying?: string; expiry?: string }
interface PriceStream {
  subscription: Subscription;
  generation: number;
  status: ChainStatus;
  receivedAt: number;
  prices: ReadonlyMap<string, OptionPrice>;
}

const emptyPrices: PriceStream['prices'] = new Map();

type Listener = { batch: (data: unknown) => void; error: () => void };
const connections = new Map<string, { listeners: Set<Listener>; close: () => void }>();

export function subscribeOptionPrices(underlying: string, expiry: string, listener: Listener) {
  const path = `/api/v1/market/upstox/indices/${encodeURIComponent(underlying)}/chain/stream?expiry=${encodeURIComponent(expiry)}`;
  let connection = connections.get(path);
  if (!connection) {
    const listeners = new Set<Listener>();
    const close = subscribeSpot(path, { 'chain-prices': (data) => listeners.forEach((item) => item.batch(data)) },
      () => listeners.forEach((item) => item.error()));
    connection = { listeners, close };
    connections.set(path, connection);
  }
  const { listeners, close } = connection;
  listeners.add(listener);
  return () => {
    if (listeners.delete(listener) && listeners.size === 0) {
      close();
      connections.delete(path);
    }
  };
}

export function useIndexOptionPrices(underlying: string | undefined, expiry: string | undefined, now: number) {
  const [state, setState] = useState<PriceStream>();
  const subscription = useMemo<Subscription>(() => ({ underlying, expiry }), [underlying, expiry]);

  useEffect(() => {
    const { underlying, expiry } = subscription;
    if (!underlying || !expiry) return;
    let closed = false;
    const unsubscribe = subscribeOptionPrices(underlying, expiry, {
      batch: (data) => {
        const { expiry: eventExpiry, generation, status, prices } = object(data);
        if (closed || eventExpiry !== expiry || typeof generation !== 'number' || !Number.isSafeInteger(generation)
          || (status !== 'SNAPSHOT' && status !== 'RECONNECTING' && status !== 'STREAMING') || !Array.isArray(prices)) return;
        const receivedAt = Date.now();
        setState((previous) => {
          const current = previous?.subscription === subscription ? previous : undefined;
          if (current && generation < current.generation) return previous;
          const next = new Map(generation === current?.generation && status === 'STREAMING' ? current.prices : []);
          if (status === 'STREAMING') {
            for (const value of prices) {
              const { key, revision, ltp, timestamp, oi, oiTimestamp } = object(value);
              const price = number(ltp);
              const tradeTime = quoteTimestamp(number(timestamp));
              const interest = number(oi);
              const interestTime = quoteTimestamp(number(oiTimestamp));
              const hasPrice = price !== null && price > 0 && tradeTime !== null;
              const hasOi = interest !== null && interest >= 0 && interestTime !== null;
              if (typeof key !== 'string' || !/^NSE_FO\|\d+$/.test(key) || typeof revision !== 'number'
                || !Number.isSafeInteger(revision) || (!hasPrice && !hasOi)) continue;
              if (revision > (next.get(key)?.revision ?? -1)) next.set(key, {
                key, revision, ltp: hasPrice ? price : null, timestamp: hasPrice ? tradeTime : null,
                oi: hasOi ? interest : null, oiTimestamp: hasOi ? interestTime : null,
              });
            }
          }
          return { subscription, generation, status, receivedAt, prices: next };
        });
      },
      error: () => {
        if (closed) return;
        const receivedAt = Date.now();
        setState((previous) => previous?.subscription === subscription
          ? { subscription, generation: -1, status: 'RECONNECTING', receivedAt, prices: emptyPrices } : previous);
      },
    });
    return () => {
      closed = true;
      unsubscribe();
    };
  }, [subscription]);

  const stream = state?.subscription === subscription ? state : undefined;
  const timedOut = stream?.status === 'STREAMING' && now - stream.receivedAt >= 35_000;
  return {
    reconnecting: timedOut || stream?.status === 'RECONNECTING',
    prices: !timedOut && stream?.status === 'STREAMING' ? stream.prices : emptyPrices,
  };
}
