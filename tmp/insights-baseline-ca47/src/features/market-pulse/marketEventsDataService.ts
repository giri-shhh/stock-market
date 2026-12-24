import { sharedFetch } from '@/lib/requestCache';

export const eventCountries = { IN: 'India', US: 'US', GLOBAL: 'Global' } as const;
export const eventGroups = {
  MACRO: 'Macro', CENTRAL_BANKS: 'Central Banks', EARNINGS: 'Earnings', COMMODITIES: 'Commodities',
  EXPIRIES: 'Expiries', HOLIDAYS: 'Holidays', INDEX_REBALANCES: 'Index Rebalances',
} as const;
export const eventCategories = {
  CPI: 'Consumer prices (CPI)', GDP: 'GDP', IIP: 'Industrial production (IIP)',
  MPC: 'RBI rate decision', PMI: 'Purchasing managers’ index (PMI)', PPI: 'Producer prices (PPI)', EMPLOYMENT: 'Employment situation',
  FED_DECISION: 'Fed policy decision', FED_MEETING: 'Fed policy meeting', FED_MINUTES: 'Fed minutes',
  EARNINGS: 'Earnings', COMMODITIES: 'Commodities', EXPIRY: 'Expiry', HOLIDAY: 'Holiday', INDEX_REBALANCE: 'Index rebalance',
} as const;
export const eventSources = {
  MOSPI: 'MoSPI', RBI: 'RBI', BLS: 'BLS', FED: 'Federal Reserve', NSE: 'NSE', BSE: 'BSE', MCX: 'MCX',
  NYSE: 'NYSE', NASDAQ: 'Nasdaq', MSCI: 'MSCI', EIA: 'EIA', TCS: 'TCS',
  UPSTOX_NSE: 'Upstox NSE', UPSTOX_BSE: 'Upstox BSE', UPSTOX_MCX: 'Upstox MCX', DEMO: 'Demo fixtures',
} as const;

export type EventCountry = keyof typeof eventCountries;
export type EventCategory = keyof typeof eventCategories;
export type EventGroup = keyof typeof eventGroups;
type EventSource = keyof typeof eventSources;
type EventImpact = 'HIGH' | 'MEDIUM' | 'LOW' | 'UNKNOWN';

export interface MarketEvent {
  eventKey: string;
  title: string;
  country: EventCountry;
  category: EventCategory;
  eventDate?: string;
  displayDate: string;
  startsAt?: string;
  endsAt?: string;
  endDate?: string;
  timing?: 'TIMED' | 'ALL_DAY' | 'TIME_TBD';
  group?: EventGroup;
  impact?: EventImpact;
  status: 'CONFIRMED' | 'SCHEDULED' | 'TENTATIVE' | 'RESCHEDULED' | 'CANCELLED';
  source?: EventSource;
  sourceUrl?: string;
  sourceTimezone?: string;
  lastVerifiedAt?: string;
  exchange?: string;
  ticker?: string;
  instrumentIds?: string[];
  referencePeriod?: string;
  values?: { actual?: string; forecast?: string; previous?: string };
}

export interface MarketEventsResponse {
  events: MarketEvent[];
  sources: {
    source: EventSource; group?: EventGroup; lastSuccessfulSyncAt: string | null; lastFailedSyncAt?: string | null;
  }[];
  demo?: boolean;
  truncated?: boolean;
}

interface UpcomingEventsQuery {
  days: number;
  limit: number;
  country?: EventCountry;
  category?: EventCategory;
}

export interface MarketEventsRangeQuery {
  from: string;
  to: string;
  country?: EventCountry;
  groups?: string;
  impact?: EventImpact;
  exchange?: string;
  ticker?: string;
}

export type MarketEventsQuery = UpcomingEventsQuery | MarketEventsRangeQuery;

export interface MarketEventsDataService {
  loadEvents(query: MarketEventsQuery, signal: AbortSignal): Promise<MarketEventsResponse>;
}

export function marketEventsPath(query: MarketEventsQuery) {
  const params = new URLSearchParams();
  for (const [name, value] of Object.entries(query)) {
    if (value !== undefined) params.set(name, String(value));
  }
  return `/api/market-events${'from' in query ? '/range' : ''}?${params}`;
}

export const marketEventsDataService: MarketEventsDataService = {
  async loadEvents(query, signal) {
    const path = marketEventsPath(query);
    const response = 'from' in query ? await sharedFetch(path, { signal }, { ttlMs: 0 })
      : await fetch(path, { signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]) });
    if (!response.ok) throw new Error('Market events unavailable');
    const data = await response.json();
    if (!Array.isArray(data?.events) || !Array.isArray(data?.sources)) {
      throw new Error('Invalid market events response');
    }
    return data;
  },
};
