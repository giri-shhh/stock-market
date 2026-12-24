import { number, object, timestamp } from './spotMarketTransport';

export interface SpotPrice {
  value: number;
  timestamp: string;
  receivedAt: string;
  origin: 'REST' | 'SOCKET';
  change24h: number | null;
  volume24h?: number | null;
  statisticsTimestamp: string | null;
}

export interface SpotMarketSnapshot {
  pair: string;
  quoteCurrency: string;
  connected: boolean;
  freshnessMs: number;
  revision: number;
  quote: SpotPrice | null;
}

export function parseSpotSnapshot(data: unknown): SpotMarketSnapshot | null {
  const snapshot = object(data);
  const { pair, symbol, quoteCurrency, connected } = snapshot;
  const freshnessMs = number(snapshot.freshnessMs);
  const revision = number(snapshot.revision);
  if (typeof connected !== 'boolean' || freshnessMs === null || freshnessMs <= 0
    || revision === null || !Number.isSafeInteger(revision) || revision < 0) return null;

  if (typeof pair !== 'string' || !pair || typeof quoteCurrency !== 'string' || !/^[A-Z0-9]{2,12}$/.test(quoteCurrency)
    || typeof symbol !== 'string' || !symbol) return null;
  if (snapshot.quote === null) return { pair, quoteCurrency, connected, freshnessMs, revision, quote: null };

  const raw = object(snapshot.quote);
  const value = number(raw.lastPrice);
  const time = timestamp(raw.priceTimestamp);
  const receivedAt = timestamp(raw.receivedAt);
  const statisticsTimestamp = timestamp(raw.statisticsTimestamp);
  if (value === null || value <= 0 || !time || !receivedAt || (raw.source !== 'REST' && raw.source !== 'SOCKET')) return null;
  return {
    pair, quoteCurrency, connected, freshnessMs, revision,
    quote: { value, timestamp: time, receivedAt, origin: raw.source,
      change24h: statisticsTimestamp ? number(raw.change24h) : null, statisticsTimestamp,
      ...('volume24h' in raw && { volume24h: statisticsTimestamp ? number(raw.volume24h) : null }) },
  };
}
