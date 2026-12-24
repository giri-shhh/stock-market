import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { newerBrentQuote, type BrentQuote } from './brentDataService';
import { isFreshQuote, quoteTimestamp, upstoxClockSkewMs, type QuoteStatus } from './quoteFreshness';
import type { UpstoxDataService, UpstoxHistory, UpstoxQuote, UpstoxSnapshot } from './upstoxDataService';


const instruments = [
  { id: 'nifty-50', label: 'Nifty 50', group: 'indian' },
  { id: 'bank-nifty', label: 'Bank Nifty', group: 'indian' },
  { id: 'sensex', label: 'Sensex', group: 'indian' },
  { id: 'india-vix', label: 'India VIX', group: 'indian' },
  { id: 'nifty-midcap-100', label: 'Nifty Midcap 100', group: 'indian' },
  { id: 'nifty-smallcap-100', label: 'Nifty Smallcap 100', group: 'indian' },
  { id: 'nifty-next-50', label: 'Nifty Next 50', group: 'indian' },
  { id: 'nifty-500-value-50', label: 'Nifty 500V', group: 'indian' },
  { id: 'nifty-it', label: 'Nifty IT', group: 'indian' },
  { id: 'nifty-fmcg', label: 'Nifty FMCG', group: 'indian' },
  { id: 'nifty-pharma', label: 'Nifty Pharma', group: 'indian' },
  { id: 'nifty-metal', label: 'Nifty Metal', group: 'indian' },
  { id: 'nifty-oil-and-gas', label: 'Nifty Oil & Gas', group: 'indian' },
  { id: 'nifty-auto', label: 'Nifty Auto', group: 'indian' },
  { id: 'fin-nifty', label: 'Fin Nifty', group: 'indian' },
  { id: 'reliance', label: 'RELIANCE', name: 'Reliance Industries', group: 'indian-stocks' },
  { id: 'hdfcbank', label: 'HDFCBANK', name: 'HDFC Bank', group: 'indian-stocks' },
  { id: 'bhartiartl', label: 'BHARTIARTL', name: 'Bharti Airtel', group: 'indian-stocks' },
  { id: 'tcs', label: 'TCS', name: 'Tata Consultancy Services', group: 'indian-stocks' },
  { id: 'icicibank', label: 'ICICIBANK', name: 'ICICI Bank', group: 'indian-stocks' },
  { id: 'infy', label: 'INFY', name: 'Infosys', group: 'indian-stocks' },
  { id: 'sbin', label: 'SBIN', name: 'State Bank of India', group: 'indian-stocks' },
  { id: 'lt', label: 'LT', name: 'Larsen & Toubro', group: 'indian-stocks' },
  { id: 'itc', label: 'ITC', name: 'ITC', group: 'indian-stocks' },
  { id: 'spx', label: 'S&P', group: 'global' },
  { id: 'ndx', label: 'US Tech 100', group: 'global' },
  { id: 'ftse', label: 'FTSE 100', group: 'global' },
  { id: 'dax', label: 'DAX', group: 'global' },
  { id: 'nikkei-225', label: 'Nikkei 225', group: 'global' },
  { id: 'gift-nifty', label: 'GIFT Nifty', group: 'global' },
  { id: 'usd-inr', label: 'USD/INR', group: 'forex' },
  { id: 'wti', label: 'Oil (WTI)', group: 'crude' },
  { id: 'gold', label: 'Gold · MCX', group: 'commodities' },
  { id: 'silver', label: 'Silver · MCX', group: 'commodities' },
  { id: 'copper', label: 'Copper · MCX', group: 'commodities' },
] as const;
export type UpstoxRow = (typeof instruments[number] | { id: string; label: string; group: 'indian' | 'global' })
  & { quote?: UpstoxQuote; status: QuoteStatus };
export const upstoxIndexList = instruments.filter((row) => row.group === 'indian' || row.group === 'global');
const emptyHistory: UpstoxHistory = { session: null, candles: [] };
const emptyQuotes: readonly UpstoxQuote[] = [];

type VersionedQuote = UpstoxQuote & { revision: number };
export type MarketSnapshot = Omit<UpstoxSnapshot, 'quotes'> & { quotes: VersionedQuote[] };

