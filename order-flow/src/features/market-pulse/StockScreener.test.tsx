import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { StockScreener } from './StockScreener';

const session = '2026-11-26';
const asOf = Date.parse(session + 'T11:29:00+05:30');
const reliance = {
  stock: { id: 'nse-reliance', quoteId: 'reliance', symbol: 'RELIANCE', name: 'Reliance Industries',
    exchange: 'NSE', status: 'SUPPORTED' },
  isin: 'INE002A01018',
  ltp: 3078.5, changePercent: 1.56, volume: 5_920_000, dayLow: 3000, dayHigh: 3090,
  yearLow: 2660, yearHigh: 3217, sector: 'Energy', timestamp: asOf, marketCap: 278_872_825_388.60,
};
const ongc = {
  stock: { id: 'nse-ongc', quoteId: 'ongc', symbol: 'ONGC', name: 'Oil and Natural Gas',
    exchange: 'NSE', status: 'SUPPORTED' },
  isin: 'INE213A01029',
  ltp: 295.4, changePercent: 1.18, sector: 'Energy', timestamp: asOf,
};
const coverage = {
  nifty50: true, nifty500: true, sectors: ['Energy'], buckets: [],
  sorts: ['STOCK', 'PRICE', 'CHANGE', 'VOLUME', 'HIGH', 'LOW', 'CAP'], activeSort: 'VOLUME', marketCapDate: session,
  quoted: 2, universeSize: 2, timestamp: asOf,
};
const json = (value: unknown) => new Response(JSON.stringify(value), { headers: { 'Content-Type': 'application/json' } });

function mount(url = '/stocks') {
  function CurrentUrl() {
    const location = useLocation();
    return <output data-testid="url">{location.search}</output>;
  }
  return render(<MemoryRouter initialEntries={[url]}><StockScreener /><CurrentUrl /></MemoryRouter>);
}

function page(url: URLSearchParams) {
  const records = url.get('minPrice') === '1000' ? [reliance] : [reliance, ongc];
  const sort = url.get('sort') ?? 'CHANGE';
  const direction = url.get('direction') ?? 'DESC';
  if ((sort === 'PRICE' || sort === 'CHANGE') && direction === 'ASC') records.reverse();
  return { rows: records, selectedMatches: records.some(({ stock }) => stock.id === url.get('selectedId')),
    refreshing: false, groups: { Energy: records.length }, coverage,
    total: records.length, sort, direction };
}

async function fetchPage(path: string) {
  if (path.endsWith('/manifest.json')) return json({
    RELIANCE: { file: 'RELIANCE.svg', name: 'Reliance Industries' },
    ONGC: { file: 'ONGC.png', name: 'ONGC', via: 'site-icon' },
  });
  return json(path.includes('/screener?') ? page(new URL(path, 'http://localhost').searchParams) : []);
}

afterEach(() => vi.unstubAllGlobals());

it('tries local artwork, ISIN logos and reviewed site icons before falling back to initials', async () => {
  vi.stubGlobal('fetch', vi.fn(fetchPage));
  mount();
  const relianceRow = await screen.findByRole('button', { name: 'Preview RELIANCE on NSE' });
  const ongcRow = screen.getByRole('button', { name: 'Preview ONGC on NSE' });
  await waitFor(() => expect(relianceRow.querySelector('img')).toHaveAttribute('src', '/brand/underlyings/RELIANCE.svg'));
  fireEvent.error(relianceRow.querySelector('img')!);
  expect(relianceRow.querySelector('img')).toHaveAttribute('src', '/stock-logos/INE002A01018.svg');
  expect(ongcRow.querySelector('img')).toHaveAttribute('src', '/stock-logos/INE213A01029.svg');
  fireEvent.error(ongcRow.querySelector('img')!);
  expect(ongcRow.querySelector('img')).toHaveAttribute('src', '/brand/underlyings/ONGC.png');
  fireEvent.error(ongcRow.querySelector('img')!);
  expect(ongcRow.querySelector('img')).toBeNull();
  expect(ongcRow.querySelector('.mp-screen-mark')).toHaveTextContent('O');
});

