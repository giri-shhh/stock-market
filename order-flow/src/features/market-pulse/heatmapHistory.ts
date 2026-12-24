import { useEffect, useState } from 'react';
import { quoteTimestamp } from './quoteFreshness';
import type { ChartPoint, MarketRange } from './marketTypes';
import { validChange } from './stockTreemap';

type History = Partial<Record<string, ChartPoint[]>>;
type LoadHistory = (id: string, range: MarketRange, signal: AbortSignal) => Promise<ChartPoint[]>;

export function priceReturn(price: number, baseline: number | null | undefined) {
  return Number.isFinite(price) && price > 0 && baseline != null && Number.isFinite(baseline) && baseline > 0
    ? validChange((price - baseline) / baseline * 100) : null;
}

export function heatmapChange(range: MarketRange, sessionChange: number | null | undefined,
  price: number, timestamp: number | null, points?: ChartPoint[]) {
  if (range === '1D') return validChange(sessionChange);
  if (!points || timestamp === null || !Number.isFinite(price) || price <= 0) return null;
  let baseline: ChartPoint | undefined;
  let baselineTime = timestamp;
  for (const point of points) {
    const time = quoteTimestamp(point.timestamp);
    if (time !== null && time < baselineTime && Number.isFinite(point.value) && point.value > 0) {
      baseline = point;
      baselineTime = time;
    }
  }
  return priceReturn(price, baseline?.value);
}

const emptyHistory: History = {};

export function useHeatmapHistory(load: LoadHistory | undefined, range: MarketRange, quoteIds: string[], revision: number) {
  const ids = quoteIds.slice().sort().join(',');
  const [result, setResult] = useState<{ load: LoadHistory; range: MarketRange; history: History }>();
  useEffect(() => {
    if (!load || range === '1D' || !ids) return;
    const controller = new AbortController();
    const { signal } = controller;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const request = async (requested: string[], retryWithoutProgress: boolean) => {
      const results = await Promise.allSettled(requested.map(async (id) => [id, await load(id, range, signal)] as const));
      if (signal.aborted) return;
      const history = Object.fromEntries(results.flatMap((entry) => entry.status === 'fulfilled' ? [entry.value] : []));
      setResult((previous) => ({ load, range, history: {
        ...(previous?.load === load && previous.range === range ? previous.history : {}), ...history,
      } }));
      // The history endpoints share the provider's quote budget. Retry rejected requests in the next window.
      const failed = requested.filter((_, index) => results[index].status === 'rejected');
      const madeProgress = failed.length < requested.length;
      if (failed.length && (madeProgress || retryWithoutProgress)) {
        retry = setTimeout(() => void request(failed, madeProgress), 60_000);
      }
    };
    void request(ids.split(','), true);
    return () => { controller.abort(); clearTimeout(retry); };
  }, [load, range, ids, revision]);
  return result?.load === load && result?.range === range ? result.history : emptyHistory;
}
