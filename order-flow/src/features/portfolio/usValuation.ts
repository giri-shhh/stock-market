import { useUsPrices, type UsPrice } from '../market-pulse/usMarket';
import { addDecimals, compareDecimal, divideDecimal, type Dashboard, type Holding } from './portfolioApi';

export function usSymbol(row: Holding) {
  if (row.currency !== 'USD' || row.asset !== 'US_STOCK') return;
  return /^(?:US|NYSE|NASDAQ|AMEX|NYSEARCA):([A-Z][A-Z0-9.-]{0,14})$/.exec(row.instrumentId)?.[1];
}

function product(...factors: string[]) {
  let scale = 0;
  let value = 1n;
  for (const factor of factors) {
    const [integer, fraction = ''] = factor.split('.');
    scale += fraction.length;
    value *= BigInt(integer + fraction);
  }
  if (!scale) return value.toString();
  const digits = (value < 0n ? -value : value).toString().padStart(scale + 1, '0');
  return (value < 0n ? '-' : '') + digits.slice(0, -scale) + '.' + digits.slice(-scale);
}

const difference = (a: string, b: string) => addDecimals([a, product('-1', b)]);

export function markHolding(row: Holding, price?: UsPrice): Holding {
  if (!price?.price || !price.lastTrade || price.source === 'STALE' || usSymbol(row) !== price.symbol
    || (row.price?.at && Date.parse(row.price.at) > Date.parse(price.lastTrade))) return row;
  const last = price.price.toFixed(8);
  const usd = product(row.quantity, last);
  const pnl = row.cost === null ? null : product(row.quantity, difference(last, row.cost));
  const day = price.previousClose && price.previousClose > 0
    ? product(row.quantity, difference(last, price.previousClose.toFixed(8))) : null;
  const inr = (amount: string | null) => amount !== null && row.fx ? product(amount, row.fx.value) : null;
  return { ...row, price: { value: last, source: 'Alpaca · ' + price.source + ' · ' + price.feed.toUpperCase(),
    at: price.lastTrade }, value: inr(usd), unrealizedPnl: inr(pnl), dayPnl: inr(day),
    native: { usd, pnl, day, percent: price.percent, broker: row.price } };
}

export function useMarketValuation(original: Dashboard | null, visible: boolean) {
  const symbols = original && visible && !original.summary.demo ? original.holdings.flatMap(row => usSymbol(row) ?? []) : [];
  const { prices, disconnected } = useUsPrices(symbols, 1);
  if (!original || !symbols.length || disconnected) return original;
  const holdings = original.holdings.map(row => markHolding(row, prices[usSymbol(row) ?? '']));
  if (!holdings.some(row => row.native)) return original;
  const delta = (field: 'value' | 'dayPnl') => addDecimals(holdings.map((row, i) => row.native
    ? difference(row[field] ?? '0', original.holdings[i][field] ?? '0') : '0'));
  const shift = (value: string | null, change: string) => value === null ? null : addDecimals([value, change]);
  const summary = { ...original.summary, equity: shift(original.summary.equity, delta('value')),
    dayPnl: shift(original.summary.dayPnl ?? (holdings.some(row => row.dayPnl != null) ? '0' : null), delta('dayPnl')),
    dayPercent: null as string | null,
    dayPartial: original.summary.dayPartial || holdings.some(row => row.native && row.dayPnl === null) };
  if (summary.dayPnl !== null && !summary.dayPartial) {
    const base = difference(addDecimals(holdings.map(row => row.value ?? '0')), summary.dayPnl);
    if (compareDecimal(base, '0') > 0) {
      const magnitude = summary.dayPnl.replace(/^-/, '');
      summary.dayPercent = (summary.dayPnl.startsWith('-') ? '-' : '') + divideDecimal(product('100', magnitude), base, 4);
    }
  }
  const value = shift(original.allocation.value, delta('value'));
  const slices = original.allocation.slices.map(slice => {
    const next = slice.asset === 'US_STOCK' ? addDecimals([slice.value, delta('value')]) : slice.value;
    return { ...slice, value: next, percent: value && compareDecimal(value, '0') > 0
      ? divideDecimal(product('100', next), value, 4) : '0' };
  });
  return { ...original, holdings, summary, allocation: { ...original.allocation, slices, value } };
}
