import { useCallback, useEffect, useRef, useState } from 'react';
import { type IndexBar, useUpstoxResource } from './indexDataService';
import { aggregateSession, type IndexInterval } from './indexModel';
import { istDate, nseCashClose, nseCashOpen } from './marketFormat';
import { isFreshQuote, quoteTimestamp, type QuoteStatus } from './quoteFreshness';
import { getSpotJson, number, object, subscribeSpot } from './spotMarketTransport';
import { handleEvent, parseHistory, parseQuotes, type UpstoxHistory, type UpstoxQuote, type UpstoxSnapshot } from './upstoxDataService';
import { mergeUpstoxCandles, mergeUpstoxQuotes, upstoxStatus, type MarketSnapshot } from './useUpstoxMarket';

export const stockTabs = {
  terminal: 'Terminal', overview: 'Overview', financials: 'Financials', technicals: 'Technicals',
  'corporate-actions': 'Corporate Actions', news: 'News', fno: 'F&O',
} as const;
export type StockTab = keyof typeof stockTabs;
export interface StockListing {
  id: string; quoteId: string; isin?: string; symbol: string; name: string | null; exchange: 'NSE' | 'BSE';
  derivatives: boolean; options?: boolean; etf?: boolean; status: 'SUPPORTED' | 'UNSUPPORTED' | 'UNAVAILABLE';
}

export function stockUrl(id: string, tab: StockTab = 'terminal', extras: Record<string, string> = {}) {
  const search = new URLSearchParams({ ...(tab === 'terminal' ? {} : { tab }), ...extras }).toString();
  return `/stocks/${id}${search ? '?' + search : ''}`;
}

const validId = /^[a-z0-9-]+$/;
const date = (value: unknown) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
  && Number.isFinite(Date.parse(value)) ? value : null;
const positive = (value: unknown) => { const parsed = number(value); return parsed !== null && parsed > 0 ? parsed : null; };
const list = <T,>(value: unknown, read: (row: Record<string, unknown>) => T | null): T[] => Array.isArray(value)
  ? value.flatMap((entry: unknown) => { const row = read(object(entry)); return row === null ? [] : [row]; }) : [];

export function parseStocks(data: unknown): StockListing[] {
  if (!Array.isArray(data)) throw new Error('Invalid stock directory');
  return list(data, parseStockListing);
}

function supportedStocks(data: unknown) {
  return parseStocks(object(data).listings).filter(row => row.status === 'SUPPORTED');
}

export function useStockCatalog(enabled: boolean) {
  return useUpstoxResource(enabled ? '/stocks/catalog' : null, supportedStocks, 3_600_000);
}

export function stockByIsin(stocks: StockListing[] | undefined, isin: string, nseSymbol?: string) {
  if (!isin || !stocks) return;
  const matches = stocks.filter(row => row.isin === isin && row.status === 'SUPPORTED');
  const nse = matches.find(row => row.exchange === 'NSE');
  if (nse) return !nseSymbol || nse.symbol === nseSymbol ? nse : undefined;
  return matches.length === 1 ? matches[0] : undefined;
}

export function parseStockListing(data: unknown): StockListing | null {
  const { id, quoteId, isin, symbol, name, exchange, derivatives, options, etf, status } = object(data);
  return typeof quoteId === 'string' && validId.test(quoteId) && (exchange === 'NSE' || exchange === 'BSE')
    && id === `${exchange.toLowerCase()}-${quoteId}` && typeof symbol === 'string'
    && (status === 'SUPPORTED' || status === 'UNAVAILABLE' || status === 'UNSUPPORTED')
    ? { id, quoteId, symbol, name: typeof name === 'string' ? name : null, exchange, derivatives: derivatives === true, status,
        isin: typeof isin === 'string' ? isin : /^isin-(.+)$/.exec(quoteId)?.[1].toUpperCase(),
        options: typeof options === 'boolean' ? options : undefined, etf: etf === true }
    : null;
}

export function parseStats(data: unknown) {
  const row = object(data);
  return { session: date(row.session), open: positive(row.open), low: positive(row.low), high: positive(row.high),
    yearLow: positive(row.yearLow), yearHigh: positive(row.yearHigh), volume: number(row.volume),
    timestamp: quoteTimestamp(number(row.timestamp)) };
}

export function parseBook(data: unknown, limit = 5) {
  const row = object(data);
  const timestamp = quoteTimestamp(number(row.timestamp));
  if (timestamp === null) throw new Error('Cash order book unavailable');
  const level = ({ price, quantity }: Record<string, unknown>) => {
    const p = positive(price), q = positive(quantity);
    return p === null || q === null ? null : { price: p, quantity: q };
  };
  return { timestamp, live: row.live === true,
    bids: list(row.bids, level).sort((a, b) => b.price - a.price).slice(0, limit),
    asks: list(row.asks, level).sort((a, b) => a.price - b.price).slice(0, limit) };
}

