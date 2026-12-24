import { useMarketResource } from './indexDataService';
import { istDate } from './marketFormat';
import type { MovementStock } from './niftyMovementModel';
import { getSpotJson } from './spotMarketTransport';
import { parseFinancials, parseMetrics } from './stockDataService';

export const movementGroupModes = ['Ungrouped', 'Sector', 'Growth', 'Strong Fundamentals', 'Strong Earnings', 'Dividend Yield'] as const;
export type MovementGroupMode = typeof movementGroupModes[number];
export type MetricMode = Exclude<MovementGroupMode, 'Ungrouped' | 'Sector'>;
export type MetricSource = 'financials' | 'fundamentals';

const rules = {
  Growth: { source: 'financials', cutoff: 10, labels: ['Revenue growth ≥10%', 'Revenue growth <10%'] },
  'Strong Fundamentals': { source: 'fundamentals', cutoff: 15, labels: ['Strong fundamentals', 'Other fundamentals'] },
  'Strong Earnings': { source: 'financials', cutoff: 10, labels: ['Strong earnings', 'Other earnings'] },
  'Dividend Yield': { source: 'fundamentals', cutoff: 2, labels: ['Dividend yield ≥2%', 'Dividend yield <2%'] },
} as const satisfies Record<MetricMode, { source: MetricSource; cutoff: number; labels: readonly [string, string] }>;

export function metricSource(mode: MovementGroupMode) {
  return mode === 'Ungrouped' || mode === 'Sector' ? null : rules[mode].source;
}

type Metrics = ReturnType<typeof parseMetrics>;
type Quarters = ReturnType<typeof parseFinancials>;
type CompanyBatch<T> = { rows: ReadonlyMap<string, T>; fetchedDate: string; failures: number };

function loadCompanies<T>(source: MetricSource, parse: (json: unknown) => T) {
  return async (key: string, signal: AbortSignal): Promise<CompanyBatch<T>> => {
    const ids = key.split(',');
    const rows = new Map<string, T>();
    let failures = 0;
    let index = 0;
    async function loadNext() {
      while (!signal.aborted && index < ids.length) {
        const id = ids[index++];
        try {
          const request = AbortSignal.any([signal, AbortSignal.timeout(3_500)]);
          const json = await getSpotJson(`/api/v1/market/upstox/stocks/${id}/${source}`, request);
          if (!Array.isArray(json)) throw new Error('Invalid company snapshot');
          rows.set(id, parse(json));
        } catch {
          failures++;
        }
      }
    }
    // Keep the existing per-company API and bound concurrent provider reads.
    await Promise.all(Array.from({ length: Math.min(6, ids.length) }, loadNext));
    return { rows, fetchedDate: istDate.format(Date.now()), failures };
  };
}

const loadRatios = loadCompanies('fundamentals', parseMetrics);
const loadReports = loadCompanies('financials', parseFinancials);

export function useMovementCompanyData(stocks: readonly MovementStock[], requested: ReadonlySet<MetricSource>) {
  const key = [...new Set(stocks.flatMap(({ stockId }) => stockId ?? []))].sort().join(',');
  const ratios = useMarketResource(requested.has('fundamentals') && key ? key : null, loadRatios, 3_600_000);
  const reports = useMarketResource(requested.has('financials') && key ? key : null, loadReports, 3_600_000);
  return { ratios, reports, hasStockIds: Boolean(key) };
}

function quarterMonth(period: string) {
  return Number(period.slice(0, 4)) * 12 + Number(period.slice(5, 7));
}

function reportClassification(mode: 'Growth' | 'Strong Earnings', quarters: Quarters, cutoff: number) {
  const latest = quarters.reduce<Quarters[number] | undefined>((newest, row) =>
    !newest || row.periodEnd > newest.periodEnd ? row : newest, undefined);
  if (!latest) return null;
  const prior = quarters.find((row) => quarterMonth(row.periodEnd) === quarterMonth(latest.periodEnd) - 3);
  if (!prior) return null;
  if (mode === 'Strong Earnings') {
    return prior.netProfit > 0 && latest.netProfit > 0 && (latest.netProfit - prior.netProfit) * 100 >= prior.netProfit * cutoff;
  }
  return prior.revenue <= 0 ? null : (latest.revenue - prior.revenue) * 100 >= prior.revenue * cutoff;
}

function ratioValue(row: Metrics[number] | undefined) {
  if (!row || !/^-?\d+(?:\.\d+)?%?$/.test(row.value)) return null;
  const value = Number(row.value.replace('%', ''));
  return Number.isFinite(value) ? value : null;
}

export function movementClassifications(mode: MetricMode, ratios?: CompanyBatch<Metrics>, reports?: CompanyBatch<Quarters>) {
  const { source, cutoff, labels } = rules[mode];
  const groups = new Map<string, string>();
  const dates = new Set<string>();
  if (source === 'financials' && reports && (mode === 'Growth' || mode === 'Strong Earnings')) {
    for (const [id, rows] of reports.rows) {
      const meets = reportClassification(mode, rows, cutoff);
      if (meets === null) continue;
      groups.set(id, labels[meets ? 0 : 1]);
      dates.add(reports.fetchedDate);
    }
  } else if (ratios) {
    for (const [id, rows] of ratios.rows) {
      const primary = rows.find(({ label }) => label === (mode === 'Dividend Yield' ? 'Dividend yield' : 'ROE'));
      const value = ratioValue(primary);
      const pe = rows.find(({ label }) => label === 'P/E');
      const priceToEarnings = ratioValue(pe);
      const dividend = mode === 'Dividend Yield';
      if (value === null || (dividend ? value < 0 : priceToEarnings === null)) continue;
      const meets = value >= cutoff && (dividend || (priceToEarnings ?? 0) > 0);
      groups.set(id, labels[meets ? 0 : 1]);
      for (const row of dividend ? [primary] : [primary, pe]) {
        dates.add(row?.fetchedAt ? istDate.format(row.fetchedAt) : ratios.fetchedDate);
      }
    }
  }
  return { groups, dates: [...dates].sort(), failures: (source === 'financials' ? reports : ratios)?.failures ?? 0 };
}

export interface MovementGroup { label: string; stocks: MovementStock[] }

export function groupMovementStocks(stocks: readonly MovementStock[], mode: Exclude<MovementGroupMode, 'Ungrouped'>,
  classifications?: ReadonlyMap<string, string>): MovementGroup[] {
  const groups = new Map<string, MovementStock[]>();
  for (const stock of stocks) {
    const label = mode === 'Sector' ? stock.sector?.trim() || 'Unclassified'
      : (stock.stockId && classifications?.get(stock.stockId)) || 'No data';
    const group = groups.get(label) ?? [];
    group.push(stock);
    groups.set(label, group);
  }
  return [...groups].map(([label, members]) => ({ label, stocks: members.sort((a, b) =>
    a.symbol.localeCompare(b.symbol, 'en') || a.id.localeCompare(b.id, 'en')) }))
    .sort((a, b) => b.stocks.length - a.stocks.length || a.label.localeCompare(b.label, 'en'));
}
