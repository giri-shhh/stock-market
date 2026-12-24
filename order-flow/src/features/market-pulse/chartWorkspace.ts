import { useState } from 'react';
import { useRemembered } from '@/lib/remembered';
import { deltaPricePrecision, type DeltaDataService, type DeltaProduct } from './deltaDataService';
import { niftyTimeframes, usTimeframes, type NiftyTimeframe } from './indicators/niftyCandles';
import { optionIntervals, type NiftyOption } from './niftyOptionChart';
import { parseMcxId } from './mcxDataService';
import { overviewIntervals, type OverviewInstrument } from './overviewChartData';

export const chartSlots = ['primary', 'second', 'third', 'fourth'] as const;
export type ChartSlotId = typeof chartSlots[number];

export const chartLayouts = {
  single: { label: 'Single chart', count: 1 },
  side: { label: 'Two side by side', count: 2 },
  stacked: { label: 'Two stacked', count: 2 },
  three: { label: 'One above two', count: 3 },
  four: { label: 'Four in a 2×2 grid', count: 4 },
} as const;
export type ChartLayout = keyof typeof chartLayouts;
export type ChartSync = Record<'crosshair' | 'interval' | 'symbol' | 'dateRange', boolean>;

type InstrumentSelection = { id: string; option?: NiftyOption; delta?: DeltaProduct };
interface SlotSelection {
  instrument?: InstrumentSelection;
  timeframe: NiftyTimeframe;
}
interface WorkspaceSnapshot {
  version: 1;
  layout: ChartLayout;
  optionsPreset: boolean;
  active: ChartSlotId;
  slots: Record<ChartSlotId, SlotSelection>;
  sync: ChartSync;
  optionsSync?: ChartSync;
}

export const workspacePreference = 'marketPulse:chartWorkspace:v1';
const generalSync: ChartSync = { crosshair: false, interval: false, symbol: false, dateRange: false };
const optionsDefaults: ChartSync = { ...generalSync, crosshair: true, interval: true };
const initialWorkspace: WorkspaceSnapshot = {
  version: 1, layout: 'single', optionsPreset: false, active: 'primary', sync: generalSync,
  slots: { primary: { timeframe: '1m' }, second: { timeframe: '1m' }, third: { timeframe: '1m' }, fourth: { timeframe: '1m' } },
};

function record(raw: unknown): Record<string, unknown> {
  return raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
}

function validDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value);
  return Number.isFinite(+date) && date.toISOString().slice(0, 10) === value;
}

function optionInstrument(contract: NiftyOption): OverviewInstrument {
  return {
    kind: 'nifty-option', contract, id: `${contract.provider}:${contract.key}:${contract.expiry}`,
    label: `NIFTY ${contract.strike} ${contract.side === 'call' ? 'CE' : 'PE'} · ${contract.expiry}`,
    selectorLabel: `NIFTY ${contract.strike.toLocaleString('en-IN')} ${contract.side === 'call' ? 'CE' : 'PE'} · ${new Date(contract.expiry).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })}`,
    unit: 'INR', precision: 2,
  };
}

function parseInstrument(raw: unknown): InstrumentSelection | undefined {
  const { id, option, delta } = record(raw);
  if (typeof id !== 'string') return;
  if (id.startsWith('upstox:')) {
    const { provider, key, expiry, strike, side } = record(option);
    if (provider !== 'upstox' || typeof key !== 'string' || !/^NSE_FO\|\d{1,15}$/.test(key)
      || !validDate(expiry) || typeof strike !== 'number' || !Number.isFinite(strike) || strike <= 0
      || (side !== 'call' && side !== 'put')) return;
    const contract: NiftyOption = { provider, key, expiry, strike, side };
    return id === optionInstrument(contract).id ? { id, option: contract } : undefined;
  }
  if (id.startsWith('delta-india:')) {
    const { id: productId, underlying, symbol, type, expiry, strike, quoteCurrency, tickSize } = record(delta);
    if (typeof productId !== 'number' || !Number.isSafeInteger(productId) || productId <= 0 || id !== `delta-india:${productId}`
      || typeof underlying !== 'string' || !/^[a-z0-9-]{1,40}$/i.test(underlying)
      || typeof symbol !== 'string' || !symbol.trim() || symbol.length > 100
      || (type !== 'call_options' && type !== 'put_options' && type !== 'perpetual_futures' && type !== 'futures')) return;
    return { id, delta: {
      id: productId, underlying, symbol, type, expiry: validDate(expiry) ? expiry : null,
      strike: typeof strike === 'number' && Number.isFinite(strike) ? strike : null,
      quoteCurrency: typeof quoteCurrency === 'string' && /^[a-z]{1,12}$/i.test(quoteCurrency) ? quoteCurrency : null,
      tickSize: typeof tickSize === 'number' && Number.isFinite(tickSize) && tickSize > 0 ? tickSize : null,
      contractSize: null, contractUnit: null, fundingIntervalSeconds: null, referenceIndex: null,
    } };
  }
  if (parseMcxId(id) || /^us-[a-z][a-z0-9]{0,9}\.[a-z0-9]{1,4}$/i.test(id)
    || /^[a-z0-9][a-z0-9_-]{0,119}$/i.test(id)) return { id };
}

