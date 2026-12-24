import { useEffect, useState } from 'react';
import { type IndexScope, parseDepth, useIndexResource, type Depth } from './indexDataService';
import { object, subscribeSpot } from './spotMarketTransport';

const statuses = ['SNAPSHOT', 'LIVE', 'STALE', 'CLOSED', 'RECONNECTING', 'UNAVAILABLE'] as const;
type Status = typeof statuses[number];
interface StreamDepth { status: Status; book?: Depth }

// The consumer is keyed by contract so a new selection starts with an empty book.
export function useFuturesDepth(key: string, marketClosed: boolean, now: number, scope: IndexScope) {
  const indexPath = `/${scope.id}/depth`;
  const [stream, setStream] = useState<StreamDepth>();
  const query = `contract=${encodeURIComponent(key)}`;
  useEffect(() => {
    if (!scope.depthStream) return;
    let active = true;
    const receive = (data: unknown) => {
      const { key: eventKey, status, book } = object(data);
      if (!active || eventKey !== key || !statuses.includes(status as Status)) return;
      let depth: Depth | undefined;
      if (book != null) {
        try { depth = parseDepth(book); } catch { return; }
        if (depth.key !== key) return;
      }
      setStream({ status: status as Status, book: depth });
    };
    const unsubscribe = subscribeSpot(`/api/v1/market/upstox/indices${indexPath}/stream?${query}`,
      { snapshot: receive, depth: receive }, () => {
        if (active) setStream((previous) => ({ ...previous, status: 'RECONNECTING' }));
      });
    return () => {
      active = false;
      unsubscribe();
    };
  }, [key, query, indexPath, scope.depthStream]);

  const status = stream?.status;
  const streamed = stream?.book;
  const live = status === 'LIVE' && streamed?.timestamp != null && now - streamed.timestamp < 15_000;
  const closed = status === 'CLOSED' || (marketClosed && status !== 'LIVE');
  const snapshot = useIndexResource(live ? null : `${indexPath}?${query}`, parseDepth, closed ? 60_000 : 15_000);
  const fallback = snapshot.value?.key === key ? snapshot.value : undefined;
  const book = live || (streamed && (streamed.timestamp ?? 0) >= (fallback?.timestamp ?? 0)) ? streamed : fallback;
  return { book, live, closed, reconnecting: status === 'RECONNECTING', loading: !book && snapshot.loading };
}
