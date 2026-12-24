import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import IndicesPage from './IndicesPage';
import { fallbackIndices, parseDirectory, useIndexResource } from './indexDataService';
import { calloutHeight, calloutWidth, mapCallouts, regionCamera, screenPoint } from './indicesMapModel';
import { countryMarkets } from './indicesMarkets';

const api = '/api/v1/market/upstox';
const directory = api + '/indices';
const prices = [
  { id: 'nifty-50', value: 26150.55, sessionChangePercent: 2.12, marketState: 'CLOSED' },
  { id: 'bank-nifty', value: 64787.15, sessionChangePercent: -2.77, marketState: 'OPEN' },
  { id: 'gift-nifty', value: 26103.75, sessionChangePercent: 0, marketState: 'OPEN',
    freshness: 'DELAYED', instrumentKey: 'GLOBAL_INDEX|SGX NIFTY' },
  { id: 'spx', value: 6500, sessionChangePercent: -.65, marketState: 'CLOSED' },
  { id: 'ftse', value: 8000, sessionChangePercent: 0, marketState: 'OPEN', timestamp: 1 },
  { id: 'dax', value: 24000, sessionChangePercent: -.15, marketState: 'OPEN' },
  { id: 'nikkei-225', value: 48500, sessionChangePercent: 1.15, marketState: 'CLOSED' },
];
const bar = { start: Date.parse('2026-11-25T09:15:00+05:30'), open: 25_000, high: 25_200, low: 24_900, close: 25_100 };
const bars = [bar, { ...bar, start: bar.start + 60_000, close: 25_150 }];
const reply = (value: unknown) => new Response(JSON.stringify(value), { headers: { 'Content-Type': 'application/json' } });
const fixtures = (url: string) => {
  if (url === directory) return reply(fallbackIndices);
  if (url === api) return reply({ revision: 1, connection: 'CONNECTED', freshnessMs: 90_000, quotes: prices.map((quote) => ({
    provider: 'Upstox', unit: 'points', timestamp: Date.now(), session: '2026-11-25', delivery: 'SNAPSHOT', ...quote,
  })) });
  if (url.endsWith('/nifty-50/candles')) return reply({ instrumentId: 'nifty-50', interval: '1m', session: '2026-11-25',
    candles: bars.map((bar) => ({ ...bar, revision: 1, provisional: false })) });
  if (url === directory + '/ndx/minute') return reply(bars);
  return reply([]);
};

function Location() {
  const { search } = useLocation();
  return <span data-testid="location">{search}</span>;
}

function IndicesRoute() {
  const catalog = useIndexResource('', parseDirectory);
  return <IndicesPage catalog={catalog.value ?? fallbackIndices} catalogLoading={catalog.loading} />;
}

