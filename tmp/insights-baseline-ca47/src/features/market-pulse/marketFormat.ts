import type { MarketUnit } from './marketTypes';

const zone = { timeZone: 'Asia/Kolkata' };
export const istDate = new Intl.DateTimeFormat('en-CA', { ...zone, year: 'numeric', month: '2-digit', day: '2-digit' });
export const nseCashOpen = (session: string) => Date.parse(`${session}T09:15:00+05:30`);
export const nseCashClose = (session: string) => Date.parse(`${session}T15:30:00+05:30`);
export const clock = new Intl.DateTimeFormat('en-GB', { ...zone, hour: '2-digit', minute: '2-digit' });
export const clockWithSeconds = new Intl.DateTimeFormat('en-GB', {
  ...zone, hour: '2-digit', minute: '2-digit', second: '2-digit', timeZoneName: 'short',
});
export const eventDate = new Intl.DateTimeFormat('en-US', { ...zone, month: 'short', day: 'numeric' });
export const snapshotDate = new Intl.DateTimeFormat('en-US', {
  ...zone, weekday: 'short', month: 'short', day: 'numeric', year: 'numeric',
});
export const monthYear = new Intl.DateTimeFormat('en-US', { ...zone, month: 'short', year: '2-digit' });
export const newYorkDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
});
const sessionDate = new Intl.DateTimeFormat('en-GB', { ...zone, day: 'numeric', month: 'short', year: 'numeric' });

export function sessionDateLabel(date: string) {
  return sessionDate.format(new Date(`${date}T00:00:00+05:30`));
}

export function formatValue(value: number, precision: number, unit?: MarketUnit) {
  return new Intl.NumberFormat('en-US', {
    minimumFractionDigits: precision, maximumFractionDigits: precision,
  }).format(value) + (unit === 'percent' ? '%' : '');
}

export function formatQuotePrice(value: number, precision: number, unit: string) {
  const currency = unit.split('/')[0];
  if (currency === 'INR' || currency === 'USD') {
    return new Intl.NumberFormat(currency === 'INR' ? 'en-IN' : 'en-US', {
      style: 'currency', currency, minimumFractionDigits: precision, maximumFractionDigits: precision,
    }).format(value);
  }
  return formatValue(value, precision, unit === 'percent' ? unit : undefined);
}

export function formatSigned(value: number, precision = 2) {
  const sign = value > 0 ? '+' : value < 0 ? '−' : '';
  return sign + formatValue(Math.abs(value), precision);
}

export function priceChangeFromPercent(value: number, percent: number | null) {
  if (percent === null || percent <= -100) return undefined;
  const change = value * (percent / (100 + percent));
  return Number.isFinite(change) ? change : undefined;
}

const basisPoints = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2, signDisplay: 'exceptZero' });

export function formatBasisPoints(value: number) {
  return `${basisPoints.format(value).replace('-', '−')} bps`;
}

export function unitLabel(unit: MarketUnit) {
  return unit === 'percent' || unit === 'ratio' ? '' : ` ${unit}`;
}

export function formatClockWithSeconds(timestamp: string) {
  // Some browsers spell the Asia/Kolkata abbreviation as GMT+5:30.
  return clockWithSeconds.formatToParts(new Date(timestamp))
    .map(({ type, value }) => type === 'timeZoneName' ? 'IST' : value).join('');
}

export function quoteTime(timestamp: string, now = Date.now()) {
  const date = new Date(timestamp);
  return `${istDate.format(date) === istDate.format(now) ? '' : `${eventDate.format(date)} · `}${formatClockWithSeconds(timestamp)}`;
}
