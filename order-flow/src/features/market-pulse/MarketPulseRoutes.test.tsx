import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MarketPulseRoutes } from './MarketPulseRoutes';
import { fallbackIndices } from './indexDataService';
import { greekTableMinWidth } from './OptionChainGreeks';

vi.mock('@/components/market-pulse/NiftyCandlestickChart', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/components/market-pulse/NiftyCandlestickChart')>(),
  NiftyCandlestickChart: () => null,
}));

const api = '/api/v1/market/upstox';
const indices = api + '/indices';
const session = '2026-11-25';
const timestamp = Date.parse(`${session}T15:30:00+05:30`);
const firstExpiry = '2026-12-01';
const secondExpiry = '2026-12-08';
const futureKey = 'NSE_FO|100';
const secondKey = 'NSE_FO|200';
const quotes = ['nifty-50', 'spx'].map((id) => ({
  id, provider: 'Upstox', unit: 'points', value: 25_819.25, sessionChange: 469.6, sessionChangePercent: 1.85,
  previousClose: 25_349.65, timestamp, session, marketState: 'CLOSED', delivery: 'SNAPSHOT',
}));
const expiryChain = (expiry: string, offset = 0) => ({
  expiry, spot: 25_800, fetchedAt: Date.now(), asOf: null, stale: false,
  coverage: { expectedCalls: 23, expectedPuts: 23, quotedCalls: 23, quotedPuts: 23, callsWithOi: 23, putsWithOi: 23 },
  pcr: { ratio: 0.75, status: 'COMPLETE', callTotal: 2_300, putTotal: 1_725 },
  strikes: Array.from({ length: 23 }, (_, index) => ({
    strike: 25_250 + index * 50,
    call: { key: `NSE_FO|${300 + index}`, label: 'Call', oi: 100, prevOi: index === 11 ? 50 : null, ltp: 25 + offset },
    put: { key: `NSE_FO|${400 + index}`, label: 'Put', oi: 75, ltp: 20 },
  })),
});
const fixtures: Record<string, unknown> = {
  [api]: { connection: 'CONNECTED', revision: 1, freshnessMs: 90_000, quotes },
  [indices]: fallbackIndices,
  [api + '/nifty-50/candles']: {
    instrumentId: 'nifty-50', interval: '1m', session: '2026-11-24',
    candles: [{ start: Date.parse('2026-11-24T09:15:00+05:30'), open: 25200, high: 25350,
      low: 25100, close: 25300, revision: 1, provisional: false }],
  },
  [indices + '/nifty-50/expiries']: [firstExpiry, secondExpiry],
  [indices + '/nifty-50/chain?expiry=' + firstExpiry]: expiryChain(firstExpiry),
  [indices + '/nifty-50/chain?expiry=' + secondExpiry]: expiryChain(secondExpiry, 10),
  [indices + '/nifty-50/futures']: [futureKey, secondKey].map((key, i) => ({
    key, label: i ? 'NIFTY JAN FUT' : 'NIFTY DEC FUT', expiry: i ? '2027-01-26' : '2026-12-29',
    ltp: 25937 + i * 150, oi: 1000, change: 432, changePercent: 1.7, timestamp, session,
  })),
  [indices + '/nifty-50/depth?contract=NSE_FO%7C100']: {
    key: futureKey, label: 'NIFTY DEC FUT', expiry: '2026-12-29', timestamp, bids: [{ price: 25936, quantity: 200 }], asks: [],
  },
  [indices + '/nifty-50/depth?contract=NSE_FO%7C200']: {
    key: secondKey, label: 'NIFTY JAN FUT', expiry: '2027-01-26', timestamp, bids: [], asks: [{ price: 26087, quantity: 1250 }],
  },
};
const reply = (value: unknown) => new Response(JSON.stringify(value ?? []), { headers: { 'Content-Type': 'application/json' } });

function NavigationHistory() {
  const go = useNavigate();
  return <><button type="button" onClick={() => go(-1)}>Go back</button>
    <button type="button" onClick={() => go(1)}>Go forward</button></>;
}

function open(path: string, fetch = vi.fn(async (url: string) => reply(fixtures[url]))) {
  vi.stubGlobal('fetch', fetch);
  render(<MemoryRouter initialEntries={[path]}><NavigationHistory /><MarketPulseRoutes /></MemoryRouter>);
  return fetch;
}

afterEach(() => { vi.unstubAllGlobals(); });

it('keeps the selected trade when opening an old journal bookmark', async () => {
  const selection = '/trades?account=Manual&date=2026-11-25&tradeId=123#details';
  function CurrentUrl() {
    const { pathname, search, hash } = useLocation();
    return <output>{pathname}{search}{hash}</output>;
  }
  vi.stubGlobal('fetch', vi.fn(async (url: string) => reply(fixtures[url])));
  render(<MemoryRouter initialEntries={['/trading-journal' + selection]}>
    <CurrentUrl /><MarketPulseRoutes />
  </MemoryRouter>);
  expect(await screen.findByText('/trade-journal' + selection)).toBeInTheDocument();
  expect(screen.getByRole('heading', { name: 'Unlock journal' })).toBeVisible();
  expect(screen.getByRole('link', { name: 'Trade Journal', current: 'page' })).toHaveAttribute('href', '/trade-journal');
});

it('switches the Overview chart and chain in place and retains a valid expiry', async () => {
  const bank = { ...quotes[0], id: 'bank-nifty', value: 52_100, sessionChange: 100 };
  const bankPath = indices + '/bank-nifty';
  const bankChain = { ...expiryChain(secondExpiry), spot: bank.value,
    strikes: expiryChain(secondExpiry).strikes.map((strike) => ({ ...strike, strike: strike.strike + 26_300 })) };
  const fetch = open('/', vi.fn(async (url: string) => reply({
    ...fixtures,
    [api]: { ...fixtures[api] as object, quotes: [...quotes, bank] },
    [bankPath + '/minute']: [{ start: timestamp - 60_000, open: 52_000, high: 52_110, low: 51_990, close: 52_100 }],
    [bankPath + '/expiries']: ['2027-01-05', secondExpiry],
    [bankPath + '/chain?expiry=' + secondExpiry]: bankChain,
  }[url])));
  const nifty = screen.getByRole('button', { name: 'Nifty 50', pressed: true });
  const bankRow = screen.getByRole('button', { name: 'Bank Nifty', pressed: false });
  fireEvent.change(await screen.findByRole('combobox', { name: 'Expiry' }), { target: { value: secondExpiry } });
  const dropdown = screen.getByRole('button', { name: 'Chart instrument' });
  fireEvent.change(screen.getByRole('combobox', { name: 'Chart timeframe' }), { target: { value: '15m' } });
  fireEvent.click(bankRow);
  expect(bankRow).toHaveAttribute('aria-pressed', 'true');
  expect(dropdown).toHaveValue('bank-nifty');
  expect(screen.getByRole('combobox', { name: 'Chart timeframe' })).toHaveValue('15m');
  const bankChart = within(screen.getByRole('region', { name: 'Bank Nifty Intraday' }));
  const chain = within(screen.getByRole('region', { name: 'Bank Nifty options chain' }));
  expect(chain.queryByRole('rowheader', { name: '25,800 ATM' })).toBeNull();
  expect(await chain.findByRole('rowheader', { name: '52,100 ATM' })).toBeVisible();
  expect(bankChart.getByText('52,100.00')).toBeVisible();
  expect(chain.getByRole('combobox', { name: 'Expiry' })).toHaveValue(secondExpiry);
  expect(chain.queryByRole('link', { name: 'Full chain' })).toBeNull();
  expect(screen.getByRole('link', { name: 'Overview', current: 'page' })).toBeVisible();
  const expiryCalls = () => fetch.mock.calls.filter(([url]) => url === bankPath + '/expiries').length;
  fireEvent.click(bankRow);
  expect(expiryCalls()).toBe(1);
  fireEvent.click(dropdown);
  fireEvent.click(screen.getByRole('option', { name: /^Nifty 50 Index/ }));
  expect(nifty).toHaveAttribute('aria-pressed', 'true');
  expect(await screen.findByRole('rowheader', { name: '25,800 ATM' })).toBeVisible();
});

