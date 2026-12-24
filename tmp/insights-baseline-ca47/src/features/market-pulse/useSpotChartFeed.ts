import { useEffect, useState } from 'react';
import type { NiftyCandle, NiftyTimeframe } from './indicators/niftyCandles';
import { mergeChartCandles, spotCandleFeed, type FeedCandle } from './tradingViewDataService';

const noCandles: NiftyCandle[] = [];
const limit = 350;

export const spotCandleDate = (start: number) => new Date(start).toISOString().slice(0, 10);

export function useSpotChartFeed(pair: string | undefined, timeframe: NiftyTimeframe, live: boolean) {
  const key = pair ? `${pair}:${timeframe}` : undefined;
  const [state, setState] = useState<{ key: string; candles: NiftyCandle[]; failed: boolean; pending: boolean }>();
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!pair || !key) return;
    const lifetime = new AbortController();
    const feed = spotCandleFeed(pair, timeframe, limit);
    const bars = new Map<number, FeedCandle>();
    const streamed = new Set<number>();
    let pending = true;
    let failed = false;
    let timer: ReturnType<typeof setTimeout>;
    let request: AbortController | undefined;

    const publish = () => {
      const sorted = [...bars.values()].sort((a, b) => a.start - b.start);
      for (const { start } of sorted.slice(0, Math.max(0, sorted.length - limit))) {
        bars.delete(start);
        streamed.delete(start);
      }
      const candles = sorted.slice(-limit).map((bar) => ({
        ...bar, completed: bar.completed === true, provisional: bar.completed !== true,
        session: spotCandleDate(bar.start),
      }));
      setState({ key, candles, failed, pending });
    };
    const refresh = async () => {
      clearTimeout(timer);
      request?.abort();
      const current = new AbortController();
      request = current;
      const signal = AbortSignal.any([lifetime.signal, current.signal, AbortSignal.timeout(25_000)]);
      try {
        const incoming = await feed.load(signal, Date.now());
        signal.throwIfAborted();
        mergeChartCandles(bars, incoming, streamed);
        failed = false;
      } catch {
        if (current.signal.aborted || lifetime.signal.aborted) return;
        failed = true;
      }
      pending = false;
      publish();
      timer = setTimeout(() => void refresh(), 60_000);
    };
    void refresh();
    let streamOpened = false;
    let streamInterrupted = false;
    const unsubscribe = live ? feed.subscribe({
      candles: (incoming) => {
        if (lifetime.signal.aborted || !mergeChartCandles(bars, incoming)) return;
        incoming.forEach(({ start }) => streamed.add(start));
        if (!pending) publish();
      },
      onOpen: () => {
        if (lifetime.signal.aborted) return;
        if (streamOpened || streamInterrupted) void refresh();
        streamOpened = true;
        streamInterrupted = false;
      },
      onError: () => { streamInterrupted = true; },
    }) : undefined;
    return () => {
      lifetime.abort();
      clearTimeout(timer);
      unsubscribe?.();
    };
  }, [attempt, key, live, pair, timeframe]);

  const current = state?.key === key ? state : undefined;
  return { candles: current?.candles ?? noCandles, loading: Boolean(key && (current?.pending ?? true)),
    failed: current?.failed ?? false, retry: () => setAttempt((value) => value + 1) };
}
