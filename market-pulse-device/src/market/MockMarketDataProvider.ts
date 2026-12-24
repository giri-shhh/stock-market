import { config } from '../config';
import { changes, roundPrice } from './quotes';
import type { MarketDataProvider, MarketInstrument } from './types';

export const HISTORY_SIZE = 120;
type MockQuote = MarketInstrument & {
  currentPrice: number; previousClose: number; change: number; changePercent: number;
};

const instruments = [
  { id: 'nifty', symbol: 'NIFTY', displayName: 'NIFTY 50', exchange: 'NSE',
    price: 25842.30, percent: 0.62, decimals: 2, volatility: 0.000048 },
  { id: 'sensex', symbol: 'SENSEX', displayName: 'SENSEX', exchange: 'BSE',
    price: 84510.75, percent: 0.54, decimals: 2, volatility: 0.00004 },
  { id: 'gold', symbol: 'GOLD', displayName: 'GOLD', exchange: 'MCX', unit: '10 g',
    price: 132480, percent: -0.28, decimals: 0, volatility: 0.000031 },
  { id: 'silver', symbol: 'SILVER', displayName: 'SILVER', exchange: 'MCX', unit: '1 kg',
    price: 186250, percent: 1.14, decimals: 0, volatility: 0.000072 },
];

function seededRandom(seed: number) {
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
}

// Detrend a random walk so the two ends land exactly on the close and the quote.
function history(start: number, end: number, decimals: number, random: () => number) {
  let noise = 0;
  const walk = Array.from({ length: HISTORY_SIZE }, (_, i) => {
    if (i) noise += (random() - 0.5) * Math.abs(end - start) * 0.17;
    return noise;
  });
  return walk.map((value, i) => roundPrice(
    start + value + (end - start - noise) * i / (HISTORY_SIZE - 1), decimals,
  ));
}

export class MockMarketDataProvider implements MarketDataProvider {
  private readonly listeners = new Set<(quote: MarketInstrument) => void>();
  private timer?: ReturnType<typeof setInterval>;
  private quotes: MockQuote[] = [];
  private random: () => number;
  private elapsed = 0;

  constructor(
    private tickMs = config.tickMs,
    private readonly sampleMs = config.sampleMs,
    seed = 8719,
  ) {
    this.random = seededRandom(seed);
    const lastUpdated = Date.now();
    this.quotes = instruments.map(({ price, percent, decimals, id, symbol, displayName, exchange, unit }) => {
      const previousClose = roundPrice(price / (1 + percent / 100), decimals);
      return {
        id, symbol, displayName, exchange, unit,
        previousClose, currency: 'INR', currentPrice: price, decimalPlaces: decimals,
        ...changes(price, previousClose, decimals),
        historicalPrices: history(previousClose, price, decimals, this.random),
        marketStatus: 'OPEN', lastUpdated,
      };
    });
  }

  async connect() {
    this.timer ??= setInterval(() => this.tick(), this.tickMs);
  }

  setIntervalMs(ms: number) {
    this.tickMs = ms;
  }

  disconnect() {
    clearInterval(this.timer);
    this.timer = undefined;
  }

  async getSnapshot() {
    return this.quotes.slice();
  }

  subscribe(listener: (quote: MarketInstrument) => void) {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  setClosed(closed: boolean, id?: string) {
    const marketStatus = closed ? 'CLOSED' : 'OPEN';
    this.quotes.forEach((quote, i) => {
      if ((id === undefined || id === quote.id) && quote.marketStatus !== marketStatus) {
        this.publish(i, { ...quote, marketStatus });
      }
    });
  }

  private publish(index: number, quote: MockQuote) {
    this.quotes[index] = quote;
    this.listeners.forEach(listener => listener(quote));
  }

  private tick() {
    this.elapsed += this.tickMs;
    const advance = this.elapsed >= this.sampleMs;
    this.elapsed %= this.sampleMs;
    const lastUpdated = Date.now();

    this.quotes.forEach((quote, i) => {
      if (quote.marketStatus !== 'OPEN') return;
      const { currentPrice, previousClose, decimalPlaces, historicalPrices } = quote;
      const { price, volatility } = instruments[i]!;
      const diff = (this.random() + this.random() - 1) * price * volatility * 2;
      // Occasional unchanged ticks and a weak pull toward the opening demo price.
      const delta = this.random() < 0.12 ? 0 : diff + (price - currentPrice) * 0.0005;
      const next = Math.max(0, roundPrice(currentPrice + delta, decimalPlaces));
      const prices = advance ? historicalPrices.slice(1) : historicalPrices.slice(0, -1);
      prices.push(next);
      this.publish(i, {
        ...quote, currentPrice: next, historicalPrices: prices, lastUpdated,
        ...changes(next, previousClose, decimalPlaces),
      });
    });
  }
}
