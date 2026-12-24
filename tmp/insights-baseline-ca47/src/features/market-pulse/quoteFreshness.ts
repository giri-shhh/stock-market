export type QuoteStatus = 'Live' | 'Snapshot' | 'Delayed' | 'Market closed' | 'Stale' | 'Reconnecting' | 'Unavailable';

export const upstoxClockSkewMs = 30_000;

export function quoteTimestamp(value?: string | number | null) {
  const time = typeof value === 'number' ? value : value ? Date.parse(value) : NaN;
  return Number.isFinite(time) && time > 0 && time <= 8.64e15 ? time : null;
}

export function isFreshQuote(timestamp: string | number | null | undefined, now: number, threshold: number,
  futureToleranceMs = 5_000) {
  const time = quoteTimestamp(timestamp);
  return time !== null && now - time >= -futureToleranceMs && now - time < threshold;
}

export function spotQuoteStatus(quote: { timestamp: string | null; origin: 'REST' | 'SOCKET' } | null,
  now: number, threshold: number, connected: boolean, reconnecting: boolean): QuoteStatus {
  if (!quote) return 'Unavailable';
  if (!isFreshQuote(quote.timestamp, now, threshold)) return 'Stale';
  if (quote.origin === 'REST') return 'Snapshot';
  if (connected) return 'Live';
  return reconnecting ? 'Reconnecting' : 'Stale';
}
