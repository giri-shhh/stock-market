import type { ChartPoint, MarketRange } from './marketTypes';
import { getSpotJson, number, object, subscribeSpot, timestamp } from './spotMarketTransport';
import { loadCandleHistory, spotDay, spotQuarterHour } from './spotHistory';

const endpoint = '/api/v1/market/btc';
export const bitcoinDay = spotDay;
export const bitcoinQuarterHour = spotQuarterHour;

export interface BitcoinPrice {
  value: number;
  timestamp: string;
  origin: 'REST' | 'SOCKET';
  change24h: number | null;
}

export interface BitcoinStreamHandlers {
  onPrice: (price: BitcoinPrice) => void;
  onConnection: (connected: boolean) => void;
  onError: () => void;
}

export interface BitcoinDataService {
  loadQuote(signal: AbortSignal): Promise<BitcoinPrice>;
  loadHistory(range: MarketRange, signal: AbortSignal, now: number): Promise<ChartPoint[]>;
  subscribe(handlers: BitcoinStreamHandlers): () => void;
}

function parseQuote(data: unknown): BitcoinPrice | null {
  const quote = object(data);
  const value = number(quote.lastPrice);
  const time = timestamp(quote.exchangeTimestamp);
  if (quote.symbol !== 'BTCINR' || value === null || value <= 0 || !time) return null;
  if (quote.source !== 'SOCKET' && quote.source !== 'REST') return null;
  return { value, timestamp: time, origin: quote.source, change24h: number(quote.change24h) };
}

export const bitcoinDataService: BitcoinDataService = {
  async loadQuote(signal) {
    const quote = parseQuote(await getSpotJson(`${endpoint}/quote`, signal));
    if (!quote) throw new Error('Bitcoin quote requires a valid BTC/INR price.');
    return quote;
  },
  loadHistory(range, signal, now) {
    return loadCandleHistory(endpoint, { field: 'symbol', value: 'BTCINR' }, range, signal, now);
  },
  subscribe({ onPrice, onConnection, onError }) {
    return subscribeSpot(`${endpoint}/stream`, {
      quote: (data) => {
        const price = parseQuote(data);
        if (price) onPrice(price);
      },
      'connection-status': (data) => onConnection(object(data).connectionStatus === 'CONNECTED'),
    }, onError);
  },
};
