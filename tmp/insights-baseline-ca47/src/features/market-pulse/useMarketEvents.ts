import { useEffect, useState } from 'react';
import { marketEventsPath, type MarketEventsDataService, type MarketEventsQuery, type MarketEventsResponse } from './marketEventsDataService';

export interface MarketEventsState {
  data: MarketEventsResponse | null;
  status: 'loading' | 'ready' | 'unavailable';
}

const cacheLifetime = 60_000;
const cacheLimit = 24;
type CacheEntry = { data: MarketEventsResponse; loadedAt: number; revision: number };
const rangeCache = new WeakMap<MarketEventsDataService, Map<string, CacheEntry>>();

export function useMarketEvents(service: MarketEventsDataService, revision: number, query: MarketEventsQuery): MarketEventsState {
  const key = marketEventsPath(query);
  const [result, setResult] = useState<(MarketEventsState & { key: string; revision: number; service: MarketEventsDataService }) | null>(null);
  const cached = rangeCache.get(service)?.get(key);
  const sameQuery = result?.key === key && result.service === service;
  const current = sameQuery && result.revision === revision;
  const useCached = !sameQuery && cached?.revision === revision && Date.now() - cached.loadedAt < cacheLifetime;

  useEffect(() => {
    if (useCached || current) return;
    const controller = new AbortController();
    const { signal } = controller;
    service.loadEvents(query, signal).then((data) => {
      if (signal.aborted) return;
      if ('from' in query) {
        const cache = rangeCache.get(service) ?? new Map<string, CacheEntry>();
        cache.delete(key);
        cache.set(key, { data, loadedAt: Date.now(), revision });
        const oldest = cache.keys().next();
        if (cache.size > cacheLimit && !oldest.done) cache.delete(oldest.value);
        rangeCache.set(service, cache);
      }
      setResult({ data, status: 'ready', key, revision, service });
    }).catch(() => {
      if (!signal.aborted) {
        setResult((previous) => ({
          data: (previous?.key === key && previous.service === service ? previous.data : null) ?? cached?.data ?? null,
          status: 'unavailable', key, revision, service,
        }));
      }
    });
    return () => controller.abort();
  }, [service, revision, query, key, cached, current, useCached]);

  return {
    data: (sameQuery ? result.data : null) ?? cached?.data ?? null,
    status: current ? result.status : useCached ? 'ready' : 'loading',
  };
}
