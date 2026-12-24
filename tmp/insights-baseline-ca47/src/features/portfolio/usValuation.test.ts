import { expect, it } from 'vitest';
import type { UsPrice } from '../market-pulse/usMarket';
import type { Holding } from './portfolioApi';
import { markHolding, usSymbol } from './usValuation';

const row = { currency: 'USD', asset: 'US_STOCK', instrumentId: 'NASDAQ:NVDA', quantity: '1.25', cost: '80',
  fx: { value: '84' }, price: { value: '90', source: 'INDmoney' } } as Holding;
const quote = { price: 100, previousClose: 96, symbol: 'NVDA', feed: 'iex', source: 'LIVE',
  lastTrade: '2026-11-20T16:30:00Z' } as UsPrice;

it('keeps USD and broker values and applies FX once to the consolidated view', () => {
  const result = markHolding(row, quote);
  expect(Number(result.native?.usd)).toBe(125);
  expect(Number(result.native?.pnl)).toBe(25);
  expect(Number(result.native?.day)).toBe(5);
  expect(Number(result.value)).toBe(10500);
  expect(Number(result.dayPnl)).toBe(420);
  expect(Number(result.unrealizedPnl)).toBe(2100);
  expect(row.price?.value).toBe('90');
  expect(result.native?.broker).toEqual(row.price);
});

it('rejects ticker collisions and missing prices and handles a zero previous close', () => {
  expect(usSymbol({ ...row, instrumentId: 'NSE:NVDA' })).toBeUndefined();
  expect(markHolding(row, { ...quote, previousClose: 0 }).dayPnl).toBeNull();
  expect(markHolding(row, { ...quote, source: 'STALE' })).toBe(row);
  expect(markHolding({ ...row, fx: null }, quote).value).toBeNull();
});