function parseSync(raw: unknown, defaults: ChartSync): ChartSync {
  const values = record(raw);
  return {
    crosshair: typeof values.crosshair === 'boolean' ? values.crosshair : defaults.crosshair,
    interval: typeof values.interval === 'boolean' ? values.interval : defaults.interval,
    symbol: typeof values.symbol === 'boolean' ? values.symbol : defaults.symbol,
    dateRange: typeof values.dateRange === 'boolean' ? values.dateRange : defaults.dateRange,
  };
}

export function parseWorkspace(raw: unknown): WorkspaceSnapshot | undefined {
  const saved = record(raw);
  if (saved.version !== 1) return;
  const optionsPreset = saved.optionsPreset === true;
  const template = (Object.keys(chartLayouts) as ChartLayout[]).find((id) => id === saved.layout);
  const layout = optionsPreset ? 'three' : template ?? 'single';
  const active = chartSlots.slice(0, chartLayouts[layout].count).find((id) => id === saved.active) ?? 'primary';
  const slots = { ...initialWorkspace.slots };
  const savedSlots = record(saved.slots);
  for (const id of chartSlots) {
    const entry = record(savedSlots[id]);
    let instrument = parseInstrument(entry.instrument);
    const supported = instrument?.option && !(optionsPreset && id === 'primary') ? optionIntervals : instrument?.id.startsWith('us-') ? usTimeframes : niftyTimeframes;
    let timeframe = entry.timeframe === '1h' && !instrument?.option && !optionsPreset ? '1h' as const
      : supported.find((value) => value === entry.timeframe) ?? (optionsPreset ? '15m' : '1m');
    if (optionsPreset && id === 'primary') instrument = { id: 'nifty-50' };
    if (optionsPreset && (id === 'second' || id === 'third') &&
      instrument?.option?.side !== (id === 'second' ? 'call' : 'put')) {
      instrument = undefined;
      timeframe = '15m';
    }
    slots[id] = { instrument, timeframe };
  }
  return { version: 1, layout, active, optionsPreset, slots, sync: parseSync(saved.sync, generalSync),
    optionsSync: optionsPreset || saved.optionsSync ? { ...parseSync(saved.optionsSync, optionsDefaults), symbol: false } : undefined };
}

function instrumentSelection(instrument: OverviewInstrument): InstrumentSelection {
  return { id: instrument.id, option: instrument.kind === 'nifty-option' ? instrument.contract : undefined,
    delta: instrument.kind === 'delta' ? instrument.product : undefined };
}

export function resolveWorkspaceInstrument(selection: InstrumentSelection | undefined, instruments: OverviewInstrument[],
  service: DeltaDataService): OverviewInstrument | undefined {
  if (!selection) return;
  if (selection.option) return optionInstrument(selection.option);
  if (selection.delta) {
    const product = selection.delta;
    return { kind: 'delta', id: selection.id, label: `${product.symbol} · Delta India`,
      unit: product.quoteCurrency ?? '', precision: deltaPricePrecision(product.tickSize), product, service };
  }
  return instruments.find(({ id }) => id === selection.id);
}