export function mergeUpstoxQuotes(previous: MarketSnapshot | null, next: UpstoxSnapshot, partial: boolean): MarketSnapshot {
  const latest = !previous || previous.revision <= next.revision;
  const byId = new Map(previous?.quotes.map((row) => [row.id, row]));
  let changed = latest && previous?.revision !== next.revision;
  if (!partial && latest && byId.size > next.quotes.length) {
    const configured = new Set(next.quotes.map((row) => row.id));
    for (const id of byId.keys()) {
      if (!configured.has(id)) changed = byId.delete(id) || changed;
    }
  }
  for (const row of next.quotes) {
    const last = byId.get(row.id);
    if (last && last.revision >= next.revision) continue;
    const sameContract = last?.instrumentKey === row.instrumentKey && last?.expiry === row.expiry;
    const keepValue = sameContract && last?.value != null
      && (row.value == null || (quoteTimestamp(last.timestamp) ?? 0) > (quoteTimestamp(row.timestamp) ?? 0));
    byId.set(row.id, {
      ...(keepValue ? { ...last, marketState: row.marketState, freshness: row.value == null ? 'STALE' : last.freshness } : row),
      revision: next.revision,
    });
    changed = true;
  }
  if (!changed && previous) return previous;
  return { ...(latest ? next : previous!), quotes: [...byId.values()] };
}

export function mergeUpstoxCandles(previous: UpstoxHistory, next: UpstoxHistory): UpstoxHistory {
  if (!next.session || next.candles.length === 0 || (previous.session && previous.session > next.session)) return previous;
  const bars = new Map((previous.session === next.session ? previous.candles : []).map((bar) => [bar.start, bar]));
  let changed = false;
  for (const candle of next.candles) {
    const stored = bars.get(candle.start);
    if (candle.revision > (stored?.revision ?? -1) && !(stored && !stored.provisional && candle.provisional)) {
      bars.set(candle.start, candle);
      changed = true;
    }
  }
  const previousClose = next.previousClose ?? (previous.session === next.session ? previous.previousClose : undefined);
  const cachedWarmup = previous.session === next.session ? previous.warmupCandles : undefined;
  const warmupCandles = cachedWarmup ?? next.warmupCandles;
  if (!changed && previousClose === previous.previousClose && warmupCandles === cachedWarmup) return previous;
  const candles = changed ? [...bars.values()].sort((a, b) => a.start - b.start) : previous.candles;
  return { session: next.session, candles, previousClose, firstCandleStart: candles[0].start,
    lastCandleStart: candles[candles.length - 1].start, warmupCandles };
}

export function upstoxStatus(snapshot: UpstoxSnapshot | null, quote: UpstoxQuote | undefined,
  now: number, streamFailed: boolean): QuoteStatus {
  if (!snapshot || quote?.value == null) return 'Unavailable';
  if (quote.marketState === 'CLOSED') return 'Market closed';
  if (quote.freshness === 'DELAYED') return 'Delayed';
  if (!isFreshQuote(quote.timestamp, now, quote.freshnessMs ?? snapshot.freshnessMs, upstoxClockSkewMs)) return 'Stale';
  if (quote.delivery === 'STREAM' && (streamFailed || snapshot.connection === 'RECONNECTING')) return 'Reconnecting';
  if (quote.freshness === 'STALE' || quote.freshness === 'UNAVAILABLE') return 'Stale';
  if (quote.delivery === 'SNAPSHOT') return 'Snapshot';
  return quote.delivery === 'STREAM' && snapshot.connection === 'CONNECTED' ? 'Live' : 'Stale';
}

type ChartInstrument = 'nifty-50' | 'usd-inr';