it('searches the stock catalog by name and switches the active chart and options together', async () => {
  const listings = [
    { id: 'nse-isin-ine001a01011', quoteId: 'isin-ine001a01011', symbol: 'NEW', name: 'New Company',
      exchange: 'NSE', derivatives: true, options: true, status: 'SUPPORTED' },
    { id: 'bse-cash', quoteId: 'cash', symbol: 'CASH', name: 'Cash Industries',
      exchange: 'BSE', derivatives: true, options: false, status: 'SUPPORTED' },
  ];
  const base = api + '/stocks/';
  const calls = open('/', vi.fn(async (url: string) => reply({
    ...fixtures,
    [base + 'catalog']: { listings, partial: false },
    [base + listings[0].id + '/expiries']: [firstExpiry],
    [base + listings[0].id + '/chain?expiry=' + firstExpiry]: expiryChain(firstExpiry),
  }[url])));
  const start = () => {
    fireEvent.click(screen.getByRole('button', { name: 'Chart instrument' }));
    return screen.getByRole('combobox', { name: 'Search instruments' });
  };
  const input = start();
  expect(input).toHaveFocus();
  fireEvent.change(input, { target: { value: 'new company' } });
  fireEvent.click(await screen.findByRole('option', { name: /NEW Stock .* NSE/ }));
  expect(screen.getByRole('region', { name: 'NEW Intraday' })).toBeVisible();
  const chain = within(screen.getByRole('region', { name: 'NEW options chain' }));
  expect(await chain.findByRole('rowheader', { name: '25,800 ATM' })).toBeVisible();
  expect(calls.mock.calls.some(([url]) => url === base + listings[0].id + '/minute')).toBe(true);
  const next = start();
  fireEvent.change(next, { target: { value: 'cash bse' } });
  fireEvent.keyDown(next, { key: 'Enter' });
  expect(screen.getByRole('region', { name: 'CASH Intraday' })).toBeVisible();
  expect(screen.queryByRole('region', { name: /options chain/i })).toBeNull();
  expect(calls.mock.calls.some(([url]) => url === base + 'bse-cash/minute')).toBe(true);
  expect(calls.mock.calls.some(([url]) => url === base + 'bse-cash/expiries')).toBe(false);
  const index = start();
  fireEvent.change(index, { target: { value: 'banknifty' } });
  fireEvent.keyDown(index, { key: 'Enter' });
  expect(screen.getByRole('region', { name: 'Bank Nifty options chain' })).toBeVisible();
});

it('loads US ETFs beyond the watchlist and live FX pairs, and dismisses search without changing the chart', async () => {
  const fetcher = open('/', vi.fn(async (url: string) => {
    if (url.endsWith('/stocks/catalog')) return reply({ listings: [], partial: false });
    if (url.includes('/us/instruments/search?q=spy')) return reply([
      { symbol: 'SPY', name: 'S&P 500 Trust', exchange: 'ARCA', instrumentType: 'ETF' },
    ]);
    if (url.endsWith('/forex')) return reply([
      { id: 'aud-jpy', base: 'AUD', currency: 'JPY', precision: 3, instrumentId: 'AUD/JPY' },
    ]);
    return reply(fixtures[url]);
  }));
  const button = screen.getByRole('button', { name: 'Chart instrument' });
  const search = (value: string) => {
    fireEvent.click(button);
    const input = screen.getByRole('combobox', { name: 'Search instruments' });
    fireEvent.change(input, { target: { value } });
    return input;
  };
  const absent = search('zzzzzzzzzz');
  expect(await screen.findByText('No matching instruments.')).toBeVisible();
  fireEvent.keyDown(absent, { key: 'Escape' });
  expect(button).toHaveFocus();
  expect(button).toHaveValue('nifty-50');
  search('spy');
  fireEvent.click(await screen.findByRole('option', { name: /SPY ETF .* ARCA/ }));
  expect(button).toHaveValue('us-spy');
  expect(screen.queryByRole('region', { name: /options chain/i })).toBeNull();
  expect(fetcher.mock.calls.some(([url]) => url.includes('/us/stocks/SPY/history?'))).toBe(true);
  const pair = search('audjpy');
  fireEvent.keyDown(pair, { key: 'Enter' });
  expect(button).toHaveValue('aud-jpy');
  expect(fetcher.mock.calls.some(([url]) => url.includes('/forex/aud-jpy/candles?'))).toBe(true);
});

it('opens the Nifty IT chart from the Indian Indices card', async () => {
  const index = { ...quotes[0], id: 'nifty-it', instrumentKey: 'NSE_INDEX|Nifty IT', value: 32_100 };
  const historyPath = indices + '/nifty-it/minute';
  const fetch = open('/', vi.fn(async (url: string) => reply({
    ...fixtures,
    [api]: { ...fixtures[api] as object, quotes: [...quotes, index] },
    [historyPath]: [{ start: timestamp - 60_000, open: 32_000, high: 32_150, low: 31_990, close: 32_100 }],
  }[url])));
  const indian = within(screen.getByRole('region', { name: 'Indian Indices' }));
  const row = indian.getByRole('button', { name: 'Nifty IT' });
  fireEvent.click(row);
  expect(row).toHaveAttribute('aria-pressed', 'true');
  const chart = within(await screen.findByRole('region', { name: 'Nifty IT Intraday' }));
  expect(await chart.findByText('32,100.00')).toBeVisible();
  expect(fetch.mock.calls.some(([url]) => url === historyPath)).toBe(true);
});

it('ignores obsolete candle and option responses during rapid switching', async () => {
  const bankPath = indices + '/bank-nifty';
  const niftyPath = api + '/nifty-50/candles';
  const niftyChain = indices + '/nifty-50/chain?expiry=' + firstExpiry;
  const bankChain = bankPath + '/chain?expiry=' + secondExpiry;
  const cryptoPath = 'https://api.coingecko.com/api/v3/coins/bitcoin/market_chart?vs_currency=usd&days=1';
  const deltaPath = '/api/v1/market/delta/BTC/catalog';
  const pending = new Map<string, { signal?: AbortSignal; resolve: (response: Response) => void }>();
  const delayed = new Set([niftyPath, niftyChain, bankPath + '/minute', bankChain, cryptoPath]);
  open('/', vi.fn(async (url: string, init?: RequestInit) => delayed.has(url)
    ? new Promise<Response>((resolve) => { pending.set(url, { resolve, signal: init?.signal ?? undefined }); })
    : reply(url === bankPath + '/expiries' ? [secondExpiry] : url === deltaPath ? {
      venue: 'delta-india', underlying: 'BTC', expiries: [], futures: false, stale: false, updatedAt: new Date(timestamp).toISOString(),
    } : fixtures[url])));
  await waitFor(() => expect(pending.has(niftyChain)).toBe(true));
  fireEvent.click(screen.getByRole('button', { name: 'Bank Nifty' }));
  await waitFor(() => expect(pending.has(bankChain)).toBe(true));
  fireEvent.click(screen.getByRole('button', { name: 'BTC/USD' }));
  await waitFor(() => expect(screen.queryByRole('region', { name: /BTC Derivatives/ })).toBeNull());
  expect(screen.getByRole('button', { name: 'Chart instrument' })).toHaveValue('btc-usd');
  expect(screen.getByRole('combobox', { name: 'Chart timeframe' })).toHaveValue('5m');
  for (const path of [niftyPath, niftyChain, bankPath + '/minute', bankChain]) expect(pending.get(path)?.signal?.aborted).toBe(true);
  await act(async () => {
    pending.get(cryptoPath)?.resolve(reply({ prices: [[timestamp, 87_000], [timestamp + 300_000, 87_050]] }));
    pending.get(niftyPath)?.resolve(reply(fixtures[niftyPath]));
    pending.get(niftyChain)?.resolve(reply(fixtures[niftyChain]));
    pending.get(bankPath + '/minute')?.resolve(reply([{ start: timestamp, open: 52_100, high: 52_100, low: 52_100, close: 52_100 }]));
    pending.get(bankChain)?.resolve(reply(expiryChain(secondExpiry)));
  });
  expect(within(screen.getByRole('region', { name: 'BTC/USD Intraday' })).getByText('$87,050.00')).toBeVisible();
  expect(screen.queryByRole('region', { name: /options chain/i })).toBeNull();
  expect(screen.getByRole('link', { name: 'Overview', current: 'page' })).toBeVisible();
});

it('falls back to daily history and distinguishes missing chain coverage from a failed request', async () => {
  const bankPath = indices + '/bank-nifty';
  let attempts = 0;
  const fetcher = open('/', vi.fn(async (url: string) => {
    if (url === bankPath + '/expiries') return ++attempts === 1 ? new Response(null, { status: 503 }) : reply([]);
    return reply(url === bankPath + '/daily' ? [{ start: timestamp, open: 52_000, high: 52_110, low: 51_990, close: 52_100 }]
      : fixtures[url]);
  }));
  fireEvent.click(screen.getByRole('button', { name: 'Bank Nifty' }));
  const chain = within(screen.getByRole('region', { name: 'Bank Nifty options chain' }));
  fireEvent.click(await chain.findByRole('button', { name: 'Retry' }));
  await waitFor(() => expect(screen.queryByRole('region', { name: 'Bank Nifty options chain' })).toBeNull());
  const chart = within(await screen.findByRole('region', { name: 'Bank Nifty Daily' }));
  expect(screen.getByRole('combobox', { name: 'Chart timeframe' })).toHaveValue('1D');
  expect(chart.getByText('52,100.00 pts')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'GIFT Nifty' }));
  expect(screen.queryByRole('region', { name: /options chain/i })).toBeNull();
  expect(await screen.findByText('Chart history unavailable for GIFT Nifty.')).toBeVisible();
  expect(fetcher.mock.calls.some(([url]) => url === indices + '/gift-nifty/minute')).toBe(true);
  expect(fetcher.mock.calls.some(([url]) => url === indices + '/gift-nifty/expiries')).toBe(false);
  const message = screen.getByText('Chart history unavailable for GIFT Nifty.');
  const toggle = screen.getByRole('button', { name: 'Minimize chart and options chain' });
  fireEvent.click(toggle);
  expect(message).not.toBeVisible();
  expect(toggle).toHaveAccessibleName('Restore chart and options chain');
  fireEvent.click(toggle);
  expect(await screen.findByText('Chart history unavailable for GIFT Nifty.')).toBeVisible();
});

