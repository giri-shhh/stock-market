import { describe, expect, it } from 'vitest';
import { stockTreemap } from './stockTreemap';

const move = (label: string, changePercent?: number | null) => ({ id: label, label, changePercent });
const area = ({ width, height }: { width: number; height: number }) => width * height;

describe('stock treemap', () => {
  it('packs the sample moves by magnitude and reserves a readable tile for JPM', () => {
    const india = stockTreemap([move('ICICIBANK', 3.44), move('HDFCBANK', 3.47), move('TCS', -2.1)], 256, 245);
    expect(india.map(({ stock }) => stock.label)).toEqual(['HDFCBANK', 'ICICIBANK', 'TCS']);
    expect(area(india[0]) / area(india[1])).toBeCloseTo(3.47 / 3.44);
    expect(india[0]).toMatchObject({ x: 0, y: 0 });

    const us = stockTreemap([
      move('AAPL', 1.2), move('MSFT', -1.4), move('AMZN', 2.1), move('GOOGL', 0.9),
      move('TSLA', -3.3), move('NVDA', -4.96), move('META', 1.6), move('BRK.B', 0.6), move('JPM', 0.09),
    ], 256, 245);
    expect(us[0]).toMatchObject({ stock: { label: 'NVDA' }, x: 0, y: 0 });
    const jpm = us.at(-1)!;
    expect(jpm).toMatchObject({ stock: { label: 'JPM' }, change: 0.09 });
    expect(jpm.width).toBeGreaterThanOrEqual(46);
    expect(jpm.height).toBeGreaterThanOrEqual(32);
    expect(area(jpm)).toBeLessThan(Math.min(...us.slice(0, -1).map(area)));
  });

  it('uses equal area for opposite changes, breaks ties by ticker, and moves unusable values to the end', () => {
    const quotes = [move('ZZZ', -4), move('BAD', Infinity), move('AAA', 4), move('ZERO', 0), move('NULL', null)];
    const layout = stockTreemap(quotes, 270, 245);
    expect(layout.map(({ stock, change }) => [stock.label, change])).toEqual([
      ['AAA', 4], ['ZZZ', -4], ['ZERO', 0], ['BAD', null], ['NULL', null],
    ]);
    expect(area(layout[0])).toBeCloseTo(area(layout[1]));
    expect(stockTreemap([...quotes].reverse(), 270, 245)).toEqual(layout);
  });

  it.each([228, 310, 490])('covers the panel without overlap for all-zero and missing moves at width %s', (width) => {
    const height = 245;
    const layout = stockTreemap(Array.from({ length: 9 }, (_, i) => move(`STOCK${i}`, i % 2 ? 0 : undefined)),
      width, height);
    expect(layout.reduce((sum, rect) => sum + area(rect), 0)).toBeCloseTo(width * height);
    layout.forEach((tile, index) => {
      expect(tile.width).toBeGreaterThan(0);
      expect(tile.height).toBeGreaterThan(0);
      expect(tile.x + tile.width).toBeLessThanOrEqual(width + 1e-8);
      expect(tile.y + tile.height).toBeLessThanOrEqual(height + 1e-8);
      layout.slice(0, index).forEach((other) => {
        const intersectionWidth = Math.min(tile.x + tile.width, other.x + other.width) - Math.max(tile.x, other.x);
        const intersectionHeight = Math.min(tile.y + tile.height, other.y + other.height) - Math.max(tile.y, other.y);
        expect(Math.min(intersectionWidth, intersectionHeight)).toBeLessThanOrEqual(1e-8);
      });
    });
  });
});
