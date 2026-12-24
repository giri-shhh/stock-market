import { describe, expect, it } from 'vitest';
import { defaults, gross, lines, matches, money, roundTick, stack, type Book, type Instrument, type Order, type Position } from './orders';
import { executionGroups } from './orderPlot';
import { mergeBook } from './OrderSession';

const asset: Instrument = { key: 'NSE_FO|123', exchange: 'NSE', symbol: 'NIFTY 25,650 CE', currency: 'INR',
  lot: 65, tick: .05, multiplier: 1, units: 'UNITS', expiry: '2026-12-22', strike: 25650, option: 'CE' };
const chart = { key: asset.key, expiry: asset.expiry, contract: { key: asset.key, provider: 'upstox' as const,
  expiry: asset.expiry!, strike: 25650, side: 'call' as const } };
const p: Position = { id: 'p', instrument: asset, quantity: 65, average: 170, side: 'BUY', product: 'I' };
const o: Order = { ...p, id: 't', positionId: p.id, side: 'SELL', type: 'LIMIT', intent: 'TARGET', limit: 190,
  filled: 25, remaining: 40, editable: true, status: 'PARTIAL', validity: 'DAY' };
const book: Book = { account: 'Simulator', mode: 'PAPER', positions: [p], executions: [], orders: [o], version: 3 };

describe('order prices and quantities', () => {
  it('uses exact decimals for long, short and protected gains', () => {
    expect([175, 190, 160, 172].map(price => gross(p, price))).toEqual([325, 1300, -650, 130]);
    expect([32, 30].map(price => gross({ ...p, average: 36.85 }, price))).toEqual([-315.25, -445.25]);
    expect([240, 220, 260].map(price => gross({ ...p, side: 'SELL', quantity: 100, average: 250 }, price)))
      .toEqual([1000, 3000, -1000]);
    expect(gross(p)).toBeUndefined();
    expect(money(asset, 125650.5, true)).toBe('+₹1,25,650.50');
    expect(money(asset, -315.25, true)).toBe('−₹315.25');
  });
  it('applies multipliers and lot conversion exactly once', () => {
    expect(gross({ ...p, instrument: { ...asset, multiplier: 5 } }, 171, .2)).toBe(1);
    expect(gross({ ...p, instrument: { ...asset, units: 'LOTS' } }, 171, 1)).toBe(65);
    expect(roundTick(36.825, .05)).toBe(36.85);
    expect(roundTick(1.01116, .0001, -1)).toBe(1.0111);
  });
  it('never conflates spot, expiries, strikes, rights or unlinked sells', () => {
    expect(matches({ key: 'NSE_INDEX|Nifty 50' }, asset)).toBe(false);
    expect(matches(chart, { ...asset, expiry: '2026-12-15' })).toBe(false);
    expect(matches(chart, { ...asset, strike: 25600 })).toBe(false);
    expect(matches(chart, { ...asset, option: 'PE' })).toBe(false);
    const orders: Order[] = [o, { ...o, id: 'b' }, { ...o, positionId: undefined, id: 'c', intent: 'ENTRY' }];
    expect(lines({ ...book, orders }, chart, defaults).map(r => r.title)).toEqual(['Long', 'T1', 'T2', 'SELL LMT']);
    expect(lines(book, chart, { ...defaults, show: false })).toHaveLength(0);
  });
  it('stacks nearby visible labels without changing the anchor prices', () => {
    const result = stack([9, 9, 97, 105].map((y, id) => ({ y, id: String(id) })), 100);
    expect(result.map(item => item.y)).toEqual([9, 9, 97]);
    expect(result[1].center - result[0].center).toBeGreaterThanOrEqual(26);
  });
  it('groups actual trades by candle and side and skips gaps', () => {
    const trades = [15, 19, 88].map(ms => ({ ...p, price: 170, orderId: 'x', time: new Date(ms).toISOString() }));
    expect([...executionGroups(trades, [10, 100], 50).values()].map(g => g.length)).toEqual([2]);
  });
  it('deduplicates updates, rejects revision gaps and reconciles with snapshots', () => {
    const next = { version: 4, previous: 3, orders: [], account: book.account, mode: book.mode };
    const closed = mergeBook(book, next);
    expect(closed.orders).toHaveLength(0);
    expect(mergeBook(closed, book)).toBe(closed);
    expect(mergeBook(closed, next)).toBe(closed);
    expect(() => mergeBook(book, { ...next, version: 6, previous: 5 })).toThrow();
    expect(mergeBook(closed, { ...book, version: 8 }).orders).toHaveLength(1);
  });
});
