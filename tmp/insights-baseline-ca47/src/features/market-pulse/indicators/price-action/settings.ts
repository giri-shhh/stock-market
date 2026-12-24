export const priceActionId = 'PRICE_ACTION_STRATEGY';

// Label, default, inclusive minimum, inclusive maximum, fractional values allowed.
export const numbers = {
  left: ['Swing left bars', 3, 1, 100],
  right: ['Swing right bars', 3, 1, 100],
  period: ['ATR period', 14, 1, 500],
  distance: ['Minimum swing distance (ATR)', 0.5, 0, 20, true],
  separation: ['Minimum bars between swings', 3, 1, 500],
  ticks: ['Equal price tolerance (ticks)', 1, 0, 100],
  range: ['Consolidation range (ATR)', 4, 0.1, 50, true],
  buffer: ['Breakout buffer (ATR)', 0.05, 0, 10, true],
  tolerance: ['Retest tolerance (ATR)', 0.15, 0, 10, true],
  displacement: ['Retest displacement (ATR)', 0.3, 0, 10, true],
  invalidation: ['Invalidation buffer (ATR)', 0.15, 0, 10, true],
  window: ['Retest window', 20, 1, 500],
  cluster: ['Zone clustering tolerance (ATR)', 0.25, 0, 5, true],
  padding: ['Zone padding (ATR)', 0.1, 0, 2, true],
  touches: ['Minimum zone touches', 2, 2, 50],
  independent: ['Bars between touches', 5, 1, 500],
  lookback: ['Zone lookback', 300, 5, 5000],
  zones: ['Maximum visible zones per side', 3, 1, 10],
  opacity: ['Zone opacity (%)', 10, 0, 60],
  font: ['Label font size', 12, 9, 18],
  width: ['Line width', 2, 1, 4],
  limit: ['Maximum historical annotations', 300, 5, 2000],
  spacing: ['Minimum label spacing (px)', 8, 0, 100],
} as const;
export const flags = {
  swings: ['Show swing labels', true], equal: ['Show equal highs and lows', true],
  bos: ['Show BOS', true], choch: ['Show CHoCH', true],
  support: ['Show support zones', true], resistance: ['Show resistance zones', true],
  retests: ['Show retests', true], extend: ['Extend breaks for retests', false],
  sweeps: ['Show liquidity sweeps', false], sweepLine: ['Connect swept levels', false],
  zigzag: ['Show ZigZag lines', false], badge: ['Show trend badge', true],
  legend: ['Show bottom legend', true], history: ['Show historical signals', true],
  current: ['Current session only', false], previous: ['Include previous session structure', true],
  provisional: ['Show provisional swings', false], volume: ['Enable volume confirmation', true],
  notify: ['Enable event notifications', false],
} as const;
export const colors = {
  up: ['Bullish structure', '#6EE7B7'], down: ['Bearish structure', '#FF7078'],
  bullBreak: ['Bullish BOS', '#6EE7B7'], bearBreak: ['Bearish BOS', '#FF7078'],
  change: ['CHoCH', '#FBBF24'], floor: ['Support', '#00ED68'], ceiling: ['Resistance', '#FF545B'],
  sweep: ['Liquidity sweep', '#C084FC'],
} as const;
export const presets: Record<string, [number, number]> = {
  '1m': [5, 0.8], '3m': [4, 0.65], '5m': [3, 0.5], '15m': [3, 0.5],
  '30m': [3, 0.4], '1h': [2, 0.4], '1D': [2, 0.35],
};
export const styles = ['Dashed', 'Solid', 'Dotted'] as const;
export type Options = Record<keyof typeof numbers, number> & Record<keyof typeof flags, boolean>
  & Record<keyof typeof colors, string> & { style: typeof styles[number] };
export const keys = <T extends object>(value: T) => Object.keys(value) as (keyof T)[];

export function validNumber(key: keyof typeof numbers, value: number) {
  const [, , min, max, decimal] = numbers[key];
  return Number.isFinite(value) && value >= min && value <= max && (decimal || Number.isInteger(value));
}

export function priceActionSettings(raw?: Partial<Options>): Options {
  const result = {} as Options;
  for (const key of keys(numbers)) {
    const value = raw?.[key];
    result[key] = value !== undefined && validNumber(key, value) ? value : numbers[key][1];
  }
  for (const key of keys(flags)) result[key] = typeof raw?.[key] === 'boolean' ? raw[key] : flags[key][1];
  for (const key of keys(colors)) {
    const value = raw?.[key];
    result[key] = typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value) ? value : colors[key][1];
  }
  result.style = raw?.style && styles.includes(raw.style) ? raw.style : 'Dashed';
  return result;
}