it.each(['/', '/indices/nifty-50?tab=options'])('marks daily pivot strikes on the Nifty option chain at %s', async (route) => {
  const source = `${api}/pivot-history?instrument=nifty-50&interval=daily&session=${session}`;
  const nextExpiryPath = `${indices}/nifty-50/chain?expiry=${secondExpiry}`;
  const nextChain = expiryChain(secondExpiry);
  const fetch = open(route, vi.fn(async (url: string) => reply(url === source ? {
    periods: [
      { date: '2026-11-24', next: session, completed: { high: 25_920, low: 25_680, close: 25_800 } },
      { date: session, next: '2026-11-26', completed: null },
    ],
    sessions: [],
  } : url === nextExpiryPath ? { ...nextChain, strikes: nextChain.strikes.filter(({ strike }) => strike !== 25_900) } : fixtures[url])));
  const table = within(await screen.findByRole('region', { name: 'Option strikes' }));
  const resistance = await table.findByTitle('Daily resistance R1: 25,920.00');
  const support = await table.findByTitle('Daily support S1: 25,680.00');
  expect(resistance.parentElement).toHaveClass('mp-option-strike-badges');
  expect(resistance.parentElement?.previousElementSibling).toHaveTextContent('25,900');
  expect(resistance.closest('th')).toHaveAttribute('data-pivot-side', 'resistance');
  expect(support.parentElement).toHaveClass('mp-option-strike-badges');
  expect(support.parentElement?.previousElementSibling).toHaveTextContent('25,700');
  expect(support.closest('th')).toHaveAttribute('data-pivot-side', 'support');
  expect(table.getByRole('rowheader', { name: '25,800 ATM' })).toBeVisible();
  fireEvent.change(screen.getByRole('combobox', { name: 'Expiry' }), { target: { value: secondExpiry } });
  await waitFor(() => expect(screen.getByTitle('Daily resistance R1: 25,920.00').closest('th')).toHaveTextContent('25,950'));
  expect(fetch.mock.calls.filter(([url]) => url === source)).toHaveLength(1);
});

it('minimizes the chart and chain to bring the movement chart forward and restores both', () => {
  open('/');
  const cards = within(screen.getByRole('main'));
  const chart = cards.getByRole('region', { name: 'Nifty 50 Intraday' });
  const options = cards.getByRole('region', { name: 'NIFTY 50 options chain' });
  const movement = cards.getByRole('region', { name: 'NIFTY 50 Movement' });
  const india = cards.getByRole('region', { name: 'Indian Stock Heatmap' });
  const toggle = cards.getByRole('button', { name: 'Minimize chart and options chain' });
  expect(options).not.toContainElement(toggle);
  fireEvent.click(toggle);
  expect(toggle).toHaveAttribute('aria-expanded', 'false');
  expect(chart).not.toBeVisible();
  expect(options).not.toBeVisible();
  expect(india).toBeVisible();
  expect(movement).toBeVisible();
  expect(movement.compareDocumentPosition(india) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  fireEvent.click(cards.getByRole('button', { name: 'Restore chart and options chain' }));
  expect(chart).toBeVisible();
  expect(options).toBeVisible();
});

it('renders all dashboard shells before market data and resolves delayed panels independently', async () => {
  const newsPath = '/api/market-news/latest?size=5';
  const candlePath = api + '/nifty-50/candles';
  const chainPath = indices + '/nifty-50/chain?expiry=' + firstExpiry;
  const rosterPath = indices + '/nifty-50/constituents';
  const watchlistPath = '/api/v1/market/watchlist';
  const pending = new Map<string, (response: Response) => void>();
  const delayed = new Set([api, candlePath, chainPath, rosterPath, newsPath, watchlistPath]);
  open('/', vi.fn(async (url: string) => delayed.has(url)
    ? new Promise<Response>((resolve) => { pending.set(url, resolve); }) : reply(fixtures[url])));
  const cards = within(screen.getByRole('main'));
  expect(screen.getAllByRole('banner', { name: 'Market Pulse' })).toHaveLength(1);
  expect(cards.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent)).toEqual([
    'Global Indices', 'Indian Indices', 'Commodities', 'Crypto', 'Forex', 'U.S. Treasury Yields',
    'Nifty 50 Intraday', 'NIFTY 50 options chain', 'NIFTY 50 Movement', 'Market Breadth', 'Futures Market Depth',
    'Indian Stock Heatmap', 'US Stock Heatmap', 'Top News', 'Upcoming Events', 'Market TV',
  ]);
  const chart = cards.getByRole('region', { name: 'Nifty 50 Intraday' });
  const options = cards.getByRole('region', { name: 'NIFTY 50 options chain' });
  const movement = cards.getByRole('region', { name: 'NIFTY 50 Movement' });
  const india = cards.getByRole('region', { name: 'Indian Stock Heatmap' });
  const us = cards.getByRole('region', { name: 'US Stock Heatmap' });
  const news = cards.getByRole('region', { name: 'Top News' });
  for (const card of [chart, options, movement, india, us, news]) expect(card).toHaveAttribute('aria-busy', 'true');
  expect(within(options).queryByRole('link', { name: 'Full chain' })).toBeNull();
  expect(within(options).getAllByRole('columnheader').map((header) => header.getAttribute('scope')))
    .toEqual(['colgroup', 'colgroup', 'col', 'col', 'col', 'col', 'col']);
  const optionScroller = within(options).getByRole('region', { name: 'Option strikes' });
  expect(chart.querySelector('.mp-nifty-grid')).toHaveAttribute('aria-hidden', 'true');

  const resolve = async (path: string, response: Response) => {
    await waitFor(() => expect(pending.has(path)).toBe(true));
    const complete = pending.get(path)!;
    pending.delete(path);
    await act(async () => complete(response));
  };
  await resolve(rosterPath, reply([{ symbol: 'ITC', name: 'ITC', sector: 'FMCG', quote: null }]));
  expect(within(movement).getByRole('button', { name: 'ITC, 1D change unavailable' })).toBeVisible();
  expect(movement).not.toHaveAttribute('aria-busy');
  expect(chart).toHaveAttribute('aria-busy', 'true');
  await resolve(watchlistPath, reply({ enabled: true, rows: [{
    id: 'aapl', label: 'AAPL', group: 'us-stocks', unit: 'USD', status: 'Latest',
    quote: { value: 200, sessionChangePercent: 1.25 },
  }] }));
  expect(within(us).getByRole('link', { name: /AAPL/ })).toBeVisible();
  expect(india).toHaveAttribute('aria-busy', 'true');

  await resolve(newsPath, new Response(null, { status: 503 }));
  expect(within(news).getByText('Market news is temporarily unavailable.')).toBeVisible();
  expect(chart).toHaveAttribute('aria-busy', 'true');
  expect(us).not.toHaveAttribute('aria-busy');
  fireEvent.click(within(news).getByRole('button', { name: 'Retry' }));
  expect(news).toHaveAttribute('aria-busy', 'true');
  await resolve(newsPath, reply([{ id: 'recap', title: 'Market recap', publishedAt: new Date(timestamp).toISOString() }]));
  expect(within(news).getByText('Market recap')).toBeVisible();

  await resolve(api, reply({ ...fixtures[api] as object, quotes: [...quotes, { ...quotes[0], id: 'reliance' }] }));
  expect(within(india).getByRole('link', { name: /RELIANCE/ })).toBeVisible();
  await resolve(chainPath, reply(fixtures[chainPath]));
  expect(within(options).getByRole('rowheader', { name: /ATM/ })).toBeVisible();
  expect(within(options).getByRole('region', { name: 'Option strikes' })).toBe(optionScroller);
  expect(chart).toHaveAttribute('aria-busy', 'true');
  await resolve(candlePath, reply(fixtures[candlePath]));
  expect(chart).not.toHaveAttribute('aria-busy');
  expect(chart.querySelector('.mp-nifty-grid')).toBeNull();
});

