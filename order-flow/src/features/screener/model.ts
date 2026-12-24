import { useEffect, useState } from 'react';

export interface Stock {
  id: string; symbol: string; company?: string; sector?: string; isin: string; quoteId: string;
  exchange: 'NSE' | 'BSE'; stale?: boolean; supported?: boolean; timestamp?: number; spark?: number[];
  price?: number; changePct?: number; marketCap?: number; fundamentalsAt?: number; technicalDate?: string;
  [key: string]: string | number | boolean | number[] | undefined;
}
export interface Metric { id: string; label: string; group: string; numeric: boolean }
export interface Range { min: number; max: number; options?: string[] }
export type Ranges = Record<string, Range>;
export interface Page { rows: Stock[]; ranges: Ranges; loading: boolean; total: number }
export interface Sort { metric: string; direction: 'ASC' | 'DESC' }
export type Filters = Record<string, [number, number] | string>;
export interface Mapping {
  x: string; y: string; z: string; size: string; color: string;
  log: boolean; clip: boolean; auto: boolean; threshold: number; intensity: number;
}
export interface Config {
  universe: string; search: string; filters: Filters; sort: Sort[]; hidden: string[]; widths: Record<string, number>;
  mapping: Mapping; plot: boolean; panels: { filters: boolean; insight: boolean }; height: number;
  selection?: string | null; range: string; move: string;
}
export type Update = (patch: Partial<Config>) => void;
export const defaults: Config = {
  universe: 'NSE', search: '', filters: {}, sort: [{ metric: 'marketCap', direction: 'DESC' }],
  hidden: ['pb', 'roe', 'eps', 'rsi', 'volume'], widths: {}, height: 0, plot: true,
  panels: { filters: true, insight: true }, range: '1D', move: '',
  mapping: { x: 'pe', y: 'roce', z: 'revenue', size: 'marketCap', color: 'changePct',
    log: false, clip: false, auto: false, threshold: 1, intensity: 1 },
};

export function request(config: Config, members: string[]) {
  const { universe, filters, search, sort, move } = config;
  return JSON.stringify({ universe, search, sort, size: 10000, members, filters: [
    ...Object.entries(filters).map(([metric, value]) => typeof value === 'string'
      ? { metric, operator: 'EQ', value } : { metric, operator: 'BETWEEN', min: value[0], max: value[1] }),
    ...(move ? [{ metric: 'changePct', operator: move === 'up' ? 'GT' : 'LT', value: 0 }] : []),
  ] });
}
export const api = '/api/v1/screener/';
export async function read<T>(path: string, signal: AbortSignal): Promise<T> {
  const response = await fetch(api + path, { signal });
  if (!response.ok) throw new Error('Unavailable');
  return response.json();
}
export function useResults(body: string | null) {
  const [attempt, retry] = useState(0);
  const [state, set] = useState<{ key?: string; page?: Page; failed?: boolean }>({});
  useEffect(() => {
    if (!body) return;
    const control = new AbortController();
    const load = async () => {
      let delay = 10000;
      try {
        const response = await fetch(api + 'search', { method: 'POST', headers: { 'Content-Type': 'application/json' },
          signal: AbortSignal.any([control.signal, AbortSignal.timeout(30000)]), body });
        if (!response.ok) throw new Error();
        const page: Page = await response.json();
        if (!Array.isArray(page.rows)) throw new Error();
        if (page.loading) delay = 1200;
        if (!control.signal.aborted) set({ key: body, page });
      } catch {
        if (!control.signal.aborted) set(old => ({ key: body, failed: true, page: old.key === body ? old.page : undefined }));
      }
      if (!control.signal.aborted) timer = setTimeout(load, delay);
    };
    let timer = setTimeout(load, 250);
    return () => { clearTimeout(timer); control.abort(); };
  }, [body, attempt]);
  return { page: body ? state.page : undefined, pending: body !== state.key || state.page?.loading,
    failed: state.failed && state.key === body, retry: () => retry(n => n + 1) };
}

export function restoreScreen(raw: string): Config {
  const input = JSON.parse(raw);
  const object = (v: unknown) => !!v && typeof v === 'object' && !Array.isArray(v);
  const text = (v: unknown) => typeof v === 'string';
  if (!object(input) || !object(input.mapping) || !object(input.panels) || !object(input.widths)
    || !object(input.filters) || !Object.values(input.filters).every(v => text(v) ||
      Array.isArray(v) && v.length === 2 && v.every(Number.isFinite) && v[0] <= v[1])
    || !Array.isArray(input.sort) || !input.sort.every((s: Sort) => s && text(s.metric) && ['ASC','DESC'].includes(s.direction))
    || !Array.isArray(input.hidden) || !input.hidden.every(text) || !Object.values(input.widths).every(Number.isFinite)
    || !Object.entries(defaults.mapping).every(([key,v]) => typeof input.mapping[key] === typeof v)
    || ![input.universe,input.search,input.range,input.move].every(text) || typeof input.plot !== 'boolean'
    || !Number.isFinite(input.height)) throw new Error('Invalid screen');
  return input;
}

const signed = new Set(['change', 'changePct', 'week', 'month', 'quarter', 'half', 'year', 'revenue', 'profit', 'eps']);
const currency = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const number = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 });
const whole = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 });
export const tone = (key: string, value: unknown) => signed.has(key) && typeof value === 'number' && value
  ? value > 0 ? 'sc-up' : 'sc-down' : '';
export function display(row: Stock, key: string) {
  const value = row[key];
  if (typeof value !== 'number') return value == null ? '—' : String(value);
  if (key === 'price') return '₹' + currency.format(value);
  if (key === 'marketCap') return whole.format(value);
  return (signed.has(key) && value > 0 ? '+' : '') + (signed.has(key) ? currency : number).format(value)
    + (signed.has(key) && key !== 'change' || ['roe', 'roce', 'yield'].includes(key) ? '%' : '');
}
