import { useCallback, useEffect, useState } from 'react';
import { bitcoinDay, bitcoinQuarterHour, type BitcoinDataService, type BitcoinPrice } from './bitcoinDataService';
import type { ChartPoint, MarketRange } from './marketTypes';
import { isFreshQuote, spotQuoteStatus, type QuoteStatus } from './quoteFreshness';
import { spotHistoryBucket } from './spotHistory';
import { useSpotHistory } from './useSpotHistory';

const freshFor = 90_000;
const pollEvery = 30_000;
const reconnectAfter = 5_000;
export interface BitcoinMarket {
  price: BitcoinPrice | null;
  status: QuoteStatus;
  change24h: number | null;
}

function isFresh(price: BitcoinPrice, now: number) {
  return isFreshQuote(price.timestamp, now, freshFor);
}

function isNewer(next: BitcoinPrice, previous: BitcoinPrice | null) {
  return !previous || next.timestamp > previous.timestamp
    || (next.timestamp === previous.timestamp && next.origin === 'SOCKET' && previous.origin === 'REST');
}

export function useBitcoinMarket(service: BitcoinDataService, revision: number) {
  const [price, setPrice] = useState<BitcoinPrice | null>(null);
  const [connected, setConnected] = useState(false);
  const [reconnecting, setReconnecting] = useState(false);
  const [now, setNow] = useState(Date.now);
  const [recoveries, setRecoveries] = useState(0);
  const [failedRevision, setFailedRevision] = useState<number>();
  const loadHistory = useCallback((selected: MarketRange, signal: AbortSignal, time: number) =>
    service.loadHistory(selected, signal, time), [service]);

  useEffect(() => {
    const controller = new AbortController();
    let latest: BitcoinPrice | null = null;
    let upstream = false;
    let busy = false;
    let quoteRequestFailed = false;
    let reconnect: ReturnType<typeof setTimeout> | undefined;
    let close = () => {};

    const accept = (next: BitcoinPrice) => {
      if (controller.signal.aborted || !isNewer(next, latest)) return;
      latest = next;
      setPrice((previous) => isNewer(next, previous) ? next : previous);
      setFailedRevision(undefined);
      const time = Date.now();
      setNow(time);
      if (quoteRequestFailed && isFresh(next, time)) {
        quoteRequestFailed = false;
        setRecoveries((count) => count + 1);
      }
    };
    const poll = async () => {
      const time = Date.now();
      setNow(time);
      if (busy || (upstream && latest?.origin === 'SOCKET' && isFresh(latest, time))) return;
      busy = true;
      try {
        accept(await service.loadQuote(AbortSignal.any([controller.signal, AbortSignal.timeout(12_000)])));
      } catch {
        if (!controller.signal.aborted) {
          quoteRequestFailed = true;
          setFailedRevision(revision);
        }
      } finally {
        busy = false;
      }
    };
    const connect = () => {
      close = service.subscribe({
        onPrice: accept,
        onConnection: (value) => {
          upstream = value;
          setConnected(value);
          setReconnecting(!value);
          if (!value) {
            void poll();
          }
        },
        onError: () => {
          upstream = false;
          setConnected(false);
          setReconnecting(true);
          close();
          void poll();
          if (!controller.signal.aborted && reconnect === undefined) {
            reconnect = setTimeout(() => { reconnect = undefined; connect(); }, reconnectAfter);
          }
        },
      });
    };

    void poll();
    connect();
    const polling = setInterval(() => void poll(), pollEvery);
    const clock = setInterval(() => setNow(Date.now()), 2_000);
    return () => {
      controller.abort();
      close();
      clearInterval(polling);
      clearInterval(clock);
      clearTimeout(reconnect);
    };
  }, [service, revision]);

  const bucket = spotHistoryBucket('1D', now);
  const historyRevision = `${revision}:${recoveries}`;
  const recent = useSpotHistory(loadHistory, '1D', historyRevision, bucket);
  const status = spotQuoteStatus(price, now, freshFor, connected, reconnecting);
  const priceTime = price ? Date.parse(price.timestamp) : 0;
  const target = priceTime - bitcoinDay;
  const baseline = recent.points.reduce<ChartPoint | undefined>((match, point) =>
    Date.parse(point.timestamp) + bitcoinQuarterHour <= target ? point : match, undefined);
  const nearBaseline = baseline && target - (Date.parse(baseline.timestamp) + bitcoinQuarterHour) < bitcoinQuarterHour;
  const change24h = price?.origin === 'REST' && price.change24h !== null ? price.change24h
    : price && nearBaseline ? (price.value / baseline.value - 1) * 100 : null;
  const failed = failedRevision === revision;
  return { price, status, change24h, failed, loading: !price && !failed };
}
