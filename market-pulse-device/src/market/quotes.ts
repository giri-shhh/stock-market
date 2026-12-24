import type { MarketInstrument } from './types';

export function roundPrice(value: number, decimals: number) {
  return Number(value.toFixed(decimals)) || 0;
}

export function changes(current: number, previous: number, decimals: number) {
  const change = roundPrice(current - previous, decimals);
  return { change, changePercent: previous > 0 ? roundPrice(change * 100 / previous, 2) : 0 };
}

const formatters = new Map<number, Intl.NumberFormat>();

export function formatPrice({ currentPrice, decimalPlaces, unit, currency }: MarketInstrument) {
  if (currentPrice == null || !Number.isFinite(currentPrice)) return '—';
  let formatter = formatters.get(decimalPlaces);
  if (!formatter) {
    formatter = new Intl.NumberFormat('en-IN', {
      minimumFractionDigits: decimalPlaces, maximumFractionDigits: decimalPlaces,
    });
    formatters.set(decimalPlaces, formatter);
  }
  return (unit && currency === 'INR' ? '₹' : '') + formatter.format(currentPrice);
}

export function formatPercent(value: number | null) {
  if (value == null || !Number.isFinite(value)) return '—';
  const percent = roundPrice(value, 2);
  return (percent > 0 ? '+' : '') + percent.toFixed(2) + '%';
}

export function direction(value: number) {
  return value > 0 ? 'positive' : value < 0 ? 'negative' : 'neutral';
}
