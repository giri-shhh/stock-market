import { useEffect, useState } from 'react';
import { getSpotJson, number, object } from './spotMarketTransport';

export const treasurySeries = [
  { id: 'DGS10', label: 'US 10Y', unit: 'PERCENT' },
  { id: 'DGS2', label: 'US 2Y', unit: 'PERCENT' },
  { id: 'T10Y2Y', label: '10Y–2Y', unit: 'PERCENTAGE_POINTS' },
] as const;

type TreasurySeriesId = typeof treasurySeries[number]['id'];

interface Observation {
  date: string;
  value: number;
}

export interface TreasuryQuote {
  seriesId: TreasurySeriesId;
  source: string;
  latest: Observation | null;
  previous: Observation | null;
  changeBps: number | null;
  history: Observation[];
  status: 'READY' | 'DELAYED' | 'UNAVAILABLE';
}

export interface TreasuryDataService {
  loadYields(signal: AbortSignal): Promise<TreasuryQuote[]>;
}

function parseObservation(value: unknown): Observation | null {
  if (value === null) return null;
  const { date, value: raw } = object(value);
  const amount = number(raw);
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) || amount === null) {
    throw new Error('Invalid Treasury observation');
  }
  const time = Date.parse(date);
  if (!Number.isFinite(time) || new Date(time).toISOString().slice(0, 10) !== date) {
    throw new Error('Invalid Treasury observation date');
  }
  return { date, value: amount };
}

function parseQuote(value: unknown): TreasuryQuote {
  const row = object(value);
  const { status, source } = row;
  const series = treasurySeries.find(({ id }) => id === row.seriesId);
  if (!series || series.unit !== row.unit || typeof source !== 'string' || !Array.isArray(row.history)
    || (status !== 'READY' && status !== 'DELAYED' && status !== 'UNAVAILABLE')) {
    throw new Error('Invalid Treasury quote');
  }
  return {
    seriesId: series.id, source, status,
    latest: parseObservation(row.latest), previous: parseObservation(row.previous),
    changeBps: number(row.changeBps),
    history: row.history.map(parseObservation).filter((point) => point !== null)
      .sort((a, b) => a.date.localeCompare(b.date)),
  };
}

export const treasuryDataService: TreasuryDataService = {
  async loadYields(signal) {
    const rows = await getSpotJson('/api/v1/market/treasury-yields',
      AbortSignal.any([signal, AbortSignal.timeout(10_000)]));
    if (!Array.isArray(rows)) throw new Error('Invalid Treasury snapshot');
    return rows.map(parseQuote);
  },
};

export function useTreasuryMarket(service: TreasuryDataService, revision: number) {
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<{ quotes: TreasuryQuote[]; status: 'loading' | 'ready' | 'failed' }>(
    { quotes: [], status: 'loading' },
  );
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    service.loadYields(signal).then((quotes) => {
      if (!signal.aborted) setState({ quotes, status: 'ready' });
    }).catch(() => {
      if (!signal.aborted) setState((previous) => ({ ...previous, status: 'failed' }));
    });
    return () => controller.abort();
  }, [service, revision, attempt]);
  return { ...state, retry: () => {
    if (!state.quotes.some(({ latest }) => latest)) setState((previous) => ({ ...previous, status: 'loading' }));
    setAttempt((value) => value + 1);
  } };
}