function open(path: string, respond: (url: string, request: RequestInit) => Response | Promise<Response> = fixtures) {
  const fetch = vi.fn(async (url: string, request: RequestInit) => respond(url, request));
  vi.stubGlobal('fetch', fetch);
  render(<MemoryRouter initialEntries={[path]}><Location />
    <Routes><Route path="/indices" element={<IndicesRoute />} /></Routes>
  </MemoryRouter>);
  return fetch;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it.each(['/indices', '/indices?country=ZZ'])('defaults to India, preserves all configured indices, and loads only its active history from %s', async (url) => {
  const fetch = open(url);
  const country = within(await screen.findByRole('region', { name: 'India' }));
  await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('?country=IN'));
  expect(await country.findByText('26,150.55', { selector: 'strong' })).toBeVisible();
  expect(country.getByText('Market closed')).toBeVisible();
  expect(await country.findByRole('group', { name: 'Nifty 50 chart, 1D' })).toBeVisible();
  expect(fetch).toHaveBeenCalledWith(api + '/nifty-50/candles', expect.anything());
  expect(fetch.mock.calls.some(([url]) => url.endsWith('/minute') || url.endsWith('/daily'))).toBe(false);
  const map = within(screen.getByRole('region', { name: 'World indices map' }));
  expect(map.getByRole('button', { name: 'India' })).toHaveAttribute('data-move', 'gain');
  expect(map.getByRole('button', { name: 'United Kingdom' })).toHaveAttribute('data-move', 'flat');
  expect(map.getByRole('button', { name: 'United States' })).toHaveAttribute('data-move', 'loss');

  const table = within(country.getByRole('table', { name: 'India indices' }));
  for (const name of [
    'Nifty 50', 'Bank Nifty', 'Sensex', 'Nifty Midcap 100', 'Nifty Smallcap 100', 'India VIX',
    'Nifty Next 50', 'Nifty 500V', 'Nifty IT', 'Nifty FMCG', 'Nifty Pharma', 'Nifty Metal', 'Nifty Oil & Gas',
    'Nifty Auto', 'Fin Nifty',
  ]) {
    expect(table.getByRole('button', { name })).toBeVisible();
  }
  fireEvent.click(table.getByRole('cell', { name: '64,787.15' }));
  expect(country.getByRole('heading', { name: 'Bank Nifty' })).toBeVisible();
  expect(country.getByRole('link', { name: 'Open chart' })).toHaveAttribute('href', '/indices/bank-nifty');
  expect(map.getByRole('button', { name: 'India' })).toHaveAttribute('data-move', 'gain');
  expect(await country.findByText('Intraday history unavailable.')).toBeVisible();
  fireEvent.click(table.getByRole('button', { name: /GIFT Nifty/ }));
  expect(country.getByText('Index futures · NSE IX')).toHaveAttribute('title', 'GLOBAL_INDEX|SGX NIFTY');
  expect(country.getByText('Delayed', { selector: '[data-status]' })).toBeVisible();
  expect(country.getByText(/Upstox · Quote session/)).toBeVisible();
});

it('positions the hover card beside the hovered country and keeps it inside the map', async () => {
  open('/indices');
  await screen.findByRole('group', { name: 'Nifty 50 chart, 1D' });
  const map = within(screen.getByRole('region', { name: 'World indices map' }));
  const svg = map.getByRole('group', { name: 'Country benchmarks' });
  vi.spyOn(svg, 'getBoundingClientRect').mockReturnValue(new DOMRect(100, 50, 920, 560));
  const us = map.getByRole('button', { name: 'United States' });
  const japan = map.getByRole('button', { name: 'Japan' });

  fireEvent.pointerEnter(us, { clientX: 375, clientY: 250 });
  const tooltip = map.getByRole('tooltip');
  vi.spyOn(tooltip, 'offsetWidth', 'get').mockReturnValue(160);
  vi.spyOn(tooltip, 'offsetHeight', 'get').mockReturnValue(96);
  expect(tooltip).toHaveTextContent('United States');
  expect(tooltip).toHaveStyle({ left: '287px' });

  fireEvent.pointerOut(us, { relatedTarget: japan, clientX: 1000, clientY: 580 });
  expect(tooltip).toHaveTextContent('Japan');
  expect(tooltip).toHaveStyle({ left: '728px', top: '456px' });

  fireEvent.pointerLeave(japan);
  expect(map.queryByRole('tooltip')).toBeNull();
});

it('opens a shared country directly on the map without the directory toolbar', async () => {
  open('/indices?country=JP');
  expect(await screen.findByRole('heading', { name: 'Japan', level: 2 })).toBeVisible();
  const map = within(screen.getByRole('region', { name: 'World indices map' }));
  const uk = map.getByRole('button', { name: 'United Kingdom' });
  fireEvent.focus(uk);
  const tooltip = within(map.getByRole('tooltip'));
  expect(tooltip.getByText('FTSE 100')).toBeVisible();
  await waitFor(() => expect(tooltip.getByText('Market open · Stale')).toBeVisible());
  expect(map.getByRole('button', { name: 'Japan' })).toHaveAttribute('aria-pressed', 'true');
  fireEvent.keyDown(uk, { key: 'Enter' });
  expect(screen.getByRole('heading', { name: 'United Kingdom', level: 2 })).toBeVisible();
  expect(screen.getByTestId('location')).toHaveTextContent('?country=GB');

  expect(screen.queryByRole('heading', { name: 'Indices' })).toBeNull();
  expect(screen.queryByRole('combobox', { name: 'Search country or index' })).toBeNull();
  expect(screen.queryByRole('group', { name: 'Market region' })).toBeNull();
  expect(screen.queryByRole('group', { name: 'Indices view' })).toBeNull();
  fireEvent.click(map.getByRole('button', { name: 'United States' }));
  fireEvent.click(screen.getByRole('button', { name: 'US Tech 100' }));
  expect(await screen.findByRole('group', { name: 'US Tech 100 chart, 1D' })).toBeVisible();
  expect(screen.getByTestId('location')).toHaveTextContent('?country=US');
});

