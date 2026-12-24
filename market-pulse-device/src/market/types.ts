export type MarketConnectionStatus =
  | 'CONNECTING' | 'CONNECTED' | 'DISCONNECTED' | 'RECONNECTING' | 'DEMO' | 'UNAVAILABLE'
  | 'PARTIAL' | 'DELAYED' | 'MARKET_CLOSED' | 'CACHED' | 'LOCKED' | 'STALE';

export type MarketStatus = 'OPEN' | 'CLOSED' | 'PRE_OPEN' | 'HOLIDAY' | 'UNKNOWN' | 'HALTED';
export type DataStatus = 'FRESH' | 'CACHED' | 'STALE' | 'DELAYED' | 'UNAVAILABLE';
export type Mode = 'MOCK' | 'LIVE';
export type Contract = {
  instrumentKey: string; tradingSymbol: string; expiry: string; quoteUnit: string; lotSize: number;
};
export type Point = { timestamp: number; price: number };

export interface MarketInstrument {
  id: string;
  symbol: string;
  displayName: string;
  exchange: string;
  currency: string;
  unit?: string;
  high?: number;
  low?: number;
  decimalPlaces: number;
  currentPrice: number | null;
  previousClose: number | null;
  change: number | null;
  changePercent: number | null;
  historicalPrices: number[];
  marketStatus: MarketStatus;
  lastUpdated: number;
  dataStatus?: DataStatus;
  source?: 'UPSTOX';
  contract?: Contract;
  sessionDate?: string;
  staleAfterMs?: number;
  receivedAt?: number;
}

export interface MarketDataProvider {
  connect(): Promise<void>;
  disconnect(): void;
  getSnapshot(): Promise<MarketInstrument[]>;
  subscribe(listener: (instrument: MarketInstrument) => void): () => void;
}