it('shows reported market caps, keeps dashes for missing values and requests market-cap sorting', async () => {
  vi.stubGlobal('fetch', vi.fn(fetchPage));
  mount();
  const table = within(await screen.findByRole('region', { name: 'Stock comparison' }));
  expect(table.getByText('₹278.87B')).toHaveAttribute('title', '₹27,887.28 Cr · NSE close · 26 Nov 2026');
  expect(table.getByRole('button', { name: 'Preview ONGC on NSE' }).closest('tr')?.cells[4]).toHaveTextContent('—');
  fireEvent.click(table.getByRole('button', { name: 'Market cap' }));
  await waitFor(() => expect(screen.getByTestId('url')).toHaveTextContent('sort=CAP'));
});

it('restores a shared view, sorts the collapsed group, and persists filters', async () => {
  const fetcher = vi.fn(fetchPage);
  vi.stubGlobal('fetch', fetcher);
  const entry = '/stocks?universe=NIFTY500&scan=GAINERS&group=SECTOR&sort=PRICE&direction=ASC&sector=Energy&minPrice=100&q=ONGC';
  mount(entry);
  expect(screen.queryByRole('searchbox')).toBeNull();
  expect(screen.queryByRole('group', { name: 'Stock universe' })).toBeNull();
  expect(screen.getByRole('tab', { name: 'Indian Stocks' })).toHaveAttribute('aria-selected', 'true');
  expect(screen.getByRole('button', { name: 'Top Gainers' })).toHaveAttribute('aria-pressed', 'true');
  expect(screen.getByRole('button', { name: 'Remove Min price filter' })).toHaveTextContent('100');
  const table = within(await screen.findByRole('region', { name: 'Stock comparison' }));
  const request = fetcher.mock.calls.find(([path]) => path.includes('/screener?'))!;
  const query = new URL(request[0], 'http://localhost').searchParams;
  expect(query.get('universe')).toBe('ALL');
  expect(query.has('q')).toBe(false);
  expect(table.getByRole('columnheader', { name: 'LTP' })).toHaveAttribute('aria-sort', 'ascending');
  expect(table.getAllByRole('button', { name: /^Preview/ }).map((row) => row.getAttribute('aria-label'))).toEqual([
    'Preview ONGC on NSE', 'Preview RELIANCE on NSE',
  ]);
  const relianceRow = table.getByRole('button', { name: 'Preview RELIANCE on NSE' });
  const logo = await waitFor(() => {
    const image = relianceRow.querySelector('img');
    expect(image).toHaveAttribute('src', '/brand/underlyings/RELIANCE.svg');
    return image!;
  });
  fireEvent.load(logo);
  expect(logo.parentElement).toHaveClass('has-art');
  expect(table.getByRole('button', { name: 'Preview ONGC on NSE' }).querySelector('.mp-screen-mark')).toHaveTextContent('O');
  const group = table.getByRole('button', { name: 'Energy (2)' });
  fireEvent.click(group);
  expect(group).toHaveAttribute('aria-expanded', 'false');
  expect(table.queryByRole('button', { name: /Preview ONGC/ })).toBeNull();
  fireEvent.click(group);
  fireEvent.click(table.getByRole('button', { name: 'LTP' }));
  await waitFor(() => expect(screen.getByTestId('url')).toHaveTextContent('direction=DESC'));
  const results = within(await screen.findByRole('region', { name: 'Stock comparison' }));
  expect(results.getAllByRole('button', { name: /^Preview/ })[0]).toHaveAccessibleName('Preview RELIANCE on NSE');
  expect(screen.getByTestId('url')).toHaveTextContent('scan=GAINERS');
  fireEvent.click(screen.getByRole('button', { name: 'Filters (2)' }));
  const filters = within(screen.getByRole('form', { name: 'Stock filters' }));
  expect(filters.getByLabelText('Sector')).toHaveValue('Energy');
  expect(filters.getByLabelText('Market-cap bucket')).toBeDisabled();
  fireEvent.change(filters.getByRole('spinbutton', { name: 'Min volume' }), { target: { value: '5000' } });
  fireEvent.click(filters.getByRole('button', { name: 'Apply filters' }));
  expect(screen.getByTestId('url')).toHaveTextContent('minVolume=5000');
  fireEvent.click(screen.getByRole('button', { name: 'Clear all' }));
  expect(screen.getByTestId('url')).not.toHaveTextContent(/minVolume|sector=|minPrice/);
});

