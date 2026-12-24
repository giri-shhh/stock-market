import { useEffect, useState } from 'react';
import { defaultCryptoAssets, type CryptoDataService, type CryptoQuote } from './cryptoDataService';
import { isFreshQuote, type QuoteStatus } from './quoteFreshness';

const refreshMs = 60_000;
const freshnessMs = 180_000;
const requestTimeoutMs = 10_000;

export function useCryptoMarket(service: CryptoDataService, revision: number) {
  const [assets, setAssets] = useState(defaultCryptoAssets);
  const [quotes, setQuotes] = useState(() => new Map<string, { quote: CryptoQuote; confirmed: boolean }>());
  const [loaded, setLoaded] = useState(false);
  const [now, setNow] = useState(Date.now);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const deadline = () => AbortSignal.any([signal, AbortSignal.timeout(requestTimeoutMs)]);
    let timer: ReturnType<typeof setTimeout>;

    async function load(tracked: string[]) {
      let prices: Map<string, CryptoQuote>;
      try {
        prices = await service.loadQuotes(tracked, deadline());
      } catch {
        prices = new Map();
      }
      if (signal.aborted) return;
      setQuotes((previous) => {
        const next = new Map<string, { quote: CryptoQuote; confirmed: boolean }>();
        for (const asset of tracked) {
          const price = prices.get(asset);
          const last = previous.get(asset)?.quote;
          if (price && (!last || price.timestamp >= last.timestamp)) next.set(asset, { quote: price, confirmed: true });
          else if (last) next.set(asset, { quote: last, confirmed: false });
        }
        return next;
      });
      setNow(Date.now());
      setLoaded(true);
      timer = setTimeout(() => void load(tracked), refreshMs);
    }

    void service.loadAssets(deadline()).catch(() => []).then((catalog) => {
      if (signal.aborted) return;
      const tracked = catalog.length ? catalog : defaultCryptoAssets;
      setAssets(tracked);
      void load(tracked);
    });
    const clock = setInterval(() => setNow(Date.now()), 2_000);
    return () => {
      controller.abort();
      clearTimeout(timer);
      clearInterval(clock);
    };
  }, [service, revision]);

  const rows = assets.map((asset) => {
    const current = quotes.get(asset);
    const status: QuoteStatus = !current ? 'Unavailable'
      : current.confirmed && isFreshQuote(current.quote.timestamp, now, freshnessMs) ? 'Snapshot' : 'Stale';
    return { asset, quote: current?.quote, status, loading: !loaded, confirmed: current?.confirmed };
  });
  return { rows, failed: loaded && rows.some(({ confirmed }) => !confirmed), now };
}