export function useChartWorkspace(preference = workspacePreference, inlineLayouts = false) {
  const [expanded, setExpanded] = useState(false);
  const [narrow, setNarrow] = useState(false);
  const [saved, save] = useRemembered(preference, parseWorkspace, initialWorkspace);
  const { layout, active, optionsPreset, slots } = saved;
  const inlineLayout = inlineLayouts && layout !== 'single';
  const layoutSlots = chartSlots.slice(0, chartLayouts[expanded || inlineLayout ? layout : 'single'].count);
  const visibleSlots = expanded && narrow ? [active] : layoutSlots;
  const sync = optionsPreset ? saved.optionsSync ?? optionsDefaults : saved.sync;

  function open(instrument: OverviewInstrument, timeframe: NiftyTimeframe) {
    save((current) => current.slots.primary.instrument && (!inlineLayouts || current.layout !== 'single') ? current : {
      ...current, slots: { ...current.slots, primary: { instrument: instrumentSelection(instrument), timeframe } },
    });
    setExpanded(true);
  }

  function setActive(next: ChartSlotId) {
    save((current) => current.active === next ? current : { ...current, active: next });
  }

  function chooseLayout(next: ChartLayout, inline?: { instrument: OverviewInstrument; timeframe: NiftyTimeframe }) {
    save((current) => ({ ...current, optionsPreset: false, layout: next,
      active: chartSlots.indexOf(current.active) < chartLayouts[next].count ? current.active : 'primary',
      slots: inline && (inlineLayouts || !current.slots.primary.instrument) ? {
        ...current.slots, primary: { instrument: instrumentSelection(inline.instrument), timeframe: inline.timeframe },
      } : current.slots,
    }));
  }

  function chooseOptions(option?: NiftyOption) {
    const target = option?.side === 'call' ? 'second' : 'third';
    save((current) => {
      const leg = (id: 'second' | 'third', side: NiftyOption['side']) => {
        const previous = current.slots[id];
        const compatible = previous.instrument?.option?.side === side;
        const primary = current.slots.primary.timeframe;
        const timeframe: NiftyTimeframe = current.optionsPreset && current.optionsSync?.interval && optionIntervals.includes(primary)
          ? primary : '15m';
        return { timeframe: compatible ? previous.timeframe : timeframe,
          instrument: option && target === id ? instrumentSelection(optionInstrument(option)) : compatible ? previous.instrument : undefined };
      };
      return { ...current, layout: 'three', optionsPreset: true, active: option ? target : current.optionsPreset ? current.active : 'primary',
        optionsSync: current.optionsSync ?? optionsDefaults,
        slots: { ...current.slots,
          primary: { instrument: { id: 'nifty-50' }, timeframe: current.optionsPreset ? current.slots.primary.timeframe : '15m' },
          second: leg('second', 'call'), third: leg('third', 'put'),
        },
      };
    });
  }

  function setSync(flag: keyof ChartSync, enabled: boolean) {
    save((current) => current.optionsPreset
      ? flag === 'symbol' ? current : { ...current, optionsSync: { ...current.optionsSync ?? optionsDefaults, [flag]: enabled } }
      : { ...current, sync: { ...current.sync, [flag]: enabled } });
  }

  function changeTimeframe(ids: ChartSlotId[], timeframe: NiftyTimeframe) {
    save((current) => {
      const next = { ...current.slots };
      for (const id of ids) next[id] = { ...next[id], timeframe };
      return { ...current, slots: next };
    });
  }

  function changeInstrument(ids: ChartSlotId[], instrument: OverviewInstrument, active: ChartSlotId) {
    save((current) => {
      const next = { ...current.slots };
      const intervals = overviewIntervals(instrument);
      const selected = instrumentSelection(instrument);
      for (const id of ids) next[id] = { instrument: selected,
        timeframe: intervals.includes(next[id].timeframe) ? next[id].timeframe : intervals[0] ?? next[id].timeframe };
      return { ...current, slots: next, active };
    });
  }

  return { expanded, open, setExpanded, layout, inlineLayouts, inlineLayout, chooseLayout, narrow, setNarrow, active, setActive,
    slots, layoutSlots, visibleSlots, optionsPreset, chooseOptions, sync, setSync, changeTimeframe, changeInstrument };
}