it('keeps selection by listing ID, renders missing data, and discards late chart responses', async () => {
  let completeReliance: (value: Response) => void = () => {};
  const pending = new Promise<Response>((resolve) => { completeReliance = resolve; });
  const fetcher = vi.fn(async (path: string) => {
    if (path.includes('/screener?')) return json(page(new URL(path, 'http://localhost').searchParams));
    if (path.endsWith('/nse-reliance/minute')) return pending;
    if (path.endsWith('/nse-ongc/minute')) return json(history('ongc', [295, 297]));
    return json([]);
  });
  vi.stubGlobal('fetch', fetcher);
  mount();
  const table = within(await screen.findByRole('region', { name: 'Stock comparison' }));
  expect(table.getAllByText('—').length).toBeGreaterThan(1);
  expect(table.getByText('+1.56%')).toBeVisible();
  const preview = within(screen.getByRole('complementary', { name: 'Stock preview' }));
  expect(preview.getByRole('link', { name: 'Open stock details' })).toHaveAttribute('href', '/stocks/nse-reliance');
  fireEvent.click(table.getByRole('button', { name: 'Preview ONGC on NSE' }));
  expect(fetcher.mock.calls.filter(([path]) => path.includes('/screener?'))).toHaveLength(1);
  expect(preview.getByRole('heading', { name: 'ONGC' })).toBeVisible();
  expect(preview.getByRole('link', { name: 'Open stock details' })).toHaveAttribute('href', '/stocks/nse-ongc');
  expect(await preview.findByRole('img', { name: 'ONGC 1D price chart' })).toBeVisible();
  await act(async () => completeReliance(json(history('reliance', [3000, 3050]))));
  expect(preview.queryByRole('img', { name: 'RELIANCE 1D price chart' })).toBeNull();
  fireEvent.click(table.getByRole('button', { name: 'LTP' }));
  expect(await screen.findByRole('button', { name: 'Preview ONGC on NSE' })).toHaveAttribute('aria-pressed', 'true');
  fireEvent.click(screen.getByRole('button', { name: 'Filters' }));
  fireEvent.change(screen.getByLabelText('Min price'), { target: { value: '1000' } });
  fireEvent.click(screen.getByRole('button', { name: 'Apply filters' }));
  expect(await preview.findByText('Select a stock to preview it.')).toBeVisible();
  expect(fetcher.mock.calls.filter(([path]) => path.includes('/screener?')).at(-1)?.[0]).toContain('selectedId=nse-ongc');
  expect(preview.queryByRole('link', { name: 'Open stock details' })).toBeNull();
});

it('keeps an off-page preview and ignores membership for a previous selection during refresh', async () => {
  let finish: (value: Response) => void = () => {};
  const pending = new Promise<Response>((resolve) => { finish = resolve; });
  const requests: URLSearchParams[] = [];
  vi.stubGlobal('fetch', vi.fn(async (path: string) => {
    if (!path.includes('/screener?')) return json([]);
    const params = new URL(path, 'http://localhost').searchParams;
    requests.push(params);
    const result = { ...page(params), total: 26 };
    if (requests.length === 1) return json({ ...result, rows: [reliance] });
    if (requests.length === 2) return json({ ...result, rows: [ongc], refreshing: true });
    return pending;
  }));
  mount();
  await screen.findByRole('heading', { name: 'RELIANCE' });
  expect(requests[0].has('selectedId')).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: 'Next page' }));
  const ongcRow = await screen.findByRole('button', { name: 'Preview ONGC on NSE' });
  expect(requests[1].get('selectedId')).toBe('nse-reliance');
  expect(screen.getByRole('heading', { name: 'RELIANCE' })).toBeVisible();
  await waitFor(() => expect(requests).toHaveLength(3), { timeout: 3000 });
  expect(requests[2].get('selectedId')).toBe('nse-reliance');
  fireEvent.click(ongcRow);
  await act(async () => finish(json({ ...page(requests[2]), rows: [ongc], total: 26, selectedMatches: false })));
  expect(screen.getByRole('heading', { name: 'ONGC' })).toBeVisible();
  expect(requests).toHaveLength(3);
});

