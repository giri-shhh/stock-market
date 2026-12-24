import { useUsPrices } from './usMarket';
import { useEffect, useState } from 'react';
import type { ChartPoint, MarketRange } from './marketTypes';
import { quoteTimestamp } from './quoteFreshness';
import type { WatchlistDataService, WatchlistRow } from './watchlistDataService';

export function useWatchlist(service: WatchlistDataService, revision: number, stream = true) {
  const [state, setState] = useState<{ mode: 'loading' | 'demo' | 'enabled' | 'offline'; rows: WatchlistRow[] }>({
    mode: 'loading', rows: [],
  });
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      try {
        const { enabled, rows } = await service.load(controller.signal);
        if (!controller.signal.aborted) setState((previous) => {
          if (!enabled && (previous.mode === 'enabled' || previous.mode === 'offline')) {
            return { mode: 'offline', rows: previous.rows.map((row) => row.quote ? { ...row, status: 'Stale' } : row) };
          }
          const retained = new Map(previous.rows.map((row) => [row.id, row.quote]));
          return {
            mode: enabled ? 'enabled' : 'demo',
            rows: rows.map((row) => {
              const last = retained.get(row.id);
              if (last && (!row.quote || (quoteTimestamp(last.timestamp) ?? 0) > (quoteTimestamp(row.quote.timestamp) ?? 0))) {
                return { ...row, status: 'Stale', quote: last };
              }
              return row;
            }),
          };
        });
      } catch {
        if (!controller.signal.aborted) setState((previous) => ({
          mode: 'offline', rows: previous.rows.map((row) => row.quote ? { ...row, status: 'Stale' } : row),
        }));
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(() => void load(), 60_000);
      }
    }
    void load();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [service, revision]);
  const { prices, disconnected } = useUsPrices(state.rows.filter(row => stream && row.alpaca && row.group === 'us-stocks').map(row => row.label), 2);
  return { ...state, rows: state.rows.map((row): WatchlistRow => {
    const p = prices[row.label];
    if (row.group !== 'us-stocks' || p?.price == null || p.percent == null) return row;
    return { ...row, feed: p.feed, status: disconnected || p.source === 'STALE' ? 'Stale'
      : p.source === 'MARKET CLOSED' ? 'Closed' : 'Latest',
      quote: { id: row.id, label: row.label, group: row.group, unit: 'USD', precision: 2, value: p.price,
        sessionChangePercent: p.percent, timestamp: p.lastTrade, timed: true, name: row.quote?.name ?? row.label,
        exchange: row.quote?.exchange ?? '', high: p.daily?.high ?? null, low: p.daily?.low ?? null } };
  }) };

}

export function useStockHistory(loadHistory: WatchlistDataService['history'], id: string | undefined, range: MarketRange) {
  const key = `${id}/${range}`;
  const [history, setHistory] = useState<{ key: string; points: ChartPoint[] }>();
  useEffect(() => {
    if (!id) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const load = async () => {
      let points: ChartPoint[];
      try {
        points = await loadHistory(id, range, controller.signal);
      } catch {
        points = [];
      }
      if (controller.signal.aborted) return;
      setHistory({ key, points });
      timer = setTimeout(() => void load(), 60_000);
    };
    void load();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [loadHistory, id, range, key]);
  if (!id) return [];
  return history?.key === key ? history.points : undefined;
}
