import { useEffect, useState } from 'react';
import type { ChartPoint, MarketRange } from './marketTypes';

type LoadHistory = (range: MarketRange, signal: AbortSignal, now: number) => Promise<ChartPoint[]>;
type HistoryState = { key: string; points: ChartPoint[]; loading: boolean };

export function useSpotHistory(load: LoadHistory, range: MarketRange | null, revision: string, bucket: number) {
  const [result, setResult] = useState<HistoryState | null>(null);
  const key = `${range}:${revision}:${bucket}`;

  useEffect(() => {
    if (range === null) return;
    const controller = new AbortController();
    void load(range, AbortSignal.any([controller.signal, AbortSignal.timeout(20_000)]), Date.now())
      .then((points) => {
        if (!controller.signal.aborted) setResult({ key, points, loading: false });
      }).catch(() => {
        if (!controller.signal.aborted) setResult({ key, points: [], loading: false });
      });
    return () => controller.abort();
  }, [load, range, key]);

  return result?.key === key ? result : { points: [], loading: range !== null };
}
