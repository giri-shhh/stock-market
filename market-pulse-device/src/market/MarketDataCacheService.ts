import { config } from '../config';
import { downsample, mergePoints, parseQuote } from './liveData';
import type { MarketInstrument, Point } from './types';

const key = 'market-pulse-device.live.v1.' + config.base;
export interface Entry { quote: MarketInstrument; points: Point[] }

export const marketCache = {
  load(): Entry[] {
    const result = new Map<string, Entry>();
    try {
      const json = localStorage.getItem(key);
      if (!json || json.length > 100000) return [];
      const cache = JSON.parse(json);
      if (cache?.version !== 1 || !Array.isArray(cache.rows)) return [];
      for (const row of cache.rows.slice(0, 4)) {
        const quote = parseQuote(row?.quote);
        if (!quote || quote.currentPrice === null || !Array.isArray(row.points) || row.points.length > 150) continue;
        const points = mergePoints(quote, row.points, []);
        quote.dataStatus = 'CACHED';
        quote.historicalPrices = downsample(points).map(p => p.price);
        result.set(quote.symbol, { quote, points });
      }
    } catch { /* Invalid or unavailable storage is a cache miss. */ }
    return [...result.values()];
  },

  save(entries: Entry[]) {
    const rows = entries.filter(e => e.quote.source === 'UPSTOX' && e.quote.currentPrice !== null)
      .slice(0, 4).map(e => ({ quote: { ...e.quote, historicalPrices: undefined }, points: downsample(e.points) }));
    try {
      localStorage.setItem(key, JSON.stringify({ version: 1, rows }));
    } catch { /* Storage may be disabled on a kiosk. */ }
  },

  clear() {
    try { localStorage.removeItem(key); } catch { /* Storage disabled. */ }
  },
};
