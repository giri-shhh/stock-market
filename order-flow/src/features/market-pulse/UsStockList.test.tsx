import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { forgetRemembered } from '@/lib/remembered';
import { UsStockList } from './UsStockList';
import { DayRange } from './UsStockRow';
import { display, overlay, type Stock } from './usExplorer';
import type { UsPrice } from './usMarket';

const stock: Stock = { symbol: 'BRK.B', name: 'Berkshire Hathaway', date: '2026-12-11', price: 105, previous: 100,
  high: 110, low: 100, volume: 10000, avg: 5000, feed: 'iex', percent: 5, lastTrade: '2026-12-11T16:00:00Z' };

function mount(fail = false) {
  const calls: URLSearchParams[] = [];
  const saved = new Set<string>();
  vi.stubGlobal('fetch', vi.fn(async (path: string) => {
    const { pathname, searchParams } = new URL(path, 'http://localhost');
    if (pathname.endsWith('/favorites')) return Response.json([...saved]);
    if (pathname.endsWith('/favorites/BRK.B')) {
      if (fail) return new Response('', { status: 503 });
      if (searchParams.get('selected') === 'true') saved.add(stock.symbol);
      else saved.delete(stock.symbol);
      return Response.json(saved.size === 1);
    }
    if (pathname.endsWith('/explorer')) {
      calls.push(searchParams);
      const empty = searchParams.get('q') === 'none' || (searchParams.get('scan') === 'Watchlist' && !saved.size);
      return Response.json({ rows: empty ? [] : [stock], total: empty ? 0 : 1, exchanges: ['NYSE'], date: stock.date });
    }
    if (pathname.endsWith('/series')) return Response.json(searchParams.get('symbols')!.split(',').map(symbol =>
      ({ ...stock, symbol, trend: [102,101,105] })));
    return Response.json([]);
  }));
  function Current() { return <output data-testid="route">{useLocation().pathname}</output>; }
  const view = render(<MemoryRouter><UsStockList /><Current /></MemoryRouter>);
  return { calls, saved, ...view };
}
afterEach(() => { vi.unstubAllGlobals(); forgetRemembered(); });

it('loads labeled ETF proxies, intraday paths and a preview without navigating', async () => {
  mount();
  expect(screen.getByLabelText('Loading stocks')).toBeVisible();
  expect(await screen.findByText(/ONEQ · Fidelity/)).toBeVisible();
  const benchmarks = screen.getByLabelText('US market benchmarks');
  expect(benchmarks.querySelectorAll('svg')).toHaveLength(4);
  const row = await screen.findByRole('link', { name: /BRK.B/ });
  expect(row).toHaveAttribute('href','/stocks/us/brk-b');
  fireEvent.click(row);
  const dialog = await screen.findByRole('dialog', { name: 'Stock overview' });
  expect(within(dialog).getByRole('link', { name: 'Open full chart' })).toHaveAttribute('href','/stocks/us/brk-b#us-chart');
  fireEvent.click(within(dialog).getByLabelText('Close'));
  fireEvent.doubleClick(row);
  expect(screen.getByTestId('route')).toHaveTextContent('/stocks/us/brk-b');
});

it('saves stars and filters the watchlist without opening the preview', async () => {
  const { saved } = mount();
  fireEvent.click(await screen.findByLabelText('Add BRK.B to watchlist'));
  await waitFor(() => expect(saved.has('BRK.B')).toBe(true));
  expect(screen.queryByRole('dialog')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Watchlist' }));
  fireEvent.click(await screen.findByLabelText('Remove BRK.B from watchlist'));
  expect(await screen.findByText(/Star a stock/)).toBeVisible();
});

it('rolls back a rejected favorite', async () => {
  mount(true);
  fireEvent.click(await screen.findByLabelText('Add BRK.B to watchlist'));
  expect(await screen.findByRole('alert')).toHaveTextContent('could not be saved');
  expect(screen.getByLabelText('Add BRK.B to watchlist')).toBeEnabled();
});

it('sends ranks, numeric filters and debounced search to the server and restores column choices', async () => {
  const { calls, unmount } = mount();
  await screen.findByRole('table');
  fireEvent.click(screen.getByRole('button', { name: 'Losers' }));
  await waitFor(() => expect(calls.at(-1)?.get('sort')).toBe('percent'));
  expect(calls.at(-1)?.get('desc')).toBe('false');
  fireEvent.click(screen.getByLabelText('Filters'));
  fireEvent.change(screen.getByLabelText('min Price (USD)'), { target: { value: '80' } });
  fireEvent.click(screen.getByText('Apply filters'));
  await waitFor(() => expect(calls.at(-1)?.get('min_price')).toBe('80'));
  fireEvent.click(screen.getByLabelText('Columns'));
  fireEvent.click(screen.getByLabelText('Volume'));
  fireEvent.click(screen.getByLabelText('Close'));
  fireEvent.change(screen.getByLabelText('Search US stocks'), { target: { value: 'none' } });
  expect(await screen.findByText('No stocks match your search.')).toBeVisible();
  expect(calls.at(-1)?.get('q')).toBe('none');
  unmount();
  mount();
  await screen.findByRole('table');
  expect(screen.queryByRole('columnheader', { name: 'Volume' })).toBeNull();
});

it('clamps range markers and handles a flat session and unavailable earnings', () => {
  const view = render(<DayRange row={{ ...stock, price: 120 }} />);
  expect(view.container.querySelector('b')?.style.left).toBe('100%');
  view.rerender(<DayRange row={{ ...stock, high: 100 }} />);
  expect(view.container.querySelector('b')?.style.left).toBe('50%');
  expect(display(stock,'pe')).toBe('—');
  expect(display({ ...stock, eps: -1 },'pe')).toBe('N/M');
});

it('merges newer regular prices while rejecting stale and out-of-session changes', () => {
  const live: UsPrice = { symbol: stock.symbol, price: 107, session: 'REGULAR', feed: 'iex', revision: 0,
    previousClose: 100, change: 7, percent: 7, source: 'LIVE', lastTrade: '2026-12-11T16:01:00Z', candle: null,
    daily: { timestamp: '2026-12-11T05:00:00Z', close: 106, high: 110, low: 100, open: 102, volume: 15000 } };
  expect(overlay(stock,live)).toMatchObject({ price: 107, percent: 7, rvol: 3 });
  expect(overlay(stock,{ ...live, lastTrade: '2026-12-11T15:59:00Z' })).toBe(stock);
  expect(overlay(stock,{ ...live, session: 'AFTER_HOURS' })).toMatchObject({ price: 106, after: 107 });
});
