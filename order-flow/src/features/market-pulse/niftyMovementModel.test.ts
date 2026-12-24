import { describe, expect, it } from 'vitest';
import type { Constituent } from './indexDataService';
import { movementBreadth, movementColors, movementFill, movementLayout, movementStocks, type MovementStock } from './niftyMovementModel';

const timestamp = Date.parse('2026-08-31T10:00:00Z');
const key = 'NSE_EQ|IN0000000001';
const member: Constituent = { symbol: 'BANK', name: 'Bank', sector: 'Financial Services', instrumentKey: key,
  quote: { value: 102, changePercent: 2, timestamp, session: '2026-08-31', marketState: 'CLOSED',
    freshnessMs: 90_000, streaming: false } };
const stock = (symbol: string, change: number | null): MovementStock => ({ id: symbol, symbol, name: symbol, change,
  timestamp, marketState: 'CLOSED' });

type Tile = ReturnType<typeof movementLayout>[number];
const touches = (a: Tile, b: Tile) => a.points.filter((point) => b.points.includes(point)).length === 2;
const area = ({ points }: Tile) => points.reduce((sum, point, index) => {
  const next = points[(index + 1) % points.length];
  return sum + (point.x * next.y - point.y * next.x) / 2;
}, 0);

describe('Nifty movement', () => {
  it('counts unrounded changes for the 19 advancing and 31 declining fixture', () => {
    const stocks = Array.from({ length: 50 }, (_, index) => stock(String(index), index < 19 ? 0.0001 : -0.0001));
    const result = movementBreadth(stocks);
    expect(result).toEqual({ advancing: 19, declining: 31, unchanged: 0, available: 50, total: 50,
      ratio: 19 / 31, net: -12 });
    expect(result.advancing / result.available).toBe(0.38);
    expect(result.declining / result.available).toBe(0.62);
    expect(result.ratio?.toFixed(2)).toBe('0.61');
    expect(movementBreadth([stock('INVALID', NaN), stock('MISSING', null)])).toMatchObject({
      available: 0, ratio: null, net: null,
    });
  });

  it('uses the newest valid shared price, deduplicates listings, and rejects invalid closes', () => {
    const quote = { id: 'bank', instrumentKey: key, value: 108, previousClose: 100, sessionChange: 8,
      sessionChangePercent: 8, timestamp: timestamp + 1000, marketState: 'CLOSED' as const };
    expect(movementStocks([{ ...member, quote: null }, member], [quote], '1D', [])).toMatchObject([{ change: 8 }]);
    expect(movementStocks([member], [{ ...quote, timestamp: timestamp - 1000 }], '1D', []))
      .toMatchObject([{ change: 2 }]);
    expect(movementStocks([member], [{ ...quote, previousClose: 0 }], '1D', [])).toMatchObject([{ change: null }]);
    expect(movementStocks([member], [{ ...quote, previousClose: null }], '1D', [])).toMatchObject([{ change: null }]);
  });

  it('uses the last daily close on or before the calendar lookback, including holidays and short months', () => {
    const history = [
      { date: '2026-08-25', closes: { [key]: 120 } },
      { date: '2026-08-24', closes: { [key]: 0 } },
      { date: '2026-08-21', closes: { [key]: 100 } },
      { date: '2026-07-31', closes: { [key]: 110 } },
      { date: '2026-07-30', closes: { [key]: 75 } },
    ];
    expect(movementStocks([member], [], '1W', history)[0].change).toBe(2);
    expect(movementStocks([member], [], '1M', history)[0].change).toBeCloseTo(-7.2727);
    expect(movementStocks([member], [], '1M', history.slice(0, 3))[0].change).toBeNull();
    const march = { ...member, quote: { ...member.quote!, session: '2026-03-31' } };
    expect(movementStocks([march], [], '1M', [
      { date: '2026-03-02', closes: { [key]: 120 } }, { date: '2026-02-27', closes: { [key]: 100 } },
    ])[0].change).toBe(2);
  });

  it.each([0.55, 1.65, 2.8])('keeps every tile connected and ranks moves at row scale %s', (scale) => {
    const stocks = [stock('BIGLOSS', -2), stock('BIGGAIN', 2), stock('LOWLOSS', -0.1), stock('LOWGAIN', 0.05),
      stock('ALOSS', -1.4), stock('ZLOSS', -1.4), stock('NOCHANGE', 0), stock('MISSING', null),
      ...Array.from({ length: 42 }, (_, i) => stock(`STOCK${i}`, (i < 22 ? -1 : 1) * 0.8))];
    const tiles = movementLayout(stocks, scale);
    const find = (symbol: string) => tiles.find(({ stock }) => stock.symbol === symbol)!;
    expect(tiles).toHaveLength(50);
    expect(movementLayout([...stocks].reverse(), scale)).toEqual(tiles);
    expect(touches(find('BIGLOSS'), find('BIGGAIN'))).toBe(true);
    expect(find('BIGLOSS').cell.x).toBeLessThan(find('BIGGAIN').cell.x);
    expect(find('BIGLOSS').cell.row).toBe(0);
    expect(find('BIGGAIN').cell.row).toBe(0);
    expect(Math.max(...tiles.filter(({ tone }) => tone === 'loss').map(({ cell }) => cell.x)))
      .toBeLessThanOrEqual(Math.min(...tiles.filter(({ tone }) => tone === 'gain').map(({ cell }) => cell.x)));
    expect(area(find('BIGLOSS')) / area(find('BIGGAIN'))).toBeCloseTo(1, 1);
    expect(area(find('BIGGAIN'))).toBeGreaterThan(area(find('LOWGAIN')) * 1.3);
    expect(area(find('BIGLOSS'))).toBeGreaterThan(area(find('LOWLOSS')) * 1.3);
    expect(find('BIGLOSS').level).toBe(2);
    expect(find('BIGGAIN').level).toBe(2);
    expect(find('LOWLOSS').level).toBe(0);
    expect(find('LOWGAIN').level).toBe(0);
    expect(find('NOCHANGE').tone).toBe('flat');
    expect(find('MISSING').tone).toBe('unavailable');
    const connected = new Set<Tile>([tiles[0]]);
    for (const tile of connected) tiles.filter((other) => touches(tile, other)).forEach((other) => connected.add(other));
    expect(connected.size).toBe(50);
    expect(tiles.every(({ points }) => points.length === 6)).toBe(true);
  });

  it.each([-1, 1])('centers the strongest move in a one-sided market (%s)', (sign) => {
    const tiles = movementLayout(Array.from({ length: 50 }, (_, i) => stock(`STOCK${i}`, sign * (i + 1))), 2.8);
    expect(tiles).toHaveLength(50);
    expect(tiles.every(({ tone }) => tone === (sign > 0 ? 'gain' : 'loss'))).toBe(true);
    expect(tiles.find(({ stock }) => stock.symbol === 'STOCK49')?.cell).toEqual({ x: -1, row: 0 });
  });

  it('applies the seven swatches across each direction’s range and distinguishes missing data', () => {
    const stocks = [-5, -3, -1, 0, 2, 3, 4, null].map((change, i) => stock(String(i), change));
    const palette = movementColors(stocks);
    expect(stocks.map(({ id }) => {
      const { tone, level } = palette.get(id)!;
      return movementFill(tone, level);
    })).toEqual(['#f53246', '#b22732', '#801620', '#2d2d2d', '#193429', '#086b3d', '#079d51', 'var(--mp-control)']);
  });

  it('uses the strongest swatch when a direction has only one magnitude', () => {
    const palette = movementColors([stock('A', 1), stock('B', 1), stock('C', -1)]);
    expect([...palette.values()].map(({ tone, level }) => movementFill(tone, level)))
      .toEqual(['#f53246', '#079d51', '#079d51']);
  });
});
