import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { readStoredTheme } from '@/lib/applyTheme';
import { fallbackIndices } from './indexDataService';
import { MarketPulseHeader } from './MarketPulseHeader';
import { rankInstruments, type SearchInstrument } from './marketSearchData';

const ipoPath = '/api/v1/market/ipos/search';
const fundPath = '/api/v1/market/mutual-funds';
const ipo = { id: 'example-ipo', name: 'Example Industries', symbol: 'EXAMPLE' };
const bank = { id: 'nse-hdfcbank', quoteId: 'hdfcbank', symbol: 'HDFCBANK', name: 'HDFC Bank', exchange: 'NSE', status: 'SUPPORTED' };
const constituent = { ...bank, id: 'nse-isin-ine123456789', quoteId: 'isin-ine123456789', symbol: 'ROSTER', name: 'Other Roster Equity' };
const reply = (data: unknown) => new Response(JSON.stringify(data));

function Page() {
  const { pathname, search } = useLocation();
  return <main><button type="button">Page control</button><p>{pathname + search}</p></main>;
}

function open(loadIpo = async (query: string, _signal: AbortSignal) => reply(!query || query.startsWith('exa') ? [ipo] : [])) {
  const fetch = vi.fn(async (path: string, options: RequestInit) => {
    const { pathname, searchParams } = new URL(path, 'http://localhost');
    if (pathname === ipoPath) return loadIpo(searchParams.get('q') ?? '', options.signal as AbortSignal);
    if (pathname === fundPath) return reply({ items: searchParams.get('q') === 'inf789f01xa0'
      ? [{ schemeCode: 120716, name: 'UTI Nifty 50 Index Fund', fundHouse: 'UTI Mutual Fund', isin: 'INF789F01XA0' }] : [] });
    if (pathname.endsWith('/stocks/catalog')) return reply({ listings: [bank, constituent], partial: false });
    if (pathname.endsWith('/watchlist')) return reply({ enabled: true, rows: [{ group: 'us-stocks', id: 'aapl', label: 'AAPL',
      unit: 'USD', status: 'Latest', quote: { name: 'Apple', exchange: 'NASDAQ', value: 200, sessionChangePercent: 0 } }] });
    return reply({});
  });
  vi.stubGlobal('fetch', fetch);
  vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined);
  render(<MemoryRouter><MarketPulseHeader indices={{ catalog: fallbackIndices, loading: false, failed: false, retry: vi.fn() }} />
    <Page /></MemoryRouter>);
  return { fetch, input: screen.getByRole('combobox', { name: 'Global search' }) };
}

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it('shows the home link and global search without a profile icon', () => {
  const { input } = open();
  const header = screen.getByRole('banner', { name: 'Market Pulse' });
  expect(within(header).getByRole('link', { name: 'Market Pulse' })).toHaveAttribute('href', '/');
  expect(header).toContainElement(input);
  expect(header.querySelector('.mp-app-profile')).toBeNull();
});

it('switches the document theme and remembers both choices', () => {
  const root = document.documentElement;
  open();
  const toggle = screen.getByRole('switch', { name: 'Theme: dark', checked: true });
  expect(screen.getByRole('banner')).toContainElement(toggle);
  expect(readStoredTheme('dark')).toBe('dark');
  try {
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    expect(root.dataset.theme).toBe('light');
    expect(root.style.colorScheme).toBe('light');
    expect(readStoredTheme('dark')).toBe('light');

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    expect(root.dataset.theme).toBe('dark');
    expect(root.style.colorScheme).toBe('dark');
    expect(readStoredTheme('light')).toBe('dark');
  } finally {
    localStorage.removeItem('preferredTheme');
    delete root.dataset.theme;
    root.style.colorScheme = '';
  }
});

it('refreshes Indian listings in a long-running tab and retains them on a failed refresh', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  const { input, fetch } = open();
  fireEvent.click(input);
  fireEvent.click(screen.getByRole('tab', { name: 'Stocks' }));
  expect(await screen.findByRole('option', { name: /HDFC Bank/ })).toBeVisible();
  fetch.mockResolvedValueOnce(reply({ listings: [{ ...constituent, name: 'New Listing' }], partial: false }));
  await act(async () => { await vi.advanceTimersByTimeAsync(3_600_000); });
  expect(screen.getByRole('option', { name: /New Listing/ })).toBeVisible();
  fetch.mockRejectedValueOnce(new Error('Offline'));
  await act(async () => { await vi.advanceTimersByTimeAsync(3_600_000); });
  expect(screen.getByRole('option', { name: /New Listing/ })).toBeVisible();
});

