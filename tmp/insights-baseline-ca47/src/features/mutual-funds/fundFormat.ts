import { formatSigned, sessionDateLabel } from '@/features/market-pulse/marketFormat';
import type { NavPoint } from './mutualFundApi';

export const unavailable = '—';
export const ranges = { '1M': 1, '6M': 6, '1Y': 12, '3Y': 36, '5Y': 60, All: 0 } as const;
export type NavPeriod = keyof typeof ranges;

const inr = new Intl.NumberFormat('en-IN', {
  style: 'currency', currency: 'INR', minimumFractionDigits: 2, maximumFractionDigits: 10,
});

export function navLabel(value: number | null | undefined) {
  return value == null ? unavailable : inr.format(value);
}

export function percentLabel(value: number | null | undefined, signed = true) {
  if (value == null) return unavailable;
  return (signed ? formatSigned(value) : value.toFixed(2).replace('-', '−')) + '%';
}

export function tone(value: number | null | undefined) {
  return value == null || value === 0 ? '' : value > 0 ? 'mp-up' : 'mp-down';
}

export function dateLabel(date: string | null | undefined) {
  return date ? sessionDateLabel(date) : unavailable;
}

export function initials(house: string | null) {
  const name = house?.replace(/\s+mutual fund$/i, '').trim() ?? '';
  const first = name.split(/[\s-]+/).filter(Boolean);
  if (!first.length) return 'MF';
  return (first[0].length <= 4 || first.length === 1 ? first[0].slice(0, 4)
    : first.slice(0, 3).map((word) => word[0]).join('')).toUpperCase();
}

export function navWindow(history: NavPoint[], period: NavPeriod) {
  const latest = history.at(-1);
  if (!latest || period === 'All') return history;
  const date = new Date(`${latest.date}T00:00:00Z`);
  const day = date.getUTCDate();
  date.setUTCDate(1);
  date.setUTCMonth(date.getUTCMonth() - ranges[period]);
  const monthEnd = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
  date.setUTCDate(Math.min(day, monthEnd));
  const cutoff = date.toISOString().slice(0, 10);
  return history.filter((point) => point.date >= cutoff);
}
