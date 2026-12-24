import { useMarketResource } from '../indexDataService';
import { spotCandleFeed, type FeedCandle } from '../tradingViewDataService';
import { spotCandleDate } from '../useSpotChartFeed';
import type { PivotPeriod, PivotPeriodicity } from './pivots';

const day = 86_400_000;

function bounds(time: number, resolution: PivotPeriodicity) {
  const date = new Date(time);
  const start = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
  if (resolution === 'Daily') return [start, start + day];
  if (resolution === 'Weekly') {
    const monday = start - (date.getUTCDay() + 6) % 7 * day;
    return [monday, monday + 7 * day];
  }
  return [Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1),
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1)];
}

export function spotPivotPeriods(bars: FeedCandle[], end: number, resolution: PivotPeriodicity): PivotPeriod[] {
  if (!bars.length) return [];
  const completed = new Map(bars.filter(({ completed }) => completed).map((bar) => [bar.start, bar]));
  const first = Math.min(...bars.map(({ start }) => start));
  const periods: PivotPeriod[] = [];
  for (let [start, next] = bounds(first, resolution); start <= end; [start, next] = bounds(next, resolution)) {
    let high = -Infinity;
    let low = Infinity;
    let close: number | undefined;
    for (let time = start; time < next; time += day) {
      const bar = completed.get(time);
      if (!bar) { close = undefined; break; }
      high = Math.max(high, bar.high);
      low = Math.min(low, bar.low);
      close = bar.close;
    }
    periods.push({ date: spotCandleDate(start), next: spotCandleDate(next),
      completed: close === undefined ? null : { high, low, close } });
  }
  return periods;
}

async function loadDaily(key: string, signal: AbortSignal) {
  const [pair, days] = key.split(':');
  const now = Date.now();
  const windows: Promise<FeedCandle[]>[] = [];
  for (let offset = 0; offset < Number(days); offset += 365) {
    const limit = Math.min(365, Number(days) - offset);
    windows.push(spotCandleFeed(pair, '1D', limit).load(signal, now - offset * day));
  }
  return (await Promise.all(windows)).flat();
}

export function useSpotPivotHistory(pair: string | undefined, resolution: PivotPeriodicity, count: number | undefined) {
  const periodDays = resolution === 'Monthly' ? 31 : resolution === 'Weekly' ? 7 : 1;
  return useMarketResource(pair && count ? `${pair}:${periodDays * (count + 2)}` : null, loadDaily, 300_000);
}