it('keeps one sidebar while navigating news, calendar, screener, and stock details', async () => {
  const news = '/api/market-news/latest?size=100';
  const data: Record<string, unknown> = {
    [news]: [{ id: 'headline', title: 'Market recap', publishedAt: '2026-11-25T15:00:00Z', articleUrl: 'https://example.test/news' }],
    [api + '/stocks']: [
      { id: 'nse-reliance', quoteId: 'reliance', symbol: 'RELIANCE', name: 'Reliance Industries',
        exchange: 'NSE', status: 'SUPPORTED', derivatives: true },
      { id: 'bse-cash', quoteId: 'cash', symbol: 'CASH', name: 'Cash Equity',
        exchange: 'BSE', status: 'SUPPORTED', derivatives: false },
    ],
    [api]: { ...fixtures[api] as object, quotes: [
      { ...quotes[0], id: 'reliance', instrumentKey: 'NSE_EQ|123' },
      { ...quotes[0], id: 'cash', instrumentKey: 'BSE_EQ|456', sessionChangePercent: -1.85 },
    ] },
  };
  const fetch = open('/news', vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith('/screener/metrics')) return reply([{ id: 'derivatives', group: 'Other', label: 'F&O' }]);
    if (url.endsWith('/screener/search')) {
      const query = JSON.parse(String(init?.body));
      const rows = (data[api + '/stocks'] as { symbol: string; derivatives: boolean }[]).filter(stock =>
        stock.symbol.includes(query.search.toUpperCase()) && query.filters.every((f: { metric: string }) =>
          f.metric === 'derivatives' ? stock.derivatives : stock.symbol === 'CASH'));
      return reply({ rows, ranges: {}, total: rows.length });
    }
    return reply(url.startsWith('/api/market-events/range') ? { events: [], sources: [] } : data[url] ?? fixtures[url]);
  }));
  const sidebar = screen.getByRole('navigation', { name: 'Market views' });
  const links = within(sidebar);
  expect(await screen.findByRole('link', { name: 'Market recap' })).toHaveAttribute('href', 'https://example.test/news');
  expect(fetch).toHaveBeenCalledWith(news, expect.anything());
  expect(links.getByRole('link', { name: 'News', current: 'page' })).toBeVisible();

  fireEvent.click(links.getByRole('link', { name: 'Calendar' }));
  fireEvent.change(await screen.findByLabelText('Country'), { target: { value: 'IN' } });
  await waitFor(() => expect(fetch).toHaveBeenCalledWith(expect.stringMatching(/market-events\/range\?.*&country=IN/), expect.anything()));
  expect(links.getByRole('link', { name: 'Calendar', current: 'page' })).toBeVisible();

  fireEvent.click(links.getByRole('link', { name: 'Screener' }));
  const screener = await screen.findByRole('main', { name: 'Screener' });
  const results = within(screener);
  expect(await results.findByRole('link', { name: 'CASH' })).toBeVisible();
  const stockSearch = results.getByRole('searchbox', { name: 'Search' });
  fireEvent.change(stockSearch, { target: { value: 'Reliance' } });
  expect(results.getByRole('link', { name: 'RELIANCE' })).toBeVisible();
  await waitFor(() => expect(results.queryByRole('link', { name: 'CASH' })).toBeNull());
  fireEvent.change(stockSearch, { target: { value: '' } });
  fireEvent.click(screen.getByText('Other'));
  fireEvent.change(screen.getByLabelText('Session move'), { target: { value: 'down' } });
  expect(await screen.findByRole('link', { name: 'CASH' })).toBeVisible();
  await waitFor(() => expect(screen.queryByRole('link', { name: 'RELIANCE' })).toBeNull());
  fireEvent.change(screen.getByLabelText('Session move'), { target: { value: '' } });
  fireEvent.click(screen.getByLabelText('F&O only'));
  await waitFor(() => expect(screen.queryByRole('link', { name: 'CASH' })).toBeNull());
  expect(links.getByRole('link', { name: 'Screener', current: 'page' })).toBeVisible();
  fireEvent.click(screen.getByRole('link', { name: 'RELIANCE' }));
  expect(await screen.findByRole('heading', { name: 'RELIANCE', level: 1 })).toBeVisible();
  expect(links.getByRole('link', { name: 'Stocks', current: 'page' })).toBeVisible();
  expect(screen.getAllByRole('navigation', { name: 'Market views' })).toEqual([sidebar]);
});

it('opens full stock views immediately from both dashboard heatmaps', async () => {
  const watchlist = '/api/v1/market/watchlist';
  const history = watchlist + '/aapl/history';
  const stockFixtures: Record<string, unknown> = {
    [watchlist]: { enabled: true, rows: [{
      id: 'aapl', label: 'AAPL', group: 'us-stocks', unit: 'USD', status: 'Latest',
      quote: { value: 200, sessionChangePercent: 1.25, name: 'Apple Inc', exchange: 'NASDAQ', low: 197, high: 201,
        timestamp: '2026-11-25T15:00:00Z', timed: true },
    }] },
    [history + '?range=DAY']: [
      { timestamp: '2026-11-25T14:55:00Z', value: 197 }, { timestamp: '2026-11-25T15:00:00Z', value: 200 },
    ],
    [api + '/stocks']: [{
      id: 'nse-reliance', quoteId: 'reliance', symbol: 'RELIANCE', name: 'Reliance Industries',
      exchange: 'NSE', status: 'SUPPORTED', derivatives: false,
    }],
  };
  const fetch = open('/', vi.fn(async (url: string) => reply(stockFixtures[url] ?? fixtures[url])));
  const us = within(await screen.findByRole('region', { name: 'US Stock Heatmap' }));
  const apple = await us.findByRole('link', { name: /AAPL/ });
  expect(fetch.mock.calls.some(([url]) => url.startsWith(history))).toBe(false);
  fireEvent.click(apple);
  expect(await screen.findByRole('heading', { name: 'AAPL', level: 1 })).toBeVisible();
  expect(screen.getByText('Apple Inc')).toBeVisible();
  expect(await screen.findByRole('region', { name: 'AAPL Intraday' })).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: '1W' }));
  expect(await screen.findByText('Chart history unavailable for AAPL.')).toBeVisible();
  expect(fetch).toHaveBeenCalledWith(history + '?range=WEEK', expect.anything());
  expect(screen.queryByRole('region', { name: 'US Stock Heatmap' })).toBeNull();

  fireEvent.click(screen.getByRole('button', { name: 'Go back' }));
  const india = within(await screen.findByRole('region', { name: 'Indian Stock Heatmap' }));
  fireEvent.click(await india.findByRole('link', { name: 'RELIANCE' }));
  expect(await screen.findByRole('heading', { name: 'RELIANCE', level: 1 })).toBeVisible();
  expect(screen.getByText('Reliance Industries')).toBeVisible();
  expect(screen.queryByRole('region', { name: 'Indian Stock Heatmap' })).toBeNull();
});

