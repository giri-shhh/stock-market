import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import { changeFilter } from './Filters';
import { Results } from './Results';
import { color, radius, scale, scatter } from './scaling';
import { defaults, request, restoreScreen, type Stock } from './model';

const stock: Stock = { id: 'a', quoteId: 'qa', exchange: 'NSE', isin: 'a', symbol: 'AAA', pe: 10, roce: 8, revenue: -2 };
it('combines and removes filters without dropping search or sort', () => {
  const filters = changeFilter({ sector: 'Bank' }, 'pe', [5, 20]);
  const query = JSON.parse(request({ ...defaults, filters, search: 'aaa' }, []));
  expect(query.filters).toEqual([{ metric: 'sector', operator: 'EQ', value: 'Bank' },
    { metric: 'pe', operator: 'BETWEEN', min: 5, max: 20 }]);
  expect(query.search).toBe('aaa');
  expect(query.sort).toEqual(defaults.sort);
  expect(changeFilter(filters, 'pe')).toEqual({ sector: 'Bank' });
});
it('round trips a saved screen and rejects malformed filter state', () => {
  const saved = { ...defaults, selection: 'a', mapping: { ...defaults.mapping, z: 'week' },
    filters: { price: [5, 20] }, widths: { symbol: 122 }, panels: { filters: false, insight: true } };
  expect(restoreScreen(JSON.stringify(saved))).toEqual(saved);
  expect(() => restoreScreen(JSON.stringify({ ...saved, filters: { pe: {} } }))).toThrow();
});
it('maps negatives and constants, and only uses valid log scales', () => {
  expect(scale([-1, 0, 1], true, false).at(0)).toBe(.5);
  expect(scale([2, 2], false, false).at(2)).toBe(.5);
  const log = scale([1, 10, 100], true, false);
  expect(log.at(10)).toBeCloseTo(.5);
  expect(log.original(.5)).toBeCloseTo(10);
  expect(scale(Array.from({ length: 100 }, (_,i) => i), false, true).max).toBe(97);
  expect(radius(8,64)).toBeCloseTo(.27);
  expect(color(-1,1,2)).toBe(color(1,1,2));
  expect(color(-2,1,2)).toBe('#ff545b');
  expect(color(2,1,2)).toBe('#00ed68');
});
it('excludes only missing axes and preserves identity on reassignment', () => {
  const rows = [stock, { ...stock, id: 'b', revenue: 10, pe: 2 }, { ...stock, id: 'c', roce: undefined }];
  const data = scatter(rows, defaults.mapping);
  expect(data.excluded).toBe(1);
  expect(data.points[0]).toMatchObject({ x: 6, y: -2.5, z: 0 });
  const next = scatter(rows, { ...defaults.mapping, x: 'revenue', z: 'pe' });
  expect(next.points[0]).toMatchObject({ row: stock, x: -6, y: 2.5 });
});
it('virtualizes 5000 rows and selects the same stock object as the chart', () => {
  const rows = Array.from({ length: 5000 }, (_,i) => ({ ...stock, id: 'a' + i, symbol: 'ABC' + i }));
  const select = vi.fn();
  render(<MemoryRouter><Results config={defaults} rows={rows} select={select} selected="a1" update={vi.fn()} /></MemoryRouter>);
  const visible = screen.getAllByRole('row');
  expect(visible.length).toBeLessThan(60);
  expect(visible[2]).toHaveAttribute('aria-selected', 'true');
  fireEvent.click(visible[3]);
  expect(select).toHaveBeenCalledWith(rows[2]);
  expect(scatter(rows, defaults.mapping).points.length).toBe(5000);
});
