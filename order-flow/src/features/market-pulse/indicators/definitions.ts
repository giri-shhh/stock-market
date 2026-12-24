import { bookSettings, type BookSettings } from './bookSettings';
import { priceActionId, priceActionSettings, type Options } from './price-action/settings';
import { validPeriod } from './calculations';
import { maxPivotSets, pivotSettings, type PivotSettings } from './pivots';
import { atrStudy, bollingerStudy, emaStudy, macdStudy, rsiStudy, smaStudy, supertrendStudy, volumeStudy, vwapStudy,
  type StudyCalculation } from './studies';

interface Parameter {
  id: string;
  label: string;
  default: number;
  decimal?: boolean;
}

export interface IndicatorOutput {
  label: string;
  kind: 'line' | 'histogram' | 'trend';
  color?: string;
}

export interface IndicatorDefinition {
  id: string;
  version: number;
  name: string;
  abbreviation: string;
  aliases: readonly string[];
  source?: string;
  category?: string;
  parameters: readonly Parameter[];
  outputs: readonly IndicatorOutput[];
  pane: 'price' | 'lower';
  range?: { min: number; max: number; guides: readonly number[] };
  needsVolume?: boolean;
  intradayOnly?: boolean;
  bandFill?: boolean;
  pivot?: boolean;
  colors: readonly string[];
  maxInstances?: number;
  create?: (period: number, settings: IndicatorSettings) => StudyCalculation;
  warmup?: (period: number, settings: IndicatorSettings) => number;
}

export type IndicatorSettings = Record<string, number>;
const length = (value: number): Parameter => ({ id: 'period', label: 'Length', default: value });
const multiplier = (value: number): Parameter => ({ id: 'multiplier', label: 'Multiplier', default: value, decimal: true });
const line = (label: string, color?: string): IndicatorOutput => ({ kind: 'line', label, color });