function useChartFeed(service: UpstoxDataService, chart: ChartInstrument | null, refresh: number) {
  const [panel, setPanel] = useState<{ history: UpstoxHistory; failed?: boolean }>();
  const feed = useRef<{ accept: (history: UpstoxHistory) => void; refresh: () => void;
    retry: () => void; warmup: (session: string) => void }>(undefined);
  const loadWarmup = useCallback((session: string) => feed.current?.warmup(session), []);

  useLayoutEffect(() => {
    if (!chart) return;
    const loadHistory = chart === 'nifty-50' ? service.loadHistory : service.loadUsdInrHistory;
    const lifetime = new AbortController();
    let request: AbortController | undefined;
    let warmup: AbortController | undefined;
    let warmupSession: string | undefined;
    let warmupLoaded = false;
    const accept = (next: UpstoxHistory) => {
      if (!lifetime.signal.aborted) setPanel((current) => ({
        history: mergeUpstoxCandles(current?.history ?? emptyHistory, next) }));
    };
    const read = async (controller: AbortController, includeWarmup = false) => {
      const signal = AbortSignal.any([lifetime.signal, controller.signal, AbortSignal.timeout(10_000)]);
      const next = await loadHistory?.call(service, signal, includeWarmup);
      signal.throwIfAborted();
      return next ?? emptyHistory;
    };
    const refreshWarmup = () => {
      if (chart !== 'nifty-50' || !warmupSession || warmupLoaded || warmup) return;
      const controller = new AbortController();
      warmup = controller;
      void read(controller, true).then((next) => {
        if (controller.signal.aborted) return;
        warmupLoaded = next.session === warmupSession && next.warmupCandles !== undefined;
        accept(next);
      }, () => {}).finally(() => { if (warmup === controller) warmup = undefined; });
    };
    const refresh = () => {
      request?.abort();
      const controller = new AbortController();
      request = controller;
      void read(controller).then((next) => {
        if (!controller.signal.aborted) accept(next);
      }, () => {
        if (!lifetime.signal.aborted && !controller.signal.aborted) setPanel((current) => ({
          failed: true, history: current?.history ?? emptyHistory }));
      });
      refreshWarmup();
    };
    feed.current = { accept, refresh, retry: () => {
      setPanel((previous) => previous?.failed && !previous.history.candles.length ? undefined : previous);
      refresh();
    }, warmup: (session) => {
      if (session === warmupSession) return;
      warmup?.abort();
      warmup = undefined;
      warmupSession = session;
      warmupLoaded = false;
      refreshWarmup();
    } };
    refresh();
    return () => {
      feed.current = undefined;
      lifetime.abort();
      request?.abort();
      warmup?.abort();
    };
  }, [chart, service, refresh]);

  return { feed, history: chart ? panel?.history ?? emptyHistory : emptyHistory,
    historyLoaded: !!chart && panel !== undefined, historyFailed: !!chart && (panel?.failed ?? false),
    retryHistory: () => feed.current?.retry(), loadWarmup };
}