it('opens from Ctrl+K, displays suggestions and restores focus on Escape or outside dismissal', async () => {
  const { input } = open();
  const control = screen.getByRole('button', { name: 'Page control' });
  control.focus();
  fireEvent.keyDown(control, { key: 'k', ctrlKey: true });
  expect(input).toHaveFocus();
  expect(input).toHaveAttribute('placeholder', 'Search stocks, indices, mutual funds, and IPOs');
  expect(screen.getByRole('tab', { name: 'All', selected: true })).toBeVisible();
  expect(await screen.findByRole('option', { name: /Example Industries/ })).toBeVisible();
  expect(screen.getByRole('option', { name: /HDFC Bank/ })).toBeVisible();
  fireEvent.keyDown(input, { key: 'Escape' });
  expect(control).toHaveFocus();
  expect(input).toHaveAttribute('aria-expanded', 'false');

  fireEvent.keyDown(control, { key: 'k', ctrlKey: true });
  fireEvent.pointerDown(control);
  expect(screen.queryByRole('listbox')).toBeNull();
});

it('shows and honors Cmd+K on macOS', async () => {
  vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel');
  const { input } = open();
  expect(input).toHaveAttribute('aria-keyshortcuts', 'Meta+K');
  expect(screen.getByText('⌘ K')).toBeVisible();
  fireEvent.keyDown(document, { key: 'k', metaKey: true });
  expect(input).toHaveFocus();
  expect(await screen.findByRole('option', { name: /Example Industries/ })).toBeVisible();
});

it('shows the catalog ISIN logo in stock results and falls back to the symbol initial on error', async () => {
  const { input } = open();
  fireEvent.click(input);
  fireEvent.change(input, { target: { value: 'rost' } });
  const option = await screen.findByRole('option', { name: /Other Roster Equity/ });
  await waitFor(() => expect(option.querySelector('img')).toHaveAttribute('src', '/stock-logos/INE123456789.svg'));
  fireEvent.error(option.querySelector('img')!);
  expect(option.querySelector('img')).toBeNull();
  expect(within(option).getByText('R')).toBeVisible();
});

it('filters the complete stock catalog and opens canonical stock, index and issuer destinations', async () => {
  const { input } = open();
  fireEvent.click(input);
  fireEvent.change(input, { target: { value: 'hdfcbank' } });
  fireEvent.click(screen.getByRole('tab', { name: 'Stocks' }));
  expect(input).toHaveValue('hdfcbank');
  expect(await screen.findByRole('option', { name: /HDFC Bank.*HDFCBANK.*NSE/ })).toBeVisible();
  fireEvent.change(input, { target: { value: 'other roster' } });
  expect(screen.getByRole('option', { name: /Other Roster Equity/ })).toBeVisible();
  fireEvent.change(input, { target: { value: 'apple' } });
  expect(await screen.findByRole('option', { name: /Apple.*AAPL.*NASDAQ/ })).toBeVisible();
  fireEvent.change(input, { target: { value: 'HDFCBANK' } });
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(screen.getByText('/stocks/nse-hdfcbank')).toBeVisible();
  expect(input).toHaveAttribute('aria-expanded', 'false');
  expect(screen.getByRole('main')).toHaveFocus();

  fireEvent.click(input);
  const all = screen.getByRole('tab', { name: 'All' });
  fireEvent.keyDown(all, { key: 'ArrowRight' });
  fireEvent.keyDown(screen.getByRole('tab', { name: 'Stocks', selected: true }), { key: 'ArrowRight' });
  expect(screen.getByRole('tab', { name: 'Indices', selected: true })).toHaveFocus();
  fireEvent.change(input, { target: { value: 'Nifty 50' } });
  expect(screen.getByRole('option', { name: /^Nifty 50\s*NSE/ })).toBeVisible();
  fireEvent.change(input, { target: { value: 'SGX Nifty' } });
  expect(screen.getByRole('option', { name: /GIFT Nifty/ })).toBeVisible();
  fireEvent.change(input, { target: { value: 'Nift' } });
  fireEvent.keyDown(input, { key: 'ArrowDown' });
  expect(screen.getByRole('option', { name: /Bank Nifty/, selected: true })).toBeVisible();
  fireEvent.keyDown(input, { key: 'ArrowUp' });
  expect(screen.getByRole('option', { name: /^Nifty 50\s*NSE/, selected: true }).id).toBe(input.getAttribute('aria-activedescendant'));
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(screen.getByText('/indices/nifty-50')).toBeVisible();

  fireEvent.click(input);
  fireEvent.click(screen.getByRole('tab', { name: 'IPOs' }));
  fireEvent.change(input, { target: { value: 'Example' } });
  fireEvent.click(await screen.findByRole('option', { name: /Example Industries/ }));
  expect(screen.getByText('/ipos?ipo=example-ipo')).toBeVisible();
});