export const parseMetrics = (data: unknown) => list(data, ({ label, value, period, fetchedAt }) =>
  typeof label === 'string' && typeof value === 'string' ? { label, value, period: typeof period === 'string' ? period : null,
    fetchedAt: quoteTimestamp(number(fetchedAt)) } : null);

export const parseFinancials = (data: unknown) => list(data, (row) => {
  const periodEnd = date(row.periodEnd), revenue = number(row.revenue), netProfit = number(row.netProfit);
  return periodEnd !== null && revenue !== null && netProfit !== null ? { periodEnd, revenue, netProfit } : null;
});

export const parseActions = (data: unknown) => list(data, (row) => typeof row.name === 'string'
  ? { name: row.name, effectiveDate: date(row.effectiveDate),
    details: list(row.details, ({ label, value }) => typeof label === 'string' && typeof value === 'string' ? { label, value } : null) }
  : null);

export const parseStockNews = (data: unknown) => list(data, ({ title, url, publisher, publishedAt }) => {
  const timestamp = quoteTimestamp(number(publishedAt));
  return typeof title === 'string' && typeof url === 'string' && /^https:\/\//i.test(url)
    && typeof publisher === 'string' && timestamp !== null ? { title, url, publisher, publishedAt: timestamp } : null;
});

export function useStockResource<T>(id: string | null, endpoint: string, parse: (data: unknown) => T, refreshMs?: number) {
  return useUpstoxResource(id === null ? null : `/stocks/${id}/${endpoint}`, parse, refreshMs);
}

const emptyHistory: UpstoxHistory = { session: null, candles: [] };
const base = '/api/v1/market/upstox';

export function useStockFeed(stock: StockListing | undefined, now: number, full: boolean, intraday: boolean, showBook: boolean,
  warmup = false) {
  // The detail component is keyed by listing ID, including on history navigation.
  const [quotes, setQuotes] = useState<MarketSnapshot | null>(null);
  const [history, setHistory] = useState(emptyHistory);
  const [streamBook, setBook] = useState<ReturnType<typeof parseBook>>();
  const [streamFailed, setStreamFailed] = useState(false);
  const [chartPending, setChartPending] = useState(true);
  const [historyFailed, setHistoryFailed] = useState(false);
  const [recovering, setRecovering] = useState(false);
  const reload = useRef<() => void>(() => {});
  const retryHistory = useCallback(() => reload.current(), []);
  const { id, quoteId, exchange, status: listingStatus } = stock ?? {};
  const coverage = useRef<{ id?: string; session?: string; warmup?: string }>({});
  const acceptHistory = useCallback((next: UpstoxHistory) => {
    if (coverage.current.id !== id) coverage.current = { id };
    if (next.session && (!coverage.current.session || next.session >= coverage.current.session)) {
      coverage.current.session = next.session;
      if (next.warmupCandles !== undefined) coverage.current.warmup = next.session;
    }
    setHistory((previous) => mergeUpstoxCandles(previous, next));
  }, [id]);
  const restBook = useStockResource(showBook && id ? id : null, 'depth', parseBook, 15_000);
  const freshStreamBook = streamBook?.live && isFreshQuote(streamBook.timestamp, now, 15_000);
  const book = !showBook ? undefined : streamBook
    && (freshStreamBook || !restBook.value || streamBook.timestamp >= restBook.value.timestamp) ? streamBook : restBook.value;

  useEffect(() => {
    if (listingStatus !== 'SUPPORTED' || !id || !quoteId) return;
    const lifetime = new AbortController();
    let disconnected = false;
    const route = `${base}/stocks/${id}`;
    const acceptQuotes = (next: UpstoxSnapshot) => {
      if (lifetime.signal.aborted) return;
      const matching = next.quotes.filter((row) => row.id === quoteId && row.instrumentKey?.startsWith(`${exchange}_EQ|`));
      if (!matching.length) return;
      setQuotes((previous) => mergeUpstoxQuotes(previous, { ...next, quotes: matching }, false));
    };
    const readQuote = async () => {
      const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(12_000)]);
      try { acceptQuotes(parseQuotes(await getSpotJson(`${route}/quote`, signal))); } catch { /* SSE can still deliver. */ }
    };
    void readQuote();
    const poll = setInterval(() => void readQuote(), 20_000);
    const unsubscribe = subscribeSpot(full ? `${route}/stream` : `${base}/stream`, {
      quotes: handleEvent(parseQuotes, acceptQuotes),
      'quote-update': handleEvent(parseQuotes, acceptQuotes),
      ...(full ? {
        candles: handleEvent((data) => parseHistory(data, quoteId), (next) => {
          if (!lifetime.signal.aborted) acceptHistory(next);
        }),
      } : {}),
      ...(full && showBook ? {
        depth: handleEvent(parseBook, (next) => {
          if (!lifetime.signal.aborted) setBook((previous) => !previous || next.timestamp >= previous.timestamp ? next : previous);
        }),
      } : {}),
    }, () => {
      if (lifetime.signal.aborted) return;
      disconnected = true;
      setStreamFailed(true);
      setRecovering(true);
    }, () => {
      if (lifetime.signal.aborted) return;
      setStreamFailed(false);
      if (disconnected) {
        disconnected = false;
        if (full) { setRecovering(true); reload.current(); }
      }
      void readQuote();
    });
    return () => { lifetime.abort(); clearInterval(poll); unsubscribe(); };
  }, [id, quoteId, exchange, full, showBook, listingStatus, acceptHistory]);

  useEffect(() => {
    if (!intraday || !id || !quoteId) return;
    const lifetime = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let request: AbortController | undefined;
    const read = async () => {
      clearTimeout(timer);
      request?.abort();
      const controller = new AbortController();
      request = controller;
      const cached = coverage.current;
      const needsWarmup = warmup && (cached.id !== id || !cached.session || cached.warmup !== cached.session);
      try {
        const signal = AbortSignal.any([lifetime.signal, controller.signal, AbortSignal.timeout(33_000)]);
        const next = parseHistory(await getSpotJson(`${base}/stocks/${id}/minute${needsWarmup ? '?warmup=true' : ''}`, signal), quoteId);
        signal.throwIfAborted();
        acceptHistory(next);
        setHistoryFailed(false);
      } catch {
        if (!lifetime.signal.aborted && !controller.signal.aborted) setHistoryFailed(true);
      }
      if (!lifetime.signal.aborted && !controller.signal.aborted) {
        setRecovering(false);
        setChartPending(false);
        timer = setTimeout(() => void read(), 40_000);
      }
    };
    reload.current = () => void read();
    void read();
    return () => { lifetime.abort(); reload.current = () => {}; clearTimeout(timer); };
  }, [id, quoteId, intraday, warmup, acceptHistory]);

  const quote = quotes?.quotes[0];
  const status = stockQuoteStatus(quotes, quote, now, streamFailed);
  return { quote, status, history, chartPending, historyFailed, retryHistory, recovering: recovering || streamFailed,
    book, bookLoading: restBook.loading,
    bookStatus: stockBookStatus(book, quote, now, streamFailed || quotes?.connection !== 'CONNECTED') };
}

