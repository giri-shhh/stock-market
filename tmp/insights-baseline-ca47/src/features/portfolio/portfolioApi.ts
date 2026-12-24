export const assetLabels = {
  INDIAN_STOCK: 'Indian Stocks',
  MUTUAL_FUND: 'Mutual Funds',
  US_STOCK: 'US Stocks',
  CRYPTO_SPOT: 'Crypto Spot',
  COMMODITY_ETF: 'Commodity ETF',
} as const;

export const scopeLabels = {
  EQUITIES: 'Indian equities', MUTUAL_FUNDS: 'Mutual funds', US_EQUITIES: 'US equities',
  CRYPTO_SPOT: 'Crypto spot balances', POSITIONS: 'Open positions', FUNDS: 'Funds and margin',
} as const;

export const ranges = ['1W', '1M', '3M', '1Y'] as const;
export type Range = typeof ranges[number];
export type Asset = keyof typeof assetLabels;
export type Quote = { value: string; at: string | null; source: string };
type Amount = string | null;
export type Broker = 'GROWW' | 'INDMONEY' | 'COINDCX' | 'UPSTOX';

export type Holding = {
  native?: { usd: string; pnl: Amount; day: Amount; percent: number | null; broker: Quote | null };
  id: string; instrumentId: string; name: string; asset: Asset; accountId: string; account: string;
  folio: string | null; currency: string; quantity: string; price: Quote | null; fx: Quote | null;
  cost: Amount; pledgedQuantity: Amount; value: Amount; dayPnl: Amount; freshness: string; asOf: string; source: string;
  investedValue: Amount; unrealizedPnl: Amount;
  groww: {
    pledge: Amount; dematLocked: Amount; growwLocked: Amount; repledge: Amount; t1: Amount; dematFree: Amount;
    corporateActionAdditional: Amount; activeDematTransfer: Amount;
  } | null;
};

export type Position = {
  id: string; instrumentId: string; contract: string; account: string; segment: string; type: string;
  expiry: string | null; side: 'Long' | 'Short' | 'Flat'; unit: 'UNITS' | 'LOTS'; quantity: string; multiplier: Amount;
  currency: string; entry: Amount; mark: Quote | null; fx: Quote | null; margin: Amount; exposure: Amount;
  premium: Amount; marketValue: Amount; pnl: Amount; freshness: string; asOf: string;
  groww: {
    exchange: string; segment: 'CASH' | 'FNO'; product: string; isin: string | null; creditPrice: Amount;
    debitPrice: Amount; carryForwardCreditPrice: Amount; carryForwardDebitPrice: Amount;
    netCarryForwardPrice: Amount; realizedPnl: Amount;
  } | null;
};

export type Connection = {
  provider: Broker; label: string; accountId: string | null;
  custody: string | null; refreshable: boolean;
  indmoneyUs?: 'UNAVAILABLE' | 'CONSENT_REQUIRED' | 'CONNECTED';
  scopes: {
    scope: keyof typeof scopeLabels; method: string; status: string; lastSuccess: string | null; lastAttempt: string | null;
    failure?: 'RECONNECT' | 'AUTHORIZATION' | 'ACCESS' | 'NETWORK' | 'RATE_LIMIT' | 'INVALID_RESPONSE' | null; retryAt?: string | null;
  }[];
};

export type Summary = {
  currency: 'INR'; demo: boolean; equity: Amount; dayPnl: Amount; dayPercent: Amount; cash: Amount;
  collateral: Amount; buyingPower: Amount; mtfLiability: Amount; exposure: Amount; optionPremium: Amount;
  positionMarketValue: Amount; equityPartial: boolean; dayPartial: boolean; fundsPartial: boolean;
  exposurePartial: boolean; stale: boolean; failed: boolean; asOf: string | null;
  dayPnlDate?: string | null;
};

export type Allocation = { value: Amount; partial: boolean; slices: { asset: Asset; value: string; percent: string }[] };
export type HistoryPoint = { date: string; equity: string; partial: boolean };

export type Dashboard = {
  summary: Summary; allocation: Allocation; holdings: Holding[]; positions: Position[]; connections: Connection[];
};

export type ImportPreview = {
  id: string | null; confirmable: boolean; duplicate: boolean; account: string | null;
  rows: { line: number; instrument: string; quantity: string; status: 'READY' | 'DUPLICATE' | 'INVALID'; message: string }[];
};

export class PortfolioError extends Error {
  constructor(message: string, public status: number) { super(message); }
}

async function request(path: string, init: RequestInit, fallback = 'Portfolio data is unavailable.') {
  const response = await fetch(path, { ...init, cache: 'no-store', redirect: 'error' });
  if (!response.ok) {
    const problem = await response.json().catch(() => null);
    throw new PortfolioError(problem?.detail ?? problem?.error ?? fallback, response.status);
  }
  return response;
}