it('opens a mutual fund directly from an ISIN result in global search', async () => {
  const { input } = open();
  fireEvent.click(input);
  fireEvent.click(screen.getByRole('tab', { name: 'Mutual Funds' }));
  fireEvent.change(input, { target: { value: 'INF789F01XA0' } });
  fireEvent.click(await screen.findByRole('option', { name: /UTI Nifty 50 Index Fund.*120716/ }));
  expect(screen.getByText('/mutual-funds/120716')).toBeVisible();
});

it('announces loading, failure and empty results and retries the current request', async () => {
  let failed = true;
  const { input, fetch } = open(async () => failed ? new Response(null, { status: 502 }) : reply([]));
  fireEvent.click(input);
  fireEvent.click(screen.getByRole('tab', { name: 'IPOs' }));
  fireEvent.change(input, { target: { value: 'missing' } });
  expect(screen.getByRole('status')).toHaveTextContent('Loading search results');
  expect(await screen.findByRole('alert')).toHaveTextContent('Could not load IPOs.');
  failed = false;
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  expect(await screen.findByText('No matching instruments.')).toBeVisible();
  expect(fetch.mock.calls.filter(([path]) => path === `${ipoPath}?q=missing`)).toHaveLength(2);
  expect(input).toHaveFocus();
});

it('debounces edits and ignores a response after the query or category has changed', async () => {
  const pending = new Map<string, { signal: AbortSignal; resolve: (value: Response) => void }>();
  const { input, fetch } = open((query, signal) => query ? new Promise<Response>((resolve) => {
    pending.set(query, { signal, resolve });
  }) : Promise.resolve(reply([])));
  fireEvent.click(input);
  fireEvent.change(input, { target: { value: 'x' } });
  fireEvent.change(input, { target: { value: 'old' } });
  expect(pending.has('old')).toBe(false);
  await waitFor(() => expect(pending.has('old')).toBe(true));
  fireEvent.change(input, { target: { value: 'new' } });
  expect(pending.get('old')?.signal.aborted).toBe(true);
  await waitFor(() => expect(pending.has('new')).toBe(true));
  await act(async () => pending.get('new')?.resolve(reply([{ ...ipo, id: 'new-issuer', name: 'New Issuer' }])));
  expect(within(screen.getByRole('listbox')).getByRole('option', { name: /New Issuer/ })).toBeVisible();
  await act(async () => pending.get('old')?.resolve(reply([{ ...ipo, id: 'old-issuer', name: 'Old Issuer' }])));
  expect(screen.queryByRole('option', { name: /Old Issuer/ })).toBeNull();

  fireEvent.click(screen.getByRole('tab', { name: 'IPOs' }));
  await waitFor(() => expect(fetch.mock.calls.filter(([path]) => path === `${ipoPath}?q=new`)).toHaveLength(2));
  fireEvent.click(screen.getByRole('tab', { name: 'Indices' }));
  expect(pending.get('new')?.signal.aborted).toBe(true);
  await act(async () => pending.get('new')?.resolve(reply([{ ...ipo, id: 'new-issuer', name: 'New Issuer' }])));
  expect(screen.queryByRole('option', { name: /New Issuer/ })).toBeNull();
  expect(fetch.mock.calls.some(([path]) => path === `${ipoPath}?q=x`)).toBe(false);
});

it('ranks exact symbols before prefixes and substrings and caps stable results', () => {
  const row = (href: string, name: string, symbol?: string): SearchInstrument => ({ type: 'stock', name, symbol, href });
  const entries = [row('/substring', 'A Common Term'), row('/prefix', 'Term Finance'), row('/exact', 'Different', 'TERM'),
    ...Array.from({ length: 10 }, (_, index) => row(`/${index}`, 'Term Company'))];
  expect(rankInstruments(entries, ' TeRm ', 'all').map(({ href }) => href))
    .toEqual(['/exact', '/prefix', '/0', '/1', '/2', '/3', '/4', '/5']);
  expect(rankInstruments(entries, 'term', 'ipo')).toEqual([]);
});
