import { expect, it } from 'vitest';
import { parseConstituents } from './indexDataService';
import { groupMovementStocks, movementClassifications } from './niftyMovementGrouping';
import { movementColors, movementLayout, movementStocks } from './niftyMovementModel';
import { clusterLayout, fitMovementView, groupedTileWidth, zoomMovementView } from './niftyMovementViewport';

const date = '2026-12-08';
const companies = Array.from({ length: 50 }, (_, i) => ({
  symbol: `STOCK${i}`, name: `Company ${i}`,
  ...(i < 48 ? { sector: `Sector ${i < 16 ? 0 : i % 8}` } : {}), stockId: `nse-company-${i}`,
  quote: { value: 100, changePercent: (i - 20) / 5 },
}));

it('retains every constituent, packs nonoverlapping groups and keeps the original heat colors', () => {
  const stocks = movementStocks(parseConstituents(companies), [], '1D', []);
  expect(stocks).toHaveLength(50);
  const groups = groupMovementStocks(stocks, 'Sector');
  expect(groups.find(({ label }) => label === 'Unclassified')?.stocks).toHaveLength(2);
  expect(groups.flatMap(({ stocks }) => stocks.map(({ id }) => id)).sort()).toEqual(stocks.map(({ id }) => id).sort());
  const palette = movementColors(stocks);
  for (const { stock, tone, level } of movementLayout(stocks, 1.65)) expect(palette.get(stock.id)).toEqual({ tone, level });

  for (const size of [{ width: 1000, height: 480 }, { width: 320, height: 640 }]) {
    const layout = clusterLayout(groups, size);
    const refreshed = clusterLayout(groupMovementStocks(stocks.map((stock) => ({ ...stock, change: 1 })), 'Sector'), size);
    const positions = (value: typeof layout) => value.clusters.map(({ x, y, tiles }) => [x, y, tiles.map(({ points }) => points)]);
    expect(positions(layout)).toEqual(positions(refreshed));
    expect(layout.clusters.some(({ x }) => x > 0)).toBe(true);
    const fit = fitMovementView(layout, size);
    expect(fit.x).toBeGreaterThan(0);
    expect(fit.y).toBeGreaterThan(0);
    layout.clusters.forEach((cluster, i) => {
      for (const { points } of cluster.tiles) {
        expect(points[1].x - points[4].x).toBe(groupedTileWidth);
        expect(points.every(({ x, y }) => x >= 0 && x <= cluster.width && y >= 0 && y <= cluster.height)).toBe(true);
      }
      for (const other of layout.clusters.slice(i + 1)) {
        expect(cluster.x + cluster.width < other.x || other.x + other.width < cluster.x
          || cluster.y + cluster.height < other.y || other.y + other.height < cluster.y).toBe(true);
      }
    });
  }
});

it('sorts sector returns across the columns of a staggered honeycomb', () => {
  const changes = [2, null, -1, 0, -3, 1, -2, 3];
  const stocks = movementStocks(parseConstituents(companies.slice(0, changes.length)), [], '1D', [])
    .map((stock, index) => ({ ...stock, change: changes[index] }));
  const groups = groupMovementStocks(stocks, 'Sector');
  const viewport = { width: 900, height: 480 };
  const [original] = clusterLayout(groups, viewport).clusters;
  const [sorted] = clusterLayout(groups, viewport, true).clusters;
  const leftToRight = [...sorted.tiles].sort((a, b) => a.points[0].x - b.points[0].x || a.points[0].y - b.points[0].y);

  expect(leftToRight.map(({ stock }) => stock.change)).toEqual([-3, -2, -1, null, 0, 1, 2, 3]);
  expect(original.tiles.map(({ stock }) => stock.change)).toEqual(changes);
  expect(sorted.tiles.map(({ points }) => points)).toEqual(expect.arrayContaining(original.tiles.map(({ points }) => points)));
});

it('uses different quarterly inputs for growth and earnings and requires consecutive fiscal quarters', () => {
  const stocks = movementStocks(parseConstituents(companies.slice(0, 4)), [], '1D', []);
  const prior = { periodEnd: '2026-03-31', revenue: 100, netProfit: 100 };
  const latest = { periodEnd: '2026-06-30', revenue: 110, netProfit: 109 };
  const reports = { rows: new Map([
    ['nse-company-0', [prior, latest]],
    ['nse-company-1', [latest, { ...prior, revenue: 101, netProfit: 90 }]],
    ['nse-company-2', [latest, { ...prior, periodEnd: '2025-12-31' }]],
    ['nse-company-3', [latest, { ...prior, netProfit: -10 }]],
  ]), fetchedDate: date, failures: 0 };
  const growth = movementClassifications('Growth', undefined, reports);
  const earnings = movementClassifications('Strong Earnings', undefined, reports);
  expect(growth.dates).toEqual([date]);
  expect([...growth.groups.values()]).toEqual(['Revenue growth ≥10%', 'Revenue growth <10%', 'Revenue growth ≥10%']);
  expect([...earnings.groups.values()]).toEqual(['Other earnings', 'Strong earnings', 'Other earnings']);
  const grouped = groupMovementStocks(stocks, 'Growth', growth.groups);
  expect(grouped.find(({ label }) => label === 'No data')?.stocks[0].id).toBe('nse-company-2');
});

it('uses valid reported ratios and distinguishes zero yield from missing data', () => {
  const snapshot = Date.parse(`${date}T02:00:00Z`);
  const ratio = (label: string, value: string) => ({ label, value, fetchedAt: snapshot, period: null });
  const ratios = { rows: new Map([
    ['a', [ratio('ROE', '15%'), ratio('P/E', '1'), ratio('Dividend yield', '2%')]],
    ['b', [ratio('ROE', '20%'), ratio('P/E', '-1'), ratio('Dividend yield', '0')]],
    ['c', [ratio('ROE', '20%'), ratio('Dividend yield', 'N/A')]],
  ]), fetchedDate: date, failures: 0 };
  expect([...movementClassifications('Strong Fundamentals', ratios).groups]).toEqual([
    ['a', 'Strong fundamentals'], ['b', 'Other fundamentals'],
  ]);
  const yieldGroups = movementClassifications('Dividend Yield', ratios);
  expect(yieldGroups.dates).toEqual([date]);
  expect([...yieldGroups.groups]).toEqual([['a', 'Dividend yield ≥2%'], ['b', 'Dividend yield <2%']]);
});

it('keeps the content under the pointer during a zoom and clamps extreme magnifications', () => {
  const scene = { width: 700, height: 410 }, viewport = { width: 500, height: 320 };
  const view = fitMovementView(scene, viewport);
  const pointer = { x: 130, y: 90 };
  const zoomed = zoomMovementView(view, 2, pointer, pointer, scene, viewport);
  expect((pointer.x - zoomed.x) / zoomed.scale).toBeCloseTo((pointer.x - view.x) / view.scale);
  expect((pointer.y - zoomed.y) / zoomed.scale).toBeCloseTo((pointer.y - view.y) / view.scale);
  expect(zoomMovementView(view, Infinity, pointer, pointer, scene, viewport).scale).toBe(2.5);
  expect(zoomMovementView(view, 0, pointer, pointer, scene, viewport).scale).toBeCloseTo(view.scale * .65);
});