export async function unlockPortfolio(pin: string) {
  const response = await request('/api/v1/portfolio/unlock', { method: 'POST', headers: { 'X-Portfolio-Pin': pin } });
  return await response.json() as { token: string; expiresInSeconds: number; ownerKey: string };
}

export async function lockPortfolio(token: string) {
  await portfolioSessionRequest(token, '/api/v1/portfolio/lock', { method: 'POST' });
}

export function portfolioSessionRequest(token: string, path: string, init: Omit<RequestInit, 'headers'> & {
  headers?: Record<string, string>;
} = {}, fallback?: string) {
  return request(path, { ...init, headers: { ...init.headers, 'X-Portfolio-Session': token } }, fallback);
}

export async function portfolioRequest<T>(token: string, path: string, { method = 'GET', body, signal }: {
  method?: 'GET' | 'POST'; body?: string; signal?: AbortSignal;
} = {}): Promise<T> {
  const response = await portfolioSessionRequest(token, '/api/v1/portfolio/' + path, {
    method, body, signal,
    headers: body === undefined ? undefined : { 'Content-Type': 'text/csv; charset=utf-8' },
  });
  return await response.json() as T;
}

const integer = new Intl.NumberFormat('en-IN');
const dateTime = new Intl.DateTimeFormat('en-IN', {
  dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata',
});
const dateOnly = new Intl.DateTimeFormat('en-IN', {
  day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata',
});
const symbols: Record<string, string> = { INR: '₹', USD: '$' };

export function amount(value: Amount, currency?: string, signed = false, currencyPlaces = 2) {
  if (value === null) return '—';
  const negative = value.startsWith('-');
  const [whole, fraction = ''] = value.replace(/^-/, '').split('.');
  const places = currency ? currencyPlaces : fraction.length;
  const scale = 10n ** BigInt(places);
  let scaled = BigInt(whole) * scale + BigInt(fraction.slice(0, places).padEnd(places, '0') || '0');
  if (Number(fraction[places]) >= 5) scaled += 1n;
  const decimals = (scaled % scale).toString().padStart(places, '0').replace(/0+$/, '');
  const sign = scaled === 0n ? '' : negative ? '−' : signed ? '+' : '';
  const prefix = currency ? symbols[currency] ?? currency + ' ' : '';
  return sign + prefix + integer.format(scaled / scale) + (decimals ? '.' + decimals : '');
}

export function compareDecimal(a: string, b: string) {
  const digits = (input: string) => {
    const [whole, fraction = ''] = input.split('.');
    return { whole, fraction };
  };
  const x = digits(a);
  const y = digits(b);
  const scale = Math.max(x.fraction.length, y.fraction.length);
  const unscaled = ({ whole, fraction }: typeof x) => BigInt(whole + fraction.padEnd(scale, '0'));
  const difference = unscaled(x) - unscaled(y);
  return difference === 0n ? 0 : difference > 0n ? 1 : -1;
}

export function addDecimals(values: string[]) {
  const parts = values.map((value) => value.split('.'));
  const places = Math.max(0, ...parts.map(([, fraction]) => fraction?.length ?? 0));
  const total = parts.reduce((sum, [whole, fraction = '']) => sum + BigInt(whole + fraction.padEnd(places, '0')), 0n);
  const digits = (total < 0n ? -total : total).toString().padStart(places + 1, '0');
  return (total < 0n ? '-' : '') + (places ? digits.slice(0, -places) + '.' + digits.slice(-places) : digits);
}

export function divideDecimal(numerator: string, denominator: string, places: number) {
  const [whole, fraction = ''] = numerator.split('.');
  const [divisor, divisorFraction = ''] = denominator.split('.');
  const dividend = BigInt(whole + fraction) * 10n ** BigInt(divisorFraction.length + places);
  const divisorScaled = BigInt(divisor + divisorFraction) * 10n ** BigInt(fraction.length);
  const rounded = ((dividend * 2n + divisorScaled) / (2n * divisorScaled)).toString().padStart(places + 1, '0');
  return rounded.slice(0, -places) + '.' + rounded.slice(-places);
}

export function changeClass(value: Amount) {
  const sign = value === null ? 0 : compareDecimal(value, '0');
  return sign > 0 ? 'pf-up' : sign < 0 ? 'pf-down' : undefined;
}

export function timestamp(value: string | null, date = false) {
  return value ? (date ? dateOnly : dateTime).format(new Date(value)) : 'Unavailable';
}

export const freshnessLabels: Record<string, string> = {
  CURRENT: 'Current', STALE: 'Stale', UNTIMED: 'Timestamp unavailable', MISSING_PRICE: 'Price unavailable',
  MISSING_FX: 'FX unavailable',
};

export const errorText = (error: unknown) => error instanceof PortfolioError ? error.message : 'Unable to reach the portfolio service.';
