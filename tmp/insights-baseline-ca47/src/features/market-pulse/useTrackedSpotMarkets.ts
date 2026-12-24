import { useEffect, useState } from 'react';
import type { SpotMarket, SpotMarketDataService } from './spotMarketDataService';
import type { SpotMarketSnapshot, SpotPrice } from './spotMarketSnapshot';
import { spotQuoteStatus } from './quoteFreshness';

export function useTrackedSpotMarkets<T extends SpotMarket>(service: SpotMarketDataService<T>, refresh: number) {
  const [markets, setMarkets] = useState<T[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [snapshots, setSnapshots] = useState<Partial<Record<string, { snapshot: SpotMarketSnapshot; lastQuote: SpotPrice | null }>>>({});
  const [failed, setFailed] = useState(false);
  const [timedOut, setTimedOut] = useState(false);
  const [streaming, setStreaming] = useState<ReadonlySet<string>>(new Set());
  const [now, setNow] = useState(Date.now);

  useEffect(() => {
    let stopped = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let stopAttempt = () => {};
    const connect = () => {
      const controller = new AbortController();
      let close = () => {};
      let firstQuotes: ReturnType<typeof setTimeout> | undefined;
      stopAttempt = () => {
        controller.abort();
        clearTimeout(firstQuotes);
        close();
      };
      const fail = () => {
        if (controller.signal.aborted) return;
        stopAttempt();
        setFailed(true);
        setStreaming(new Set());
        retry = setTimeout(connect, 5_000);
      };
      void service.loadMarkets(AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)])).then((catalog) => {
        if (stopped || controller.signal.aborted) return;
        setMarkets(catalog);
        setLoaded(true);
        setFailed(false);
        setTimedOut(false);
        if (!catalog.length) return;
        const allowed = new Map(catalog.map((market) => [market.pair, market.quoteCurrency]));
        const revisions = new Map<string, number>();
        close = service.subscribe((snapshot) => {
          const { pair, quoteCurrency, revision } = snapshot;
          if (controller.signal.aborted || !pair || allowed.get(pair) !== quoteCurrency
            || revision <= (revisions.get(pair) ?? -1)) return;
          revisions.set(pair, revision);
          if (revisions.size === allowed.size) {
            clearTimeout(firstQuotes);
            setTimedOut(false);
          }
          setStreaming((previous) => previous.has(pair) ? previous : new Set([...previous, pair]));
          setNow(Date.now());
          setSnapshots((previous) => {
            const old = previous[pair]?.lastQuote;
            const next = snapshot.quote;
            const replace = next && (!old || next.timestamp > old.timestamp
              || (next.timestamp === old.timestamp && (next.origin === 'SOCKET' || old.origin === 'REST')));
            return { ...previous, [pair]: { snapshot, lastQuote: replace ? next : old ?? null } };
          });
        }, fail);
        if (controller.signal.aborted) close();
        else if (revisions.size < allowed.size) {
          firstQuotes = setTimeout(() => {
            if (!controller.signal.aborted) setTimedOut(true);
          }, 10_000);
        }
      }, fail);
    };

    connect();
    const clock = setInterval(() => setNow(Date.now()), 2_000);
    return () => {
      stopped = true;
      stopAttempt();
      clearTimeout(retry);
      clearInterval(clock);
    };
  }, [service, refresh]);

  const rows = markets.map((market) => {
    const current = snapshots[market.pair];
    const snapshot = current?.snapshot;
    const quote = snapshot?.quoteCurrency === market.quoteCurrency ? current?.lastQuote ?? null : null;
    const connected = Boolean(snapshot?.connected && streaming.has(market.pair));
    const status = quote && !snapshot?.quote ? 'Stale'
      : spotQuoteStatus(quote, now, snapshot?.freshnessMs ?? 0, connected, failed || !connected);
    return { ...market, quote, status, loading: !snapshot && !failed && !timedOut } as const;
  });
  return { rows, failed: failed || timedOut, loading: !loaded && !failed, now };
}
