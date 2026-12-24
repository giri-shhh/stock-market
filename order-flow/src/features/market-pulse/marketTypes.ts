export const marketRanges = ['1D', '1W', '1M', '3M', '1Y', 'ALL'] as const;
export type MarketRange = typeof marketRanges[number];
export type MarketUnit = 'USD' | 'INR' | 'points' | 'percent' | 'ratio';
export type QuoteGroup = 'crude' | 'forex' | 'crypto' | 'commodities' | 'global' | 'indian' | 'indian-stocks' | 'us-stocks';

export interface ChartPoint {
  timestamp: string;
  value: number;
}

export interface MarketQuote {
  id: string;
  label: string;
  group: QuoteGroup;
  value: number;
  unit: MarketUnit;
  precision: number;
  sessionChangePercent: number;
  sessionChange?: number;
}

export interface MarketMover {
  id: string;
  name: string;
  value: number;
  currency: 'INR';
  sessionChangePercent: number;
}

export interface MarketNews {
  id: string;
  headline: string;
  timestamp: string;
  source?: string;
  url?: string;
  summary?: string;
  imageUrl?: string;
  category?: string;
  countries?: string[];
  tickers?: string[];
  impact?: NewsImpact;
}

export type NewsImpact = 'HIGH' | 'MEDIUM' | 'LOW' | 'UNKNOWN';

export interface NewsCatalyst {
  instrument: string;
  reason: string;
  direction: 'POSITIVE' | 'NEGATIVE' | 'MIXED';
}

export interface DashboardSnapshot {
  asOf: string;
  quotes: MarketQuote[];
  history: Record<MarketRange, Partial<Record<string, ChartPoint[]>>>;
  movers: Record<'gainers' | 'losers', MarketMover[]>;
}
