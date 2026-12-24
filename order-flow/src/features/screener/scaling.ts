import type { Mapping, Stock } from './model';

export function scale(values: number[], log: boolean, clip: boolean) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  const trim = clip ? Math.floor(sorted.length * .02) : 0;
  const min = sorted[trim] ?? 0, max = sorted[sorted.length - 1 - trim] ?? 1;
  const logarithmic = log && min > 0 && min !== max;
  const map = (n: number) => logarithmic ? Math.log(n) : n;
  const start = map(min), span = map(max) - start;
  return {
    min, max, logarithmic,
    at: (n: number) => !span ? .5 : (map(Math.max(min, Math.min(max, n))) - start) / span,
    original: (t: number) => logarithmic ? Math.exp(start + span * t) : start + span * t,
  };
}
export function radius(value: number | undefined, max: number) {
  return value == null || max <= 0 ? .064 : Math.max(.064, Math.min(.54, .54 * Math.cbrt(Math.abs(value) / max)));
}
export function color(value: number | string | undefined, threshold: number, limit: number) {
  if (typeof value === 'string') {
    let hash = 0;
    for (const c of value) hash = (hash * 31 + c.charCodeAt(0)) | 0;
    return 'hsl(' + Math.abs(hash % 360) + ',70%,53%)';
  }
  if (value == null || Math.abs(value) <= threshold) return '#92989a';
  const intensity = .55 + .45 * Math.min(1, Math.abs(value) / (limit || 1));
  return '#' + (value > 0 ? [0, 237, 104] : [255, 84, 91])
    .map(c => Math.round(c * intensity).toString(16).padStart(2, '0')).join('');
}
export function scatter(rows: Stock[], m: Mapping) {
  const keys = [m.x, m.y, m.z];
  const visible = rows.filter(row => keys.every(key => Number.isFinite(row[key])));
  const domains = keys.map(key => scale(visible.map(row => Number(row[key])), m.log, m.clip));
  const max = Math.max(0, ...visible.map(row => Math.abs(Number(row[m.size] ?? 0))));
  const score = m.color.endsWith('Score');
  const measure = (row: Stock) => {
    const v = row[m.color];
    return typeof v === 'number' ? v - (score ? 50 : 0) : v as string | undefined;
  };
  const limit = scale(visible.map(row => Math.abs(Number(measure(row)))), false, true).max / m.intensity;
  const points = visible.map(row => {
    const [x, y, z] = domains.map((axis, i) => axis.at(Number(row[keys[i]])));
    return { row, index: -1, x: x * 12 - 6, y: z * 5 - 2.5, z: 6 - y * 12,
      r: radius(row[m.size] as number | undefined, max),
      tint: color(measure(row), m.threshold, limit) };
  });
  return { keys, domains, points, excluded: rows.length - visible.length };
}
