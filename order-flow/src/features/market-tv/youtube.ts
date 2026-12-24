import { createContext, useCallback, useEffect, useState } from 'react';

export interface Video {
  videoId: string;
  title: string;
  thumbnailUrl: string;
  channelId: string;
  channelName: string;
  channelThumbnail?: string;
  publishedAt: string;
  viewCount?: number | null;
  concurrentViewers?: number | null;
  liveBroadcastContent: 'none' | 'live' | 'upcoming';
  scheduledStartTime?: string;
  durationSeconds?: number;
  categories: string[];
  relatedSymbols: string[];
}
export interface Channel { channelId: string; channelName: string; language: string }
interface Page { items: Video[]; nextCursor?: string }
interface Dashboard { live: Video[]; latest: Page }
interface Player {
  play: (video: Video, related: Video[]) => void;
  saved: string[];
  toggle: (id: string) => void;
}
export const PlayerContext = createContext<Player>({ play: () => {}, saved: [], toggle: () => {} });
export const labels: Record<string, string> = {
  ALL: 'All', LIVE: 'Live Now', INDIA: 'India', GLOBAL: 'Global', COMMODITIES: 'Commodities',
  CRYPTO: 'Crypto', LEARNING: 'Learning', STOCKS: 'Stock Analysis', EARNINGS: 'Earnings',
  IPO: 'IPO', INDICES: 'Indices', OPTIONS: 'Options', FOREX: 'Forex', ECONOMY: 'Economy',
};
export const watchUrl = (video: Video) => 'https://www.youtube.com/watch?v=' + video.videoId;

export async function youtube<T>(path: string, signal: AbortSignal): Promise<T> {
  const response = await fetch('/api/youtube/' + path, { signal });
  if (!response.ok) throw Error('Market TV unavailable');
  return response.json();
}

// Each filter change mounts a fresh feed. Only the dashboard's first page mixes live and latest.
export function useVideos(path: string | null) {
  const [items, setItems] = useState<Video[]>([]);
  const [cursor, setCursor] = useState<string>();
  const [next, setNext] = useState<string>();
  const [attempt, refresh] = useState(0);
  const [loading, setLoading] = useState(!!path);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    async function load() {
      const { signal } = controller;
      let page: Page;
      if (path === 'dashboard' && !cursor) {
        const { live, latest } = await youtube<Dashboard>('dashboard', signal);
        page = { ...latest, items: [...live, ...latest.items] };
      } else {
        const base = path === 'dashboard' ? 'videos?live=false' : path;
        page = await youtube<Page>(base + (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''), signal);
      }
      if (signal.aborted) return;
      if (!Array.isArray(page.items)) throw Error('Invalid response');
      setItems(previous => Array.from(new Map([...(cursor ? previous : []), ...page.items]
        .map(video => [video.videoId, video])).values()));
      setNext(page.nextCursor);
    }
    load().catch(() => { if (!controller.signal.aborted) setFailed(true); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    // Keep live badges current on open dashboards. A failed background update keeps the last good page.
    const timer = !cursor ? window.setInterval(() => {
      if (document.visibilityState === 'visible') load().then(() => {
        if (!controller.signal.aborted) setFailed(false);
      }).catch(() => {});
    }, 300000) : undefined;
    return () => { controller.abort(); window.clearInterval(timer); };
  }, [path, cursor, attempt]);
  const more = useCallback(() => {
    if (next && !loading && !failed) {
      setLoading(true);
      setCursor(next);
    }
  }, [next, loading, failed]);
  function retry() {
    setFailed(false);
    setLoading(true);
    refresh(n => n + 1);
  }
  return { items, loading, failed, retry, more, next };
}

const compact = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 });
const relative = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });
export function stats(v: Video, now = Date.now()) {
  const age = Math.max(0, now - Date.parse(v.publishedAt)) / 60000;
  const time = age < 1 ? 'Just now' : age < 60 ? relative.format(-Math.floor(age), 'minute')
    : age < 1440 ? relative.format(-Math.floor(age / 60), 'hour') : relative.format(-Math.floor(age / 1440), 'day');
  if (v.liveBroadcastContent === 'upcoming')
    return v.scheduledStartTime ? 'Starts ' + new Date(v.scheduledStartTime).toLocaleString() : 'Upcoming';
  if (v.liveBroadcastContent === 'live')
    return v.concurrentViewers == null ? 'Live now' : compact.format(v.concurrentViewers) + ' watching';
  return v.viewCount == null ? time : compact.format(v.viewCount) + (v.viewCount === 1 ? ' view · ' : ' views · ') + time;
}

export function duration(seconds: number) {
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds / 60) % 60;
  const pad = (value: number) => String(value).padStart(2, '0');
  return (hours ? hours + ':' + pad(minutes) : minutes) + ':' + pad(seconds % 60);
}
