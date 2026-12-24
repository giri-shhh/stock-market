import { marketRanges, type ChartPoint, type DashboardSnapshot, type MarketMover, type MarketQuote, type MarketRange, type MarketUnit, type QuoteGroup } from './marketTypes';

const asOf = '2025-11-17T10:02:18Z';
const chartClose = Date.parse('2025-11-17T10:00:00Z');

function quote(
  group: QuoteGroup, id: string, label: string, value: number,
  unit: MarketUnit, precision: number, sessionChangePercent: number, sessionChange?: number,
): MarketQuote {
  return { group, id, label, value, unit, precision, sessionChangePercent, sessionChange };
}

export const demoForexQuotes = [
  quote('forex', 'eur-usd', 'EUR/USD', 1.1498, 'USD', 4, 0.20, 0.0023),
  quote('forex', 'gbp-usd', 'GBP/USD', 1.3134, 'USD', 4, 0.09, 0.0012),
];

const quotes = [
  ...demoForexQuotes,
  quote('us-stocks', 'aapl', 'AAPL', 267.46, 'USD', 2, 1.20),
  quote('us-stocks', 'msft', 'MSFT', 510.91, 'USD', 2, 0.87),
  quote('us-stocks', 'amzn', 'AMZN', 234.13, 'USD', 2, 1.32),
  quote('us-stocks', 'googl', 'GOOGL', 276.34, 'USD', 2, 0.94),
  quote('us-stocks', 'tsla', 'TSLA', 408.92, 'USD', 2, -0.72),
  quote('us-stocks', 'nvda', 'NVDA', 186.60, 'USD', 2, 2.15),
  quote('us-stocks', 'meta', 'META', 601.35, 'USD', 2, 1.08),
  quote('us-stocks', 'brk-b', 'BRK.B', 509.75, 'USD', 2, 0.62),
  quote('us-stocks', 'jpm', 'JPM', 309.39, 'USD', 2, 0.48),
];

const day = 86_400_000;
const durations: Record<MarketRange, number> = {
  '1D': 375 * 60_000, '1W': 7 * day, '1M': 30 * day, '3M': 90 * day, '1Y': 365 * day, ALL: 5 * 365 * day,
};

function createHistory(instrument: MarketQuote, seed: number, range: MarketRange): ChartPoint[] {
  const rangeIndex = marketRanges.indexOf(range);
  const direction = instrument.sessionChangePercent < 0 && (seed + rangeIndex) % 3 !== 0 ? -1 : 1;
  const swing = instrument.value * (0.011 + rangeIndex * 0.035);
  const count = 46;

  return Array.from({ length: count }, (_, index) => {
    const progress = index / (count - 1);
    const noise = Math.sin(index * 2.97 + seed) * 0.49 + Math.cos(index * 1.37 + seed * 2) * 0.28;
    const wave = Math.sin(index * 0.35 + seed + rangeIndex) * 0.21 + noise * 0.23;
    const base = instrument.value + direction * swing * (progress - 1) + swing * wave;
    return {
      timestamp: new Date(chartClose - durations[range] * (1 - progress)).toISOString(),
      value: index === count - 1 ? instrument.value : base,
    };
  });
}

function mover(id: string, name: string, value: number, sessionChangePercent: number): MarketMover {
  return { id, name, value, currency: 'INR', sessionChangePercent };
}

export function createDashboardFixture(): DashboardSnapshot {
  const chartQuotes = quotes.filter(({ group }) => group !== 'us-stocks');
  const rangeHistory = (range: MarketRange) =>
    Object.fromEntries(chartQuotes.map((instrument, seed) => [instrument.id, createHistory(instrument, seed, range)]));
  return {
    asOf,
    quotes: quotes.map((instrument) => ({ ...instrument })),
    history: {
      '1D': rangeHistory('1D'), '1W': rangeHistory('1W'), '1M': rangeHistory('1M'),
      '3M': rangeHistory('3M'), '1Y': rangeHistory('1Y'), ALL: rangeHistory('ALL'),
    },
    movers: {
      gainers: [
        mover('tatamotors', 'Tata Motors', 712.80, 4.62),
        mover('reliance', 'Reliance Ind.', 1489.75, 3.21),
        mover('hdfcbank', 'HDFC Bank', 1978.40, 2.87),
        mover('infy', 'Infosys', 1467.10, 2.45),
        mover('bhartiartl', 'Bharti Airtel', 1821.60, 2.14),
      ],
      losers: [
        mover('tatasteel', 'Tata Steel', 162.35, -3.18),
        mover('hindalco', 'Hindalco', 744.10, -2.54),
        mover('wipro', 'Wipro', 246.85, -1.96),
        mover('ongc', 'ONGC', 251.45, -1.67),
        mover('itc', 'ITC', 408.15, -1.39),
      ],
    },
  };
}
