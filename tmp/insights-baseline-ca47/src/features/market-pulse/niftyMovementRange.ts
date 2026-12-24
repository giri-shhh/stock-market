import type { MovementPeriod } from './niftyMovementModel';

export interface MovementRange { start: string; end: string }

function bucketKey(date: string, period: MovementPeriod) {
  if (period === '1D') return date;
  if (period === '1M') return date.slice(0, 7);
  const monday = new Date(date);
  monday.setUTCDate(monday.getUTCDate() - (monday.getUTCDay() + 6) % 7);
  return monday.toISOString().slice(0, 10);
}

export function movementBuckets(dates: readonly string[], period: MovementPeriod): MovementRange[] {
  const buckets = new Map<string, MovementRange>();
  for (const date of [...new Set(dates)].sort()) {
    const key = bucketKey(date, period);
    const bucket = buckets.get(key);
    if (bucket) bucket.end = date;
    else buckets.set(key, { start: date, end: date });
  }
  return [...buckets.values()];
}

export function movementRangeIndices(buckets: readonly MovementRange[], range: MovementRange) {
  const nearest = (date: string, edge: keyof MovementRange) => {
    const containing = buckets.findIndex(({ start, end }) => start <= date && date <= end);
    if (containing >= 0) return containing;
    return buckets.reduce((best, bucket, index) =>
      Math.abs(Date.parse(bucket[edge]) - Date.parse(date)) < Math.abs(Date.parse(buckets[best][edge]) - Date.parse(date))
        ? index : best, 0);
  };
  const start = nearest(range.start, 'start');
  return { start, end: Math.max(start, nearest(range.end, 'end')) };
}