it('retries a cold snapshot without showing empty results or disabling scans', async () => {
  let calls = 0;
  vi.stubGlobal('fetch', vi.fn(async (path: string) => {
    if (!path.includes('/screener?')) return json([]);
    const result = page(new URL(path, 'http://localhost').searchParams);
    if (++calls > 1) return json(result);
    return json({ ...result, rows: [], total: 0, refreshing: true, coverage: { universeSize: 0, sorts: [] } });
  }));
  await act(async () => { mount(); });
  expect(screen.getByText(/Loading stocks/)).toBeVisible();
  expect(screen.getByRole('button', { name: 'Top Gainers' })).toBeEnabled();
  expect(await screen.findByRole('heading', { name: 'RELIANCE' }, { timeout: 3000 })).toBeVisible();
  expect(calls).toBe(2);
});

it('opens a responsive preview drawer and restores focus on Escape', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  vi.stubGlobal('fetch', vi.fn(async (path: string) => json(path.includes('/screener?') ? page(new URL(path, 'http://localhost').searchParams) : [])));
  mount();
  const row = await screen.findByRole('button', { name: 'Preview ONGC on NSE' });
  act(() => row.focus());
  fireEvent.click(row);
  const drawer = screen.getByRole('dialog', { name: 'ONGC' });
  expect(within(drawer).getByRole('link', { name: 'Open stock details' })).toHaveAttribute('href', '/stocks/nse-ongc');
  fireEvent.keyDown(drawer, { key: 'Escape' });
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(row).toHaveFocus();
});

it('browses US quotes and returns to the previous Indian scan', async () => {
  const rows = [{ symbol: 'AAPL', name: 'Apple', price: 220, feed: 'iex', percent: 1.5 },
    { symbol: 'AMD', name: 'AMD', feed: 'iex' }];
  vi.stubGlobal('fetch', vi.fn(async (path: string) => json(path.includes('/explorer?')
    ? { total: 2, rows, exchanges: [] } : path.includes('/screener?') ? page(new URL(path, 'http://localhost').searchParams) : [])));
  mount('/stocks?scan=GAINERS');
  fireEvent.click(screen.getByRole('tab', { name: 'US Stocks' }));
  expect(screen.getByTestId('url')).toHaveTextContent('market=us');
  const table = within(await screen.findByRole('table', { name: 'US stocks' }));
  expect(table.getByRole('link', { name: /AAPL/ })).toHaveAttribute('href', '/stocks/us/aapl');
  expect(table.getByText('$220.00')).toBeVisible();
  expect(table.getAllByText('—').length).toBeGreaterThan(1);
  expect(table.queryByText('SPX')).toBeNull();
  fireEvent.click(table.getByRole('button', { name: 'Price (USD)' }));
  expect(await screen.findByRole('columnheader', { name: 'Price (USD)' })).toHaveAttribute('aria-sort', 'descending');
  fireEvent.keyDown(screen.getByRole('tab', { name: 'US Stocks' }), { key: 'ArrowLeft' });
  expect(screen.getByRole('button', { name: 'Top Gainers' })).toHaveAttribute('aria-pressed', 'true');
});

function history(instrumentId: string, prices: number[]) {
  return { instrumentId, interval: '1m', session, candles: prices.map((value, index) => ({
    start: Date.parse(session + 'T09:15:00+05:30') + index * 300_000,
    open: value, high: value, low: value, close: value, volume: 100, provisional: false, revision: 1,
  })) };
}