export function stockQuoteStatus(snapshot: UpstoxSnapshot | null, quote: UpstoxQuote | undefined,
  now: number, streamFailed: boolean): QuoteStatus {
  if (quote?.value != null && quote.marketState === 'OPEN' && quote.session !== istDate.format(now)) return 'Stale';
  return upstoxStatus(snapshot, quote, now, streamFailed);
}

export function stockBookStatus(book: ReturnType<typeof parseBook> | undefined, quote: UpstoxQuote | undefined,
  now: number, streamFailed: boolean): QuoteStatus {
  if (!book || (!book.bids.length && !book.asks.length)) return 'Unavailable';
  if (!isFreshQuote(book.timestamp, now, 45_000) && (book.timestamp <= now || book.timestamp - now > 20_000)) return 'Stale';
  if (quote?.marketState === 'CLOSED') return 'Market closed';
  if (!book.live) return 'Snapshot';
  return streamFailed ? 'Reconnecting' : 'Live';
}

const minute = 60_000;
export const regularEquityCandles = (candles: readonly UpstoxHistory['candles'][number][], session: string) => {
  const open = nseCashOpen(session), close = nseCashClose(session);
  return candles.filter(({ start }) => start >= open && start < close);
};

export function equityBars(history: UpstoxHistory, interval: IndexInterval) {
  if (!history.session) return [];
  return aggregateSession(regularEquityCandles(history.candles, history.session), interval, nseCashOpen(history.session));
}

export function sessionVwap(history: UpstoxHistory, bars: IndexBar[], interval: IndexInterval): (number | null)[] {
  if (interval === '1D' || !history.session || !bars.length) return [];
  const anchor = nseCashOpen(history.session);
  const raw = regularEquityCandles(history.candles, history.session);
  if (!raw.length || raw.some(({ start, volume }, index) => start !== anchor + index * minute || volume == null)) return [];
  let amount = 0, total = 0, index = 0;
  return bars.map((bar, position) => {
    const end = bars[position + 1]?.start ?? Infinity;
    while (index < raw.length && raw[index].start < end) {
      const { high, low, close, volume } = raw[index++];
      total += volume!;
      amount += (high + low + close) / 3 * volume!;
    }
    return total > 0 ? amount / total : null;
  });
}