export const indicatorDefinitions: readonly IndicatorDefinition[] = [
  {
    id: 'ema', version: 1, name: 'Exponential Moving Average', abbreviation: 'EMA', aliases: ['exponential average'],
    source: 'Close', parameters: [length(9)], outputs: [line('EMA')],
    pane: 'price', colors: ['#ffb800', '#60aaff'], maxInstances: 2, create: emaStudy,
  },
  {
    id: 'rsi', version: 1, name: 'Relative Strength Index', abbreviation: 'RSI', aliases: ['relative strength'],
    source: 'Close', parameters: [length(14)], outputs: [line('RSI')],
    pane: 'lower', range: { min: 0, max: 100, guides: [30, 50, 70] }, colors: ['#c879fa'], create: rsiStudy,
  },
  {
    id: 'sma', version: 1, name: 'Moving Average', abbreviation: 'MA', aliases: ['SMA', 'simple moving average'],
    source: 'Close', parameters: [length(9)], outputs: [line('MA')],
    pane: 'price', colors: ['#60aaff'], create: smaStudy,
  },
  {
    id: 'bollinger', version: 1, name: 'Bollinger Bands', abbreviation: 'BB', aliases: ['bands', 'standard deviation'],
    source: 'Close', parameters: [length(20), multiplier(2)], outputs: [line('Upper'), line('Basis'), line('Lower')],
    pane: 'price', bandFill: true, colors: ['#6194f8'], create: (period, settings) => bollingerStudy(period, settings.multiplier),
  },
  {
    id: 'supertrend', version: 1, name: 'Supertrend', abbreviation: 'Supertrend', aliases: ['trend', 'ATR bands'],
    source: 'HL2', parameters: [{ ...length(10), label: 'ATR length' }, multiplier(3)], outputs: [{ kind: 'trend', label: 'Supertrend' }],
    pane: 'price', colors: ['#32c995'], create: (period, settings) => supertrendStudy(period, settings.multiplier),
  },
  {
    id: 'volume', version: 1, name: 'Volume', abbreviation: 'Volume', aliases: ['traded volume'],
    parameters: [], outputs: [{ kind: 'histogram', label: 'Volume' }], pane: 'price',
    needsVolume: true, colors: ['#32c995'], create: () => volumeStudy, warmup: () => 0,
  },
  {
    id: 'vwap', version: 1, name: 'Session VWAP', abbreviation: 'VWAP', aliases: ['volume weighted average price'],
    source: 'HLC3', parameters: [], outputs: [line('VWAP')], pane: 'price', needsVolume: true,
    intradayOnly: true, colors: ['#26bfc3'], create: vwapStudy, warmup: () => 0,
  },
  {
    id: 'macd', version: 1, name: 'Moving Average Convergence Divergence', abbreviation: 'MACD', aliases: ['histogram'],
    source: 'Close', parameters: [{ id: 'fast', label: 'Fast length', default: 12 },
      { ...length(26), label: 'Slow length' }, { id: 'signal', label: 'Signal length', default: 9 }],
    outputs: [{ kind: 'histogram', label: 'Histogram' }, line('MACD'), line('Signal', '#ff9a52')],
    pane: 'lower', colors: ['#6194f8'], create: (period, settings) => macdStudy(settings.fast, period, settings.signal),
    warmup: (period, settings) => period + settings.signal - 1,
  },
  {
    id: 'atr', version: 1, name: 'Average True Range', abbreviation: 'ATR', aliases: ['Wilder ATR', 'volatility'],
    parameters: [length(14)], outputs: [line('ATR')], pane: 'lower', colors: ['#ff9a52'], create: atrStudy,
  },
  {
    id: 'order-book', version: 1, name: 'Order Book', abbreviation: 'OBI',
    aliases: ['market depth', 'liquidity', 'walls', 'imbalance', 'heatmap'],
    parameters: [], outputs: [], pane: 'price', colors: ['#00ed68'],
  },
  {
    id: priceActionId, version: 1, name: 'Price Action Strategy', abbreviation: 'PAS', category: 'Market Structure',
    aliases: ['price action', 'market structure', 'smart money', 'BOS', 'CHoCH', 'support resistance', 'PA'],
    parameters: [], outputs: [], pane: 'price', colors: ['#6EE7B7'],
  },
  {
    id: 'pivots', version: 1, name: 'Pivot Points Standard', abbreviation: 'Pivots',
    aliases: ['pivots', 'traditional pivots', 'support', 'resistance'],
    parameters: [{ id: 'period', label: 'Pivot sets', default: 3 }], outputs: [], pane: 'price',
    pivot: true, colors: ['#ffab42'],
  },
];

export interface IndicatorInstance {
  book?: BookSettings;
  layout?: string;
  id: string;
  definitionId: string;
  definitionVersion: number;
  period: number;
  settings?: IndicatorSettings;
  fill?: boolean;
  pivot?: PivotSettings;
  priceAction?: Options;
  color: string;
  visible: boolean;
  pane: IndicatorDefinition['pane'];
}

export function indicatorDefinition(id: string) {
  return indicatorDefinitions.find((definition) => definition.id === id);
}

export function indicatorSettings(definition: IndicatorDefinition, settings?: IndicatorSettings): IndicatorSettings {
  return Object.fromEntries(definition.parameters.filter(({ id }) => id !== 'period')
    .map(({ id, default: fallback }) => [id, settings?.[id] ?? fallback]));
}

export function settingsError(definition: IndicatorDefinition, period: number, settings: IndicatorSettings) {
  for (const parameter of definition.parameters) {
    const value = parameter.id === 'period' ? period : settings[parameter.id];
    const valid = parameter.decimal ? Number.isFinite(value) && value > 0 : validPeriod(value);
    if (!valid) return `${parameter.label} must be a positive ${parameter.decimal ? 'number' : 'whole number'}.`;
  }
  if (definition.id === 'macd' && settings.fast >= period) return 'Fast length must be less than slow length.';
  if (definition.pivot && period > maxPivotSets) return `Choose up to ${maxPivotSets} pivot sets.`;
}