it('zooms with the wheel over the map and leaves scrolling elsewhere alone', async () => {
  open('/indices');
  const map = await screen.findByRole('group', { name: 'Country benchmarks' });
  expect(fireEvent.wheel(map, { deltaY: -100, clientX: 350, clientY: 200 })).toBe(false);
  expect(Number(map.getAttribute('data-zoom'))).toBeGreaterThan(1);
  expect(fireEvent.wheel(screen.getByRole('region', { name: 'India' }), { deltaY: 100 })).toBe(true);
  expect(Number(map.getAttribute('data-zoom'))).toBeGreaterThan(1);
  fireEvent.wheel(map, { deltaY: 100, clientX: 350, clientY: 200 });
  expect(map).toHaveAttribute('data-zoom', '1.00');
});

it('keeps shared regional map links working', async () => {
  open('/indices?country=GB&region=europe');
  const map = within(await screen.findByRole('region', { name: 'World indices map' }));
  expect(map.queryByRole('button', { name: 'Japan' })).toBeNull();
  expect(Number(map.getByRole('group', { name: 'Country benchmarks' }).getAttribute('data-zoom'))).toBeGreaterThan(1);
  fireEvent.click(map.getByRole('button', { name: 'Germany' }));
  expect(screen.getByTestId('location')).toHaveTextContent('?country=DE&region=europe');
});

it('keeps loading and missing data distinct and ignores a late intraday response after switching', async () => {
  let finishQuotes!: (response: Response) => void;
  let finishHistory!: (response: Response) => void;
  const quotes = new Promise<Response>((resolve) => { finishQuotes = resolve; });
  const history = new Promise<Response>((resolve) => { finishHistory = resolve; });
  const fetch = open('/indices', (url) => url === api ? quotes : url.endsWith('/nifty-50/candles') ? history : fixtures(url));
  const panel = within(await screen.findByRole('region', { name: 'India' }));
  expect(panel.getByText('Loading', { selector: '[data-status]' })).toBeVisible();
  expect(panel.getByText('Loading intraday history…')).toBeVisible();
  fireEvent.click(panel.getByRole('button', { name: 'Sensex' }));
  expect(await panel.findByText('Intraday history unavailable.')).toBeVisible();
  expect(fetch.mock.calls.find(([url]) => url.endsWith('/nifty-50/candles'))?.[1].signal?.aborted).toBe(true);
  await act(async () => {
    finishHistory(fixtures(api + '/nifty-50/candles'));
    finishQuotes(fixtures(api));
  });
  expect(panel.queryByRole('group', { name: /chart, 1D/ })).toBeNull();
  expect(panel.getByText('Unavailable', { selector: '[data-status]' })).toBeVisible();
  expect(panel.getByText('—', { selector: '.mp-indices-headline > strong' })).toBeVisible();
});

it.each([{ width: 318, height: 230 }, { width: 920, height: 570 }])('places the selected callout first without overlapping at $width px', (size) => {
  const countries = countryMarkets(fallbackIndices, []);
  const camera = regionCamera('all', size);
  const callouts = mapCallouts(countries.map((country) => ({ country, ...screenPoint(country.anchor, camera, size) })),
    'DE', size, camera.zoom);
  expect(callouts[0]?.country.code).toBe('DE');
  for (const [index, callout] of callouts.entries()) {
    expect(callout.left + calloutWidth).toBeLessThan(size.width);
    expect(callout.top + calloutHeight).toBeLessThan(size.height);
    for (const other of callouts.slice(index + 1)) {
      expect(Math.abs(other.left - callout.left) >= calloutWidth || Math.abs(other.top - callout.top) >= calloutHeight).toBe(true);
    }
  }
});
