import { useEffect, useState } from 'react';
import { newerBrentQuote, type BrentCandle, type BrentDataService, type BrentQuote } from './brentDataService';
import { istDate } from './marketFormat';
import type { ChartPoint } from './marketTypes';
import { quoteTimestamp, type QuoteStatus } from './quoteFreshness';

type BrentChart = { session: string; points: ChartPoint[] };

function latestBrentChart(candles: BrentCandle[]): BrentChart | undefined {
  const sessions = new Map<string, Map<string, number>>();
  for (const { timestamp, close } of candles) {
    const session = istDate.format(new Date(timestamp));
    const closes = sessions.get(session) ?? new Map<string, number>();
    closes.set(timestamp, close);
    sessions.set(session, closes);
  }
  const latest = [...sessions].sort(([a], [b]) => b.localeCompare(a)).find(([, closes]) => closes.size >= 2);
  if (!latest) return;
  const [session, closes] = latest;
  const points = [...closes].sort(([a], [b]) => a.localeCompare(b)).map(([timestamp, value]) => ({ timestamp, value }));
  return { session, points };
}

export function useBrentMarket(service: BrentDataService, streamed: BrentQuote | undefined,
  revision: number, { streamEpoch, streamFailed, providerReconnecting }: {
    streamEpoch: number; streamFailed: boolean; providerReconnecting: boolean;
  }, now: number, showHistory: boolean) {
  const [quote, setQuote] = useState<BrentQuote>();
  const [failedRequest, setFailedRequest] = useState<string>();
  const [chart, setChart] = useState<BrentChart>();
  const requestKey = `${revision}:${streamEpoch}:${streamFailed}`;

  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const load = async () => {
      try {
        const next = await service.loadQuote(AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]));
        if (!controller.signal.aborted) {
          setQuote((previous) => newerBrentQuote(previous, next));
          setFailedRequest(undefined);
        }
      } catch {
        if (!controller.signal.aborted) setFailedRequest(requestKey);
      } finally {
        if (!controller.signal.aborted && streamFailed) timer = setTimeout(load, 20_000);
      }
    };
    void load();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [service, requestKey, streamFailed]);

  useEffect(() => {
    if (!showHistory) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const load = async () => {
      let delay = 20_000;
      try {
        // A multi-day window includes the latest trading session after a weekend or holiday.
        const history = await service.loadHistory('5m', '5D', AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]));
        const next = latestBrentChart(history.candles);
        if (!controller.signal.aborted && next) {
          setChart((previous) => previous && previous.points.at(-1)!.timestamp > next.points.at(-1)!.timestamp ? previous : next);
          if (!history.pending) delay = 60_000;
        }
      } catch {
        // Keep the last available sparkline while history is unavailable.
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(load, delay);
      }
    };
    void load();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [service, revision, streamEpoch, showHistory]);

  const current = newerBrentQuote(quote, streamed);
  const time = quoteTimestamp(current?.sourceTimestamp);
  let status: QuoteStatus = 'Unavailable';
  if (current?.price != null) {
    if (current.marketStatus === 'CLOSED') status = 'Market closed';
    // Brent's DELAYED flag also covers old prices and candle fallbacks, so it cannot establish a feed delay.
    else if (time === null || current.dataStatus !== 'UPDATING'
      || now - time >= current.providerRefreshIntervalSeconds * 2_000 || now - time < -60_000) status = 'Stale';
    else if (current.transport === 'REST_POLLING') status = 'Snapshot';
    else if (current.transport === 'WEBSOCKET') status = streamFailed || providerReconnecting ? 'Reconnecting' : 'Live';
    else status = 'Stale';
  }
  const failed = failedRequest === requestKey;
  return { quote: current, status, failed, loading: !current && !failed, chart: showHistory ? chart : undefined };
}