export function indicatorTitle(definition: IndicatorDefinition, instance: IndicatorInstance) {
  if (definition.pivot) return `Pivots Traditional ${instance.pivot?.timeframe ?? 'Auto'} ${instance.period}`;
  if (!definition.parameters.length) return definition.name;
  const lengths = definition.parameters.map(({ id }) => id === 'period' ? instance.period : instance.settings?.[id]);
  return `${definition.abbreviation} ${lengths.join('/')}`;
}

export function createIndicator(definition: IndicatorDefinition, instances: IndicatorInstance[], id?: string): IndicatorInstance {
  const used = instances.filter((instance) => instance.definitionId === definition.id);
  const settings = indicatorSettings(definition);
  return {
    id: id ?? `${definition.id}-${crypto.getRandomValues(new Uint32Array(2)).join('-')}`,
    definitionId: definition.id, definitionVersion: definition.version,
    period: definition.parameters.find((parameter) => parameter.id === 'period')?.default ?? 1,
    ...(Object.keys(settings).length && { settings }),
    ...(definition.bandFill && { fill: true }),
    ...(definition.id === priceActionId && { priceAction: priceActionSettings() }),
    ...(definition.id === 'order-book' && { book: bookSettings() }),
    ...(definition.pivot && { pivot: pivotSettings(undefined) }),
    color: definition.colors.find((color) => used.every((item) => item.color !== color)) ?? definition.colors[0],
    visible: true, pane: definition.pane,
  };
}

export function parseIndicators(raw: unknown): IndicatorInstance[] | undefined {
  if (!Array.isArray(raw)) return;
  const instances: IndicatorInstance[] = [];
  for (const item of raw) {
    if (!item || typeof item.id !== 'string' || !item.id || instances.some(({ id }) => id === item.id)) continue;
    const definition = indicatorDefinition(item.definitionId);
    if (!definition || item.definitionVersion !== definition.version || item.pane !== definition.pane
      || !validPeriod(item.period) || typeof item.visible !== 'boolean' || typeof item.color !== 'string'
      || !/^#[0-9a-f]{6}$/i.test(item.color)) continue;
    const settings = indicatorSettings(definition, item.settings);
    if (settingsError(definition, item.period, settings)) continue;
    const layout = definition.id === 'order-book' && ['side', 'stacked', 'three', 'four', 'options'].includes(item.layout)
      ? item.layout as string : undefined;
    if (instances.filter(instance => instance.definitionId === definition.id && instance.layout === layout).length >= (definition.maxInstances ?? 1)) continue;
    instances.push({ id: item.id, definitionId: definition.id, definitionVersion: definition.version,
      period: item.period, color: item.color, visible: item.visible, pane: item.pane,
      ...(Object.keys(settings).length && { settings }),
      ...(definition.bandFill && { fill: typeof item.fill === 'boolean' ? item.fill : true }),
      ...(definition.id === priceActionId && { priceAction: priceActionSettings(item.priceAction) }),
      ...(definition.id === 'order-book' && { book: bookSettings(item.book), layout }),
      ...(definition.pivot && { pivot: pivotSettings(item.pivot) }),
    });
  }
  return instances;
}

const presetOrder = ['volume', 'bollinger', 'supertrend', 'sma', 'ema', 'vwap', 'macd', 'atr', 'rsi'];

export function niftyIntradayPreset() {
  return presetOrder.map((id) => createIndicator(indicatorDefinition(id)!, [], `nifty-intraday-${id}`));
}

export type PaneSizes = Record<string, number>;

export function parsePaneSizes(raw: unknown): PaneSizes | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
  return Object.fromEntries(Object.entries(raw).filter(([, factor]) =>
    typeof factor === 'number' && Number.isFinite(factor) && factor > 0));
}
