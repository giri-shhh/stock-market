import { useEffect, useState } from 'react';

export const mutualFundApi = '/api/v1/market/mutual-funds';
export const mutualFundUrl = (code: number) => `/mutual-funds/${code}`;

export interface Fund {
  schemeCode: number;
  name: string;
  fundHouse: string | null;
  isin: string | null;
  reinvestIsin: string | null;
  category: string | null;
  subcategory: string | null;
  plan: string | null;
  option: string | null;
  active: boolean | null;
  navDate: string | null;
  nav: number | null;
  dayChange: number | null;
  oneYear: number | null;
}

export interface FundPage {
  items: Fund[];
  total: number;
  page: number;
  size: number;
  latestNavDate: string | null;
  catalogReady: boolean;
}

export interface Category { slug: string; category: string; subcategory: string; schemeCount: number }
export interface NavPoint { date: string; nav: number }
export interface FundHolding {
  name: string; instrument: string | null; sector: string | null; weight: number; stockSearchId?: string | null;
}
export interface FundHoldings {
  sourceSchemeCode: number;
  sourceId: string;
  asOf: string;
  items: FundHolding[];
}

interface Risk { volatility: number; maxDrawdown: number }
export interface FundDetail {
  fund: Fund;
  facts: { structure: string | null; launchDate: string | null; averageAumCrore: number | null;
    aumPeriod: string | null; aumPeriodEnd: string | null } | null;
  history: NavPoint[];
  performance: { oneYear: number | null; threeYear: number | null; fiveYear: number | null;
    range: { low: number; high: number } | null; risk: Risk | null };
  peers: { count: number; volatility: number | null; maxDrawdown: number | null };
  cached: boolean;
}

export function useFundResource<T>(path: string | null, interval = 0) {
  const [attempt, setAttempt] = useState(0);
  const [record, setRecord] = useState<{ path: string; value?: T; status?: number }>();
  useEffect(() => {
    if (path === null) return;
    const controller = new AbortController();
    async function load(currentPath: string) {
      try {
        const response = await fetch(mutualFundApi + currentPath, { cache: 'no-store',
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(25_000)]) });
        if (!response.ok) {
          if (!controller.signal.aborted) setRecord({ path: currentPath, status: response.status });
          return;
        }
        const value = await response.json() as T;
        if (!controller.signal.aborted) setRecord({ path: currentPath, value });
      } catch {
        if (!controller.signal.aborted) setRecord({ path: currentPath, status: 503 });
      }
    }
    void load(path);
    const timer = interval ? window.setInterval(() => void load(path), interval) : undefined;
    return () => { controller.abort(); if (timer !== undefined) window.clearInterval(timer); };
  }, [path, attempt, interval]);
  const current = path === null || record?.path !== path ? undefined : record;
  return { value: current?.value, status: current?.status,
    retry: () => { setRecord(undefined); setAttempt((previous) => previous + 1); } };
}
