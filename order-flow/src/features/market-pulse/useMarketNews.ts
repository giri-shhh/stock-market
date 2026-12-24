import { useEffect, useState } from 'react';
import type { MarketNewsDataService, MarketNewsEdition } from './marketNewsDataService';

export interface MarketNewsState extends MarketNewsEdition {
  status: 'loading' | 'ready' | 'unavailable';
}

export function useMarketNews(service: MarketNewsDataService, revision: number, size?: number) {
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<MarketNewsState & { attempt: number }>({ articles: [], status: 'loading', attempt: 0 });

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const load = service.loadEdition?.(signal, size) ?? service.loadTopNews(signal, size).then((articles) => ({ articles }));
    load.then((edition) => {
      if (!signal.aborted) setState({ ...edition, status: 'ready', attempt });
    }).catch(() => {
      if (!signal.aborted) setState((previous) => ({ ...previous, status: 'unavailable', attempt }));
    });
    return () => controller.abort();
  }, [service, revision, size, attempt]);

  const status = state.attempt !== attempt && !state.articles.length ? 'loading' : state.status;
  return { ...state, status, retry: () => setAttempt((value) => value + 1) };
}