describe('Market Pulse index routes', () => {
  it('opens index links from the directory, preserves supported tabs, and restores history', async () => {
    const fetch = open('/');
    fireEvent.click(screen.getByRole('link', { name: 'Indices' }));
    const india = within(await screen.findByRole('region', { name: 'India' }));
    const link = india.getByRole('link', { name: 'Open chart' });
    expect(link).toHaveAttribute('href', '/indices/nifty-50');
    fireEvent.click(link);
    expect(await screen.findByRole('heading', { name: 'Nifty 50', level: 1 })).toBeVisible();
    expect(screen.getAllByRole('banner', { name: 'Market Pulse' })).toHaveLength(1);
    const rail = within(screen.getByRole('navigation', { name: 'Market views' }));
    expect(rail.getByRole('link', { name: 'Indices', current: 'page' })).toBeVisible();
    expect(rail.getByRole('link', { name: 'Order Flow' })).toHaveAttribute('href', '/order-flow.html');
    expect(await screen.findByText(/Previous session .*Nov 24/)).toBeVisible();
    expect(screen.getByText('Quote session 25 Nov 2026')).toBeVisible();
    expect(fetch.mock.calls.filter(([url]) => url.endsWith('/expiries'))).toHaveLength(0);
    expect(fetch.mock.calls.some(([url]) => url.includes('/depth'))).toBe(false);

    expect(screen.getByRole('region', { name: 'Nifty 50 Intraday' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Indicators' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Fullscreen chart' })).toBeEnabled();
    fireEvent.change(screen.getByLabelText('Chart timeframe'), { target: { value: '1h' } });
    expect(screen.getByLabelText('Chart timeframe')).toHaveValue('1h');
    fireEvent.change(screen.getByLabelText('Chart timeframe'), { target: { value: '5m' } });

    const tabs = within(screen.getByRole('navigation', { name: 'Index views' }));
    fireEvent.click(tabs.getByRole('link', { name: 'Overview' }));
    fireEvent.change(screen.getByRole('combobox', { name: 'Switch index' }), { target: { value: 'spx' } });
    expect(await screen.findByRole('heading', { name: 'S&P' })).toBeVisible();
    const globalTabs = within(screen.getByRole('navigation', { name: 'Index views' }));
    expect(globalTabs.getByRole('link', { name: 'Overview', current: 'page' })).toHaveAttribute('href', '/indices/spx?tab=overview');
    expect(globalTabs.queryByRole('link', { name: 'Options' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Go back' }));
    expect(await screen.findByRole('heading', { name: 'Nifty 50', level: 1 })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Go forward' }));
    expect(await screen.findByRole('heading', { name: 'S&P' })).toBeVisible();
    fireEvent.click(rail.getByRole('link', { name: 'Overview' }));
    const sAndP = await screen.findByRole('button', { name: 'S&P 500' });
    fireEvent.click(sAndP);
    expect(sAndP).toHaveAttribute('aria-pressed', 'true');
    expect(await screen.findByRole('heading', { name: 'S&P 500 Intraday' })).toBeVisible();
  });

  it.each(['/', '/indices/nifty-50?tab=options'])('skips option requests when Upstox is disabled on %s', async (path) => {
    const fetch = open(path, vi.fn(async (url: string) => reply(url === api
      ? { connection: 'DISABLED', revision: 1, freshnessMs: 90_000, quotes: [] } : fixtures[url])));

    expect(await screen.findByText('Upstox options are disabled in Trading.')).toBeVisible();
    expect(fetch.mock.calls.some(([url]) => url.endsWith('/expiries') || url.includes('/chain?'))).toBe(false);
  });

  it('shows the dashboard snapshot PCR and expiry without a full chain link', async () => {
    open('/');
    const title = await screen.findByRole('heading', { name: 'NIFTY 50 options chain' });
    const card = within(title.closest('section')!);
    const pcr = await card.findByRole('cell', { name: 'Open interest put/call ratio, 0.75' });
    expect(pcr).toBeVisible();
    expect(pcr.textContent).toBe('0.75');
    expect(pcr.previousElementSibling).toHaveTextContent('Calls');
    expect(pcr.nextElementSibling).toHaveTextContent('Puts');
    expect(card.queryByText(/^OI PCR$/)).toBeNull();
    expect(card.queryByText(/^Spot$/)).toBeNull();
    expect(card.queryByText('25,800.00')).toBeNull();
    const status = card.getByRole('button', { name: 'Option chain quote status: Snapshot' });
    expect(status).toHaveClass('mp-quote-status');
    expect(status.previousElementSibling).toBe(title);
    expect(card.queryByText(/Snapshot ·/)).toBeNull();
    expect(card.getByRole('combobox', { name: 'Expiry' })).toHaveValue(firstExpiry);
    const dashboardStrikes = card.getByRole('region', { name: 'Option strikes' });
    expect(dashboardStrikes).toHaveAttribute('tabindex', '0');
    expect(within(dashboardStrikes).getAllByRole('row')).toHaveLength(25);
    for (const name of ['25,250', '25,800 ATM', '26,350']) {
      expect(within(dashboardStrikes).getByRole('rowheader', { name })).toBeInTheDocument();
    }

    expect(card.queryByRole('link', { name: 'Full chain' })).toBeNull();
  });

  it('shows the full chain snapshot and tracks expiry navigation', async () => {
    open('/indices/nifty-50?tab=options&expiry=' + firstExpiry);
    expect(await screen.findByText('0.75')).toBeVisible();
    expect(screen.queryByText(/^Spot$/)).toBeNull();
    const expiry = screen.getByRole('combobox', { name: 'Expiry' });
    expect(expiry).toHaveValue(firstExpiry);
    expect(screen.getByText('2,300')).toBeVisible();
    expect(screen.getByText('1,725')).toBeVisible();
    const table = within(screen.getByRole('region', { name: 'Option strikes' }));
    const atm = table.getByRole('rowheader', { name: '25,800 ATM' }).closest('tr')!;
    expect(within(atm).getByText('+50')).toBeVisible();
    expect(within(atm).getAllByText('—')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Jump to ATM' }));
    expect(atm).toHaveFocus();

    fireEvent.change(expiry, { target: { value: secondExpiry } });
    expect(await screen.findByText('0.75')).toBeVisible();
    expect(expiry).toHaveValue(secondExpiry);
    fireEvent.click(screen.getByRole('button', { name: 'Go back' }));
    expect(expiry).toHaveValue(firstExpiry);
    fireEvent.click(screen.getByRole('button', { name: 'Go forward' }));
    expect(expiry).toHaveValue(secondExpiry);
  });

  it('resizes both dashboard Nifty cards while preserving the chosen expiry', async () => {
    open('/');
    const chart = screen.getByRole('region', { name: 'Nifty 50 Intraday' });
    const options = screen.getByRole('region', { name: 'NIFTY 50 options chain' });
    const handle = screen.getByRole('separator', { name: 'Resize chart and options cards' });
    const row = document.getElementById(handle.getAttribute('aria-controls')!)!;
    expect(row).toContainElement(chart);
    expect(row).toContainElement(options);
    expect(row).toContainElement(handle);
    expect(handle).toHaveAttribute('aria-valuenow', '0');

    const expiry = await within(options).findByRole('combobox', { name: 'Expiry' });
    await within(expiry).findByRole('option', { name: '8 Dec 2026' });
    fireEvent.change(expiry, { target: { value: secondExpiry } });
    const strikes = within(options).getByRole('region', { name: 'Option strikes' });
    await within(strikes).findByRole('rowheader', { name: '25,800 ATM' });
    strikes.scrollTop = 50;

    const pointer = { pointerId: 1, button: 0 };
    fireEvent.pointerDown(handle, { ...pointer, clientY: 100 });
    fireEvent.pointerMove(handle, { ...pointer, clientY: 280 });
    expect(handle).toHaveAttribute('aria-valuenow', '180');
    expect(row.style.getPropertyValue('--mp-nifty-extra-height')).toBe('180px');
    fireEvent.pointerMove(handle, { ...pointer, clientY: 220 });
    expect(handle).toHaveAttribute('aria-valuenow', '120');
    fireEvent.pointerUp(handle, pointer);
    fireEvent.pointerMove(handle, { ...pointer, clientY: 100 });
    expect(handle).toHaveAttribute('aria-valuenow', '120');

    fireEvent.keyDown(handle, { key: 'ArrowDown' });
    expect(handle).toHaveAttribute('aria-valuenow', '144');
    fireEvent.keyDown(handle, { key: 'End' });
    expect(handle).toHaveAttribute('aria-valuenow', handle.getAttribute('aria-valuemax'));
    fireEvent.keyDown(handle, { key: 'Home' });
    fireEvent.keyDown(handle, { key: 'ArrowUp' });
    expect(handle).toHaveAttribute('aria-valuenow', '0');
    expect(expiry).toHaveValue(secondExpiry);
    expect(within(options).getByRole('region', { name: 'Option strikes' })).toBe(strikes);
    expect(strikes.scrollTop).toBe(50);
  });

  it('shows both Greek groups only when expanded and the option viewport fits all columns', async () => {
    let resizeStrikes: ((width: number) => void) | undefined;
    vi.stubGlobal('ResizeObserver', class {
      constructor(private readonly callback: ResizeObserverCallback) {}
      observe(target: Element) {
        if (!target.matches('.mp-dashboard-options-scroll')) return;
        resizeStrikes = (width) => this.callback([{ target, contentRect: new DOMRect(0, 0, width, 300) } as ResizeObserverEntry],
          this as unknown as ResizeObserver);
      }
      unobserve() {}
      disconnect() {}
    });
    const chain = expiryChain(firstExpiry);
    const strike = chain.strikes[11];
    const first = { ...chain, strikes: chain.strikes.map((row, index) => index === 11 ? {
      ...row, call: { ...row.call, delta: 0.625, gamma: 0.002, theta: -5, vega: 0 },
      put: { ...row.put, delta: -0.25, gamma: 'invalid', theta: 0, vega: 5, rho: 0.03125 },
    } : index === 22 ? { ...row, put: { ...row.put, gamma: 0.004, theta: -10, vega: 10 } } : row) };
    let finishSecond!: (response: Response) => void;
    const fetch = open('/', vi.fn(async (url: string) => {
      if (url.endsWith('expiry=' + firstExpiry)) return reply(first);
      if (url.endsWith('expiry=' + secondExpiry)) return new Promise<Response>((resolve) => { finishSecond = resolve; });
      return reply(fixtures[url]);
    }));
    const card = screen.getByRole('region', { name: 'NIFTY 50 options chain' });
    const panel = within(card);
    const viewport = panel.getByRole('region', { name: 'Option strikes' });
    const table = within(viewport);
    const atm = within((await table.findByRole('rowheader', { name: '25,800 ATM' })).closest('tr')!);
    const headers = ['Call open interest', 'Call Vega', 'Call Theta', 'Call Gamma', 'Call Delta', 'Call LTP',
      'Strike', 'Put LTP', 'Put Delta', 'Put Gamma', 'Put Theta', 'Put Vega', 'Put open interest'];
    const columnHeaders = () => table.getAllByRole('columnheader').slice(2);
    const checkQuoteColumns = () => {
      for (const [side, interest, ltp] of [['Call', '100', '₹25.00'], ['Put', '75', '₹20.00']]) {
        const oiTrack = `mp-option-oi--${side.toLowerCase()}`;
        const oiHeading = table.getByRole('columnheader', { name: `${side} open interest` });
        expect(oiHeading.querySelector(`.${oiTrack} > .mp-option-oi-value`)).toHaveTextContent('Open interest');
        expect(atm.getByText(interest)).toHaveClass('mp-option-oi-value');
        expect(atm.getByText(interest).parentElement).toHaveClass(oiTrack);
        const ltpClass = `mp-option-${side.toLowerCase()}-ltp`;
        expect(table.getByRole('columnheader', { name: `${side} LTP` })).toHaveClass(ltpClass);
        expect(atm.getByText(ltp).closest('td')).toHaveClass(ltpClass);
      }
    };
    const checkCompact = () => {
      expect(columnHeaders()).toHaveLength(5);
      expect(atm.getAllByRole('cell')).toHaveLength(4);
      expect(panel.queryByText(/Bar length/)).toBeNull();
    };
    const checkGreeks = () => {
      expect(columnHeaders()).toHaveLength(headers.length);
      columnHeaders().forEach((header, index) => expect(header).toHaveAccessibleName(headers[index]));
      expect(table.getByRole('columnheader', { name: 'Calls' })).toHaveAttribute('colspan', '6');
      expect(table.getByRole('columnheader', { name: 'Puts' })).toHaveAttribute('colspan', '6');
      expect(panel.getByText(/Bar length/)).toBeVisible();
    };
    const measure = (width: number) => act(() => resizeStrikes!(width));
    measure(greekTableMinWidth + 300);
    checkCompact();
    checkQuoteColumns();
    measure(greekTableMinWidth - 1);
    const expand = panel.getByRole('button', { name: 'Expand options chain' });
    card.scrollIntoView = vi.fn();
    vi.stubGlobal('scrollY', 120);
    vi.stubGlobal('scrollTo', vi.fn());
    fireEvent.click(expand);
    expect(card).toHaveClass('mp-dashboard-options--expanded');
    expect(card.scrollIntoView).toHaveBeenCalledWith({ block: 'start' });
    vi.stubGlobal('scrollY', 210);
    expect(expand).toHaveAttribute('aria-expanded', 'true');
    expect(expand).toHaveAttribute('aria-controls', viewport.id);
    checkCompact();

    viewport.scrollTop = 40;
    measure(greekTableMinWidth);
    checkGreeks();
    checkQuoteColumns();
    expect(atm.getAllByRole('cell')).toHaveLength(headers.length - 1);
    expect(table.getByRole('columnheader', { name: 'Call Vega' })).toHaveAttribute('title', 'Vega');
    expect(atm.queryByRole('img', { name: /Rho/ })).toBeNull();
    expect(atm.getByRole('cell', { name: 'Unavailable' })).toHaveTextContent('—');
    const bar = (name: RegExp) => atm.getByRole('img', { name }).querySelector('.mp-option-greek-bar');
    expect(bar(/Delta \+0.625/)).toHaveStyle({ width: '31.25%' });
    expect(bar(/Delta -0.25/)).toHaveAttribute('data-direction', 'negative');
    expect(bar(/Delta -0.25/)).toHaveStyle({ width: '12.5%' });
    expect(bar(/Gamma \+0.002/)).toHaveStyle({ width: '50%' });
    expect(bar(/Theta -5/)).toHaveStyle({ width: '25%' });
    expect(bar(/Vega \+5/)).toHaveStyle({ width: '50%' });
    expect(atm.getByRole('img', { name: /Theta 0/ }).querySelector('.mp-option-greek-track')).toBeInTheDocument();
    expect(bar(/Theta 0/)).toBeNull();
    expect(bar(/Vega 0/)).toBeNull();

    const call = atm.getByRole('img', { name: 'Delta +0.625 ₹ per index point' });
    expect(call).toHaveAttribute('tabindex', '0');
    fireEvent.focus(call);
    expect(screen.getByRole('tooltip')).toHaveTextContent('Delta +0.625 ₹ per index point');
    fireEvent.keyDown(call, { key: 'Escape' });
    expect(screen.queryByRole('tooltip')).toBeNull();
    fireEvent.pointerEnter(atm.getByRole('img', { name: /Theta -5/ }), { pointerType: 'mouse' });
    expect(screen.getByRole('tooltip')).toHaveTextContent('Theta -5 ₹ per day');

    measure(greekTableMinWidth - 1);
    checkCompact();
    expect(screen.queryByRole('tooltip')).toBeNull();
    measure(greekTableMinWidth + 10);
    checkGreeks();
    expect(panel.getByRole('region', { name: 'Option strikes' })).toBe(viewport);
    expect(viewport.scrollTop).toBe(40);
    expect(fetch.mock.calls.filter(([url]) => url.includes('/chain?'))).toHaveLength(1);

    const expiry = panel.getByRole('combobox', { name: 'Expiry' });
    fireEvent.change(expiry, { target: { value: secondExpiry } });
    checkGreeks();
    expect(table.queryByRole('img', { name: /Delta \+0.625/ })).toBeNull();
    await act(async () => finishSecond(reply({ ...expiryChain(secondExpiry), strikes: [
      { ...strike, call: { ...strike.call, delta: 0.75, gamma: 0 } },
    ] })));
    expect(table.getByRole('img', { name: /Delta \+0.75/ })).toBeVisible();
    expect(table.getByRole('img', { name: /Gamma 0/ }).querySelector('.mp-option-greek-bar')).toBeNull();
    fireEvent.click(expand);
    expect(expand).toHaveAttribute('aria-expanded', 'false');
    expect(card).not.toHaveClass('mp-dashboard-options--expanded');
    expect(window.scrollTo).toHaveBeenCalledWith(0, 120);
    expect(columnHeaders()).toHaveLength(5);
    expect(expiry).toHaveValue(secondExpiry);
    expect(fetch.mock.calls.filter(([url]) => url.includes('/chain?'))).toHaveLength(2);
  });

  it('uses the width divider and the span of three overview cards to show and hide both Greek groups', async () => {
    const observers = new Set<LayoutObserver>();
    class LayoutObserver {
      private readonly targets = new Set<Element>();
      constructor(private readonly callback: ResizeObserverCallback) { observers.add(this); }
      observe(target: Element) { this.targets.add(target); }
      unobserve(target: Element) { this.targets.delete(target); }
      disconnect() { observers.delete(this); }
      resize(target: Element, width: number) {
        if (this.targets.has(target)) this.callback([{ target, contentRect: new DOMRect(0, 0, width, 300) } as ResizeObserverEntry],
          this as unknown as ResizeObserver);
      }
    }
    vi.stubGlobal('ResizeObserver', LayoutObserver);
    const fetch = open('/');
    const card = screen.getByRole('region', { name: 'NIFTY 50 options chain' });
    const viewport = within(card).getByRole('region', { name: 'Option strikes' });
    const table = within(viewport);
    const divider = screen.getByRole('separator', { name: 'Resize chart and options widths' });
    const first = screen.getByRole('region', { name: 'Crypto' });
    const last = screen.getByRole('region', { name: 'U.S. Treasury Yields' });
    const firstBounds = vi.spyOn(first, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 320, 200));
    const lastBounds = vi.spyOn(last, 'getBoundingClientRect').mockReturnValue(new DOMRect(680, 0, 320, 200));
    const cardBounds = vi.spyOn(card, 'getBoundingClientRect');
    const resize = (target: Element, width: number) => act(() => {
      for (const observer of observers) observer.resize(target, width);
    });
    const resizeCard = (cardWidth: number, viewportWidth = greekTableMinWidth) => {
      cardBounds.mockReturnValue(new DOMRect(0, 220, cardWidth, 300));
      resize(viewport, viewportWidth);
    };
    const checkColumns = (count: number) => {
      expect(table.getAllByRole('columnheader').slice(2)).toHaveLength(count);
      for (const side of ['Calls', 'Puts']) {
        expect(table.getByRole('columnheader', { name: side })).toHaveAttribute('colspan', count === 13 ? '6' : '2');
      }
    };

    await table.findByRole('rowheader', { name: '25,800 ATM' });
    const expiry = within(card).getByRole('combobox', { name: 'Expiry' });
    viewport.scrollTop = 40;
    resizeCard(1_000);
    checkColumns(5);

    fireEvent.keyDown(divider, { key: 'ArrowLeft' });
    resizeCard(999);
    checkColumns(5);
    fireEvent.keyDown(divider, { key: 'ArrowLeft' });
    resizeCard(1_000, greekTableMinWidth - 1);
    checkColumns(5);
    resizeCard(1_000);
    checkColumns(13);

    // The overview can resize or wrap while the options viewport stays the same width.
    lastBounds.mockReturnValue(new DOMRect(681, 0, 320, 200));
    resize(last, 320);
    checkColumns(5);
    lastBounds.mockReturnValue(new DOMRect(680, 220, 320, 200));
    resize(last, 320);
    checkColumns(5);
    lastBounds.mockReturnValue(new DOMRect(680, 0, 320, 200));
    resize(last, 320);
    checkColumns(13);

    fireEvent.keyDown(divider, { key: 'ArrowRight' });
    resizeCard(999);
    checkColumns(5);
    fireEvent.keyDown(divider, { key: 'ArrowRight' });
    resizeCard(1_000);
    checkColumns(5);
    expect(expiry).toHaveValue(firstExpiry);
    expect(viewport.scrollTop).toBe(40);
    expect(fetch.mock.calls.filter(([url]) => url.includes('/chain?'))).toHaveLength(1);
    firstBounds.mockRestore();
    lastBounds.mockRestore();
    cardBounds.mockRestore();
  });

  it.each([{ max: 400, equal: 100, spot: 25_698.90 }, { max: 0, equal: 0, spot: 25_725 }])(
    'uses one OI scale with maximum $max, preserving zero and missing values', async ({ max, equal, spot }) => {
      const providerTime = '2026-11-25T20:29:51.000Z';
      const chain = expiryChain(firstExpiry);
      const { call, put } = chain.strikes[0];
      open('/', vi.fn(async (url: string) => reply(url.endsWith('expiry=' + firstExpiry)
        ? { ...chain, spot, asOf: Date.parse(providerTime), strikes: [
          { strike: 25_750, call: { ...call, oi: 0, ltp: 0 }, put: { ...put, oi: -1, ltp: null } },
          { strike: 25_700, call: { ...call, oi: equal, ltp: 167 }, put: { ...put, oi: equal, ltp: 113.75 } },
          { strike: 25_650, call: { ...call, oi: max }, put: null },
        ] } : fixtures[url])));
      const panel = within(screen.getByRole('region', { name: 'NIFTY 50 options chain' }));
      const strikes = within(panel.getByRole('region', { name: 'Option strikes' }));
      const atm = (await strikes.findByRole('rowheader', { name: '25,700 ATM' })).closest('tr')!;
      expect(strikes.getAllByRole('rowheader').map((header) => header.textContent)).toEqual(['25,650', '25,700 ATM', '25,750']);
      expect(strikes.getByText('25,650')).toHaveAttribute('data-atm-position', 'below');
      expect(strikes.getByText('25,700')).not.toHaveAttribute('data-atm-position');
      expect(strikes.getByText('25,750')).toHaveAttribute('data-atm-position', 'above');
      expect(within(atm).getAllByRole('cell').map((cell) => cell.textContent))
        .toEqual([String(equal), '₹167.00', '₹113.75', String(equal)]);
      const widths = (row: Element) => Array.from(row.querySelectorAll<HTMLElement>('.mp-option-oi-bar'), (bar) => bar.style.width);
      const sameWidth = max ? '25%' : '0%';
      expect(widths(atm)).toEqual([sameWidth, sameWidth]);
      expect(widths(atm.previousElementSibling!)).toEqual([max ? '100%' : '0%', '0%']);
      expect(widths(atm.nextElementSibling!)).toEqual(['0%', '0%']);
      expect(within(atm.nextElementSibling as HTMLElement).getAllByRole('cell').map((cell) => cell.textContent))
        .toEqual(['0', '₹0.00', '—', '—']);
      fireEvent.click(panel.getByRole('button', { name: 'Option chain quote status: Stale' }));
      expect(within(screen.getByRole('tooltip')).getByText(/26 Nov 2026 · 01:59:51.*IST/))
        .toHaveAttribute('datetime', providerTime);
    },
  );

  it('clears dashboard rows on expiry change and ignores a late refresh for the previous expiry', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let firstSignal: AbortSignal | undefined;
    let finishRefresh!: (response: Response) => void;
    let finishSecond!: (response: Response) => void;
    let firstRequests = 0;
    try {
      await act(async () => {
        open('/', vi.fn(async (url: string, init?: RequestInit) => {
          if (url.endsWith('expiry=' + firstExpiry) && ++firstRequests === 2) {
            firstSignal = init?.signal ?? undefined;
            return new Promise<Response>((resolve) => { finishRefresh = resolve; });
          }
          if (url.endsWith('expiry=' + secondExpiry)) return new Promise<Response>((resolve) => { finishSecond = resolve; });
          return reply(fixtures[url]);
        }));
      });
      const card = screen.getByRole('region', { name: 'NIFTY 50 options chain' });
      const panel = within(card);
      const expiry = panel.getByRole('combobox', { name: 'Expiry' });
      const strikes = within(panel.getByRole('region', { name: 'Option strikes' }));
      expect(strikes.getByRole('rowheader', { name: '25,800 ATM' })).toBeVisible();
      await act(() => vi.advanceTimersByTimeAsync(25_000));
      expect(firstSignal).toBeDefined();
      fireEvent.change(expiry, { target: { value: secondExpiry } });
      expect(firstSignal?.aborted).toBe(true);
      expect(card).toHaveAttribute('aria-busy', 'true');
      expect(strikes.queryByRole('rowheader')).toBeNull();
      expect(panel.queryByText('0.75')).toBeNull();
      expect(strikes.getByRole('cell', { name: 'Open interest put/call ratio, loading' })).toBeVisible();

      await act(async () => finishSecond(reply({ ...expiryChain(secondExpiry, 10), spot: 25_950 })));
      expect(strikes.getByRole('rowheader', { name: '25,950 ATM' })).toBeVisible();
      await act(async () => finishRefresh(reply(expiryChain(firstExpiry))));
      expect(expiry).toHaveValue(secondExpiry);
      expect(strikes.queryByRole('rowheader', { name: '25,800 ATM' })).toBeNull();
      expect(strikes.getByRole('rowheader', { name: '25,950 ATM' })).toBeVisible();
      expect(panel.queryByRole('link', { name: 'Full chain' })).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(['/', '/indices/nifty-50?tab=options'])('applies live Nifty legs and falls back to the snapshot on %s', async (path) => {
    const streams: ChainEvents[] = [];
    class ChainEvents {
      readonly close = vi.fn();
      onerror?: () => void;
      private readonly events = new Map<string, (event: MessageEvent) => void>();
      constructor(readonly url: string) { streams.push(this); }
      addEventListener(name: string, handler: (event: MessageEvent) => void) { this.events.set(name, handler); }
      prices(expiry: string, generation: number, ltp: number | null, revision: number, oi?: number) {
        this.events.get('chain-prices')?.(new MessageEvent('chain-prices', { data: JSON.stringify({
          expiry, generation, status: 'STREAMING', prices: [{ key: 'NSE_FO|311', timestamp: Date.now() + 24_000, ltp, revision,
            oi, oiTimestamp: Date.now() + 24_000 }],
        }) }));
      }
    }
    vi.stubGlobal('EventSource', ChainEvents);
    open(path);
    const atm = (await screen.findByRole('rowheader', { name: '25,800 ATM' })).closest('tr')!;
    expect(within(atm).getByText('₹25.00')).toBeVisible();
    const source = streams.find(({ url }) => url.endsWith(`/chain/stream?expiry=${firstExpiry}`))!;
    expect(source).toBeDefined();
    act(() => source.prices(firstExpiry, 2, 85.50, 2, 125));
    act(() => source.prices(firstExpiry, 2, 80, 1));
    act(() => source.prices(firstExpiry, 1, 75, 3));
    act(() => source.prices(secondExpiry, 3, 95, 4));
    expect(screen.getByRole('button', { name: 'Option chain quote status: Live' })).toBeVisible();
    expect(within(atm).getByText('₹85.50')).toBeVisible();
    expect(within(atm).getByText('125')).toBeVisible();
    act(() => source.prices(firstExpiry, 2, 85.50, 3, 175));
    expect(within(atm).getByText('175')).toBeVisible();
    expect(screen.getByText('0.73')).toBeVisible();

    act(() => source.onerror?.());
    expect(within(atm).getByText('100')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Option chain quote status: Reconnecting' })).toBeVisible();
    expect(within(atm).getByText('₹25.00')).toBeVisible();
    act(() => source.prices(firstExpiry, 1, 86.50, 1));
    expect(within(atm).getByText('₹86.50')).toBeVisible();

    if (path !== '/') {
      fireEvent.change(screen.getByRole('combobox', { name: 'Expiry' }), { target: { value: secondExpiry } });
      expect(source.close).toHaveBeenCalledOnce();
      act(() => source.prices(firstExpiry, 1, 90, 4));
      const nextAtm = (await screen.findByRole('rowheader', { name: '25,800 ATM' })).closest('tr')!;
      expect(within(nextAtm).getByText('₹35.00')).toBeVisible();
      expect(within(nextAtm).queryByText('₹90.00')).toBeNull();
    }
  });

  it('shows all dashboard strikes when the chain has no spot quote', async () => {
    open('/', vi.fn(async (url: string) => reply(url.endsWith('expiry=' + firstExpiry)
      ? { ...expiryChain(firstExpiry), spot: null } : fixtures[url])));
    const panel = within(screen.getByRole('region', { name: 'NIFTY 50 options chain' }));
    const strikes = within(await panel.findByRole('region', { name: 'Option strikes' }));
    expect(await strikes.findAllByRole('rowheader')).toHaveLength(23);
    expect(strikes.queryByRole('rowheader', { name: /ATM/ })).toBeNull();
    expect(panel.getByRole('table').querySelector('[data-atm-position]')).toBeNull();
  });

  it.each([130, 310])('centers from a pinned ATM row at %i and preserves scroll on chain refresh', async (pinnedTop) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const bounds = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      if (this.matches('.mp-dashboard-options-scroll')) return new DOMRect(0, 100, 400, 240);
      if (this.matches('.mp-index-atm')) return new DOMRect(0, pinnedTop, 400, 30);
      if (this.nextElementSibling?.matches('.mp-index-atm')) return new DOMRect(0, 470, 400, 30);
      if (this.matches('thead')) return new DOMRect(0, 100, 400, 30);
      return new DOMRect();
    });
    const height = vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(240);
    const chain = expiryChain(firstExpiry);
    let spot = chain.spot;
    try {
      await act(async () => {
        open('/', vi.fn(async (url: string) => reply(url.endsWith('expiry=' + firstExpiry)
          ? { ...chain, spot } : fixtures[url])));
      });
      const panel = within(screen.getByRole('region', { name: 'NIFTY 50 options chain' }));
      const scroller = panel.getByRole('region', { name: 'Option strikes' });
      expect(scroller.scrollTop).toBe(280);
      scroller.scrollTop = 50;
      spot = 25_900;
      await act(() => vi.advanceTimersByTimeAsync(25_000));
      expect(within(scroller).getByRole('rowheader', { name: '25,900 ATM' })).toBeInTheDocument();
      expect(within(scroller).getByText('25,800')).toHaveAttribute('data-atm-position', 'below');
      expect(scroller.scrollTop).toBe(50);
    } finally {
      bounds.mockRestore();
      height.mockRestore();
      vi.useRealTimers();
    }
  });

  it.each([0, 500])('jumps to the actual ATM strike from scrollTop %i', async (scrollTop) => {
    open('/indices/nifty-50?tab=options');
    const row = (await screen.findByRole('rowheader', { name: '25,800 ATM' })).closest('tr')!;
    const scroller = screen.getByRole('region', { name: 'Option strikes' });
    scroller.scrollTop = scrollTop;
    vi.spyOn(scroller, 'clientHeight', 'get').mockReturnValue(240);
    vi.spyOn(scroller, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 100, 400, 240));
    vi.spyOn(row.closest('table')!.tHead!, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 100, 400, 30));
    vi.spyOn(row, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, scrollTop === 0 ? 310 : 130, 400, 30));
    vi.spyOn(row.previousElementSibling!, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 470 - scrollTop, 400, 30));

    fireEvent.click(screen.getByRole('button', { name: 'Jump to ATM' }));

    expect(scroller.scrollTop).toBe(280);
    expect(row).toHaveFocus();
  });

  it('starts a direct link in the selected tab, keeps PCR independent of the strike window, and ignores a late expiry', async () => {
    let resolveOld!: (response: Response) => void;
    let firstRequest: AbortSignal | undefined;
    open('/indices/nifty-50?tab=options', vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith('expiry=' + firstExpiry)) {
        firstRequest = init?.signal ?? undefined;
        return new Promise<Response>((resolve) => { resolveOld = resolve; });
      }
      return reply(fixtures[url]);
    }));
    const expiry = await screen.findByRole('combobox', { name: 'Expiry' });
    await waitFor(() => expect(firstRequest).toBeDefined());
    fireEvent.change(expiry, { target: { value: secondExpiry } });
    const pcr = await screen.findByText('0.75');
    expect(pcr).toBeVisible();
    const table = within(screen.getByRole('region', { name: 'Option strikes' }));
    expect(table.getAllByRole('row')).toHaveLength(24);
    fireEvent.change(screen.getByRole('combobox', { name: 'Strike window' }), { target: { value: '5' } });
    expect(table.getAllByRole('row')).toHaveLength(12);
    expect(pcr).toHaveTextContent('0.75');
    expect(firstRequest?.aborted).toBe(true);
    resolveOld(reply(expiryChain(firstExpiry)));
    await waitFor(() => expect(expiry).toHaveValue(secondExpiry));
    expect(table.queryByText('₹25.00')).toBeNull();
  });

  it.each(['/', '/indices/nifty-50?tab=options&expiry=' + firstExpiry])(
    'keeps a stale partial result visible and shows no comparison for stale data on %s', async (path) => {
      const fixture = expiryChain(firstExpiry);
      open(path, vi.fn(async (url: string) => reply(
        url.endsWith('expiry=' + firstExpiry) ? { ...fixture, stale: true,
          coverage: { ...fixture.coverage, quotedPuts: 22, putsWithOi: 22 }, pcr: { ...fixture.pcr, status: 'PARTIAL' },
          trend: { change: 0.1, points: [] },
        } : fixtures[url],
      )));
      if (path === '/') {
        const pcr = await screen.findByRole('cell', { name: 'Open interest put/call ratio (partial), 0.75' });
        expect(pcr.textContent).toBe('0.75');
      } else {
        expect(await screen.findByText('Partial')).toBeVisible();
        expect(screen.getByText('Stale', { selector: '.mp-options-status' })).toBeVisible();
      }
      expect(screen.getByRole('button', { name: 'Option chain quote status: Stale' })).toBeVisible();
      expect(screen.getByText('Partial chain · 45 / 46 contracts quoted')).toBeVisible();
      expect(screen.queryByText('5m change')).toBeNull();
    },
  );

  it.each(['/', '/indices/nifty-50?tab=options'])('distinguishes an empty chain from an unavailable request on %s', async (path) => {
    const fixture = expiryChain(firstExpiry);
    open(path, vi.fn(async (url: string) => {
      if (url.endsWith('expiry=' + firstExpiry)) return reply({ ...fixture, strikes: [],
        coverage: { ...fixture.coverage, quotedCalls: 0, quotedPuts: 0, callsWithOi: 0, putsWithOi: 0 },
        pcr: { ratio: null, status: 'UNAVAILABLE', callTotal: null, putTotal: null },
      });
      if (url.endsWith('expiry=' + secondExpiry)) return new Response(null, { status: 503 });
      return reply(fixtures[url]);
    }));
    expect(await screen.findByText('Upstox returned no option quotes for this expiry.')).toBeVisible();
    if (path === '/') {
      expect(screen.getByRole('cell', { name: 'Open interest put/call ratio, unavailable' })).toHaveTextContent('—');
    }
    fireEvent.change(screen.getByRole('combobox', { name: 'Expiry' }), { target: { value: secondExpiry } });
    expect(await screen.findByText('Option chain unavailable from Upstox.')).toBeVisible();
  });

  it('loads depth only for a selected derivative and follows a contract change', async () => {
    open('/indices/nifty-50?tab=futures');
    expect(await screen.findByRole('region', { name: 'NIFTY DEC FUT order book' })).toBeVisible();
    fireEvent.change(screen.getByRole('combobox', { name: 'Contract' }), { target: { value: secondKey } });
    expect(screen.queryByRole('region', { name: 'NIFTY DEC FUT order book' })).toBeNull();
    expect(await screen.findByRole('region', { name: 'NIFTY JAN FUT order book' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Go back' }));
    expect(await screen.findByRole('region', { name: 'NIFTY DEC FUT order book' })).toBeVisible();
  });

  it.each([
    ['/indices/nifty-50?tab=orders', /requires an authorized broker account/],
    ['/indices/spx?tab=options', /does not support the requested view/],
    ['/indices/unknown', /not in the configured directory/],
  ])('displays an unavailable state for %s', async (path, message) => {
    const fetch = open(path);
    expect(await screen.findByText(message)).toBeVisible();
    expect(fetch.mock.calls.some(([url]) => url.includes('/chain') || url.includes('/orders'))).toBe(false);
  });
});