export function useUpstoxMarket(service: UpstoxDataService, refresh: number, now: number,
  view: 'dashboard' | 'indices' | 'quotes' = 'dashboard',
  chart: ChartInstrument | null = view === 'quotes' ? null : 'nifty-50',
  additionalCharts: readonly string[] = [], { streaming = true, enabled = true } = {}) {
  const dashboard = view === 'dashboard';
  const [snapshot, setSnapshot] = useState<MarketSnapshot | null>(null);
  const [quotesLoaded, setQuotesLoaded] = useState(false);
  const [wtiHistory, setWtiHistory] = useState<UpstoxHistory>(emptyHistory);
  const [wtiState, setWtiState] = useState<'loaded' | 'failed'>();
  const [streamFailed, setStreamFailed] = useState(false);
  const [quotesFailed, setQuotesFailed] = useState(false);
  const [brentQuote, setBrentQuote] = useState<BrentQuote>();
  const [streamEpoch, setStreamEpoch] = useState(0);
  const retry = useRef<(kind: 'quotes' | 'wti') => void>(() => {});
  const { feed: niftyFeed, ...niftyChart } = useChartFeed(service,
    chart === 'nifty-50' || additionalCharts.includes('nifty-50') ? 'nifty-50' : null, refresh);
  const { feed: usdInrFeed, ...usdInrChart } = useChartFeed(service,
    chart === 'usd-inr' || additionalCharts.includes('usd-inr') ? 'usd-inr' : null, refresh);

  useEffect(() => {
    if (!enabled) return;
    const lifetime = new AbortController();
    const requests = new Map<string, AbortController>();
    let refreshTimer: ReturnType<typeof setInterval> | undefined;
    let streamDown = false;
    const acceptQuotes = (next: UpstoxSnapshot, partial = false) => {
      if (lifetime.signal.aborted) return;
      setSnapshot((previous) => mergeUpstoxQuotes(previous, next, partial));
      if (!partial || !dashboard) setQuotesLoaded(true);
      if (!partial) setQuotesFailed(false);
    };
    const acceptWtiHistory = (next: UpstoxHistory) => {
      if (!lifetime.signal.aborted) {
        setWtiHistory((previous) => mergeUpstoxCandles(previous, next));
        setWtiState('loaded');
      }
    };
    const load = <T,>(kind: string, request: (signal: AbortSignal) => Promise<T>,
      accept: (value: T) => void, fail?: () => void) => {
      requests.get(kind)?.abort();
      const controller = new AbortController();
      requests.set(kind, controller);
      const { signal } = controller;
      const deadline = AbortSignal.any([signal, AbortSignal.timeout(10_000)]);
      void request(deadline).then((next) => {
        if (!signal.aborted) accept(next);
      }, () => { if (!signal.aborted) fail?.(); }).finally(() => {
        if (requests.get(kind) === controller) requests.delete(kind);
      });
    };
    const refreshQuotes = () => load('quotes', service.loadQuotes.bind(service), acceptQuotes, () => {
      setQuotesFailed(true);
      setQuotesLoaded(true);
    });
    const refreshWti = () => {
      if (dashboard && service.loadWtiHistory) load('wti', service.loadWtiHistory.bind(service), acceptWtiHistory,
        () => setWtiState('failed'));
    };
    retry.current = (kind) => {
      if (kind === 'quotes') {
        setQuotesFailed(false);
        refreshQuotes();
      } else {
        setWtiState(undefined);
        refreshWti();
      }
    };
    const refreshSnapshot = () => {
      refreshQuotes();
      niftyFeed.current?.refresh();
      usdInrFeed.current?.refresh();
      refreshWti();
    };
    const refreshEvery = (interval: number) => {
      clearInterval(refreshTimer);
      refreshTimer = setInterval(refreshSnapshot, interval);
    };
    refreshQuotes();
    refreshWti();
    refreshEvery(60_000);
    const unsubscribe = streaming ? service.subscribe({
      quotes: acceptQuotes,
      quoteUpdate: (next) => acceptQuotes(next, true),
      candles: (next) => { if (!lifetime.signal.aborted) niftyFeed.current?.accept(next); },
      usdInrCandles: dashboard ? (next) => {
        if (!lifetime.signal.aborted) usdInrFeed.current?.accept(next);
      } : undefined,
      wtiCandles: dashboard ? acceptWtiHistory : undefined,
      brentQuote: view !== 'indices' ? (quote) => {
        if (lifetime.signal.aborted) return;
        setBrentQuote((previous) => newerBrentQuote(previous, quote));
      } : undefined,
      onOpen: () => {
        if (lifetime.signal.aborted) return;
        streamDown = false;
        refreshEvery(60_000);
        setStreamFailed(false);
        setStreamEpoch((value) => value + 1);
        refreshSnapshot();
      },
      onError: () => {
        if (lifetime.signal.aborted) return;
        setStreamFailed(true);
        if (!streamDown) {
          streamDown = true;
          refreshEvery(15_000);
          refreshSnapshot();
        }
      },
    }) : undefined;

    return () => {
      lifetime.abort();
      for (const request of requests.values()) request.abort();
      clearInterval(refreshTimer);
      unsubscribe?.();
    };
  }, [service, refresh, view, dashboard, niftyFeed, usdInrFeed, streaming, enabled]);

  const knownIds = new Set<string>(instruments.map(({ id }) => id));
  const otherIndices: UpstoxRow[] = (snapshot?.quotes ?? []).flatMap((quote) => {
    const [segment, label] = quote.instrumentKey?.split('|', 2) ?? [];
    if (knownIds.has(quote.id) || !segment?.endsWith('_INDEX') || !label) return [];
    return [{ id: quote.id, label, group: segment === 'GLOBAL_INDEX' ? 'global' : 'indian', quote,
      status: upstoxStatus(snapshot, quote, now, streamFailed) }];
  });
  const rows: UpstoxRow[] = instruments.map((instrument) => {
    const quote = snapshot?.quotes.find((entry) => entry.id === instrument.id);
    return { ...instrument, quote, status: upstoxStatus(snapshot, quote, now, streamFailed) };
  });
  const currentChart = chart === 'usd-inr' ? usdInrChart : niftyChart;
  return { rows: [...rows, ...otherIndices], quotes: snapshot?.quotes ?? emptyQuotes,
    quotesLoaded, quotesFailed, ...currentChart,
    ...(chart === null && { history: emptyHistory, historyLoaded: false, historyFailed: false }),
    niftyChart, usdInrChart, retryQuotes: () => retry.current('quotes'),
    wtiHistory, wtiLoaded: !service.loadWtiHistory || wtiState !== undefined, wtiFailed: wtiState === 'failed',
    retryWti: () => retry.current('wti'), brentQuote, streamEpoch, streamFailed,
    providerDisabled: snapshot?.connection === 'DISABLED', providerReconnecting: snapshot?.connection === 'RECONNECTING' };
}
