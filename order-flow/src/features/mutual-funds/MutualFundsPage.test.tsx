import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { navWindow } from './fundFormat';
import { MutualFundsPage } from './MutualFundsPage';
import { mutualFundApi, type Fund, type FundDetail } from './mutualFundApi';

vi.mock('./FundNavChart', () => ({
  FundNavChart: ({ points }: { points: FundDetail['history'] }) =>
    <output aria-label="Plotted NAV history">{points.map(({ date, nav }) => `${date}: ${nav}`).join(', ')}</output>,
}));

const first: Fund = {
  schemeCode: 120716, name: 'UTI Nifty 50 Growth', fundHouse: 'UTI Mutual Fund', isin: 'INF789F01XA0',
  reinvestIsin: null, category: 'Other Scheme', subcategory: 'Index Funds/ETFs', plan: 'Direct',
  option: 'Growth', active: true, navDate: '2026-12-04', nav: 181.0474, dayChange: 0, oneYear: 0,
};
const second = { ...first, schemeCode: 120717, name: 'UTI Nifty 50 IDCW', option: 'IDCW', nav: 17.1234, oneYear: 1 };
const third = { ...first, schemeCode: 120718, name: 'UTI Nifty Next 50 IDCW', option: 'IDCW', nav: 22 };
const reply = (body: unknown) => new Response(JSON.stringify(body));
const detail = (fund: Fund): FundDetail => ({
  fund, facts: { structure: 'Open Ended', launchDate: '2000-03-28', averageAumCrore: 23635.4331,
    aumPeriod: 'July - September 2026', aumPeriodEnd: '2026-09-30' },
  history: [{ date: '2021-12-02', nav: 12 }, { date: '2026-01-05', nav: 130.1222 },
    { date: '2026-11-04', nav: 180 }, { date: '2026-12-04', nav: fund.nav ?? 0 }],
  performance: { oneYear: fund.oneYear, threeYear: null, fiveYear: null, risk: null, range: { low: 10, high: 30 } },
  peers: { count: 2, volatility: null, maxDrawdown: null }, cached: true,
});

function CurrentPath() {
  return <output aria-label="Current route">{useLocation().pathname}</output>;
}

const holdings = {
  sourceSchemeCode: first.schemeCode, sourceId: 'uti-nifty-fund-direct-growth', asOf: '2026-11-30',
  items: [
    { name: 'HDFC Bank Ltd', instrument: 'Equity', sector: 'Financial', weight: 11.09 },
    { name: 'Net payables', instrument: 'Cash', sector: null, weight: -0.03 },
  ],
};

const bank = { id: 'nse-hdfcbank', quoteId: 'hdfcbank', symbol: 'HDFCBANK', name: 'HDFC BANK LIMITED',
  exchange: 'NSE', status: 'SUPPORTED' };

function open(url: string, loadDetail = async (code: number) => reply(detail(code === first.schemeCode ? first : second)),
  loadHoldings = async (_code: number, _stock: string | null) => reply(holdings),
  loadStocks = async () => reply({ listings: [bank] })) {
  const fetch = vi.fn(async (path: string) => {
    const request = new URL(path, 'http://localhost');
    if (request.pathname === '/api/v1/market/upstox/stocks/catalog') return loadStocks();
    if (request.pathname.endsWith('/categories')) return reply([{ slug: 'index-funds', category: 'Other Scheme',
      subcategory: 'Index Funds/ETFs', schemeCount: 20 }]);
    if (request.pathname === mutualFundApi) return reply({ items: request.searchParams.get('page') === '2' ? [third] : [first, second],
      total: 11, page: Number(request.searchParams.get('page')), size: 10, latestNavDate: '2026-12-04', catalogReady: true });
    if (request.pathname.endsWith('/holdings')) {
      return loadHoldings(Number(request.pathname.split('/').at(-2)), request.searchParams.get('stock'));
    }
    return loadDetail(Number(request.pathname.split('/').at(-1)));
  });
  vi.stubGlobal('fetch', fetch);
  render(<MemoryRouter initialEntries={[url]}><CurrentPath /><Routes>
    <Route path="/mutual-funds/:schemeCode?" element={<MutualFundsPage />} />
    <Route path="/stocks/:stockId" element={<h1>Stock details</h1>} />
  </Routes></MemoryRouter>);
  return fetch;
}

afterEach(() => vi.unstubAllGlobals());

it('gives the default selection a shareable scheme URL', async () => {
  open('/mutual-funds');
  expect(await screen.findByRole('heading', { name: first.name })).toBeVisible();
  await waitFor(() => expect(screen.getByLabelText('Current route')).toHaveTextContent('/mutual-funds/120716'));
});

it('fits the screener page to the available rows and keeps the previous first result in view', async () => {
  let resize: (height: number) => void = () => undefined;
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: (entries: { contentRect: { height: number } }[]) => void) {
      resize = (height) => callback([{ contentRect: { height } }]);
    }
    observe() {}
    disconnect() {}
  });
  const fetch = open('/mutual-funds/120716');
  await screen.findByRole('heading', { name: first.name });
  const results = within(screen.getByRole('region', { name: 'Fund screener' })).getByRole('table').parentElement!;
  results.style.setProperty('--mf-row-height', '54px');
  Object.defineProperty(results.querySelector('thead'), 'offsetHeight', { value: 35 });
  fireEvent.click(await screen.findByRole('button', { name: 'Next page' }));
  await screen.findByText('2 / 2');
  act(() => resize(35 + 12 * 54));
  await waitFor(() => expect(fetch.mock.calls.some(([path]) => path.endsWith('page=1&size=12'))).toBe(true));
  expect(await screen.findByText('1 / 1')).toBeVisible();
});

it('shows dated holdings, signed weights and the source plan, and searches the expanded portfolio', async () => {
  const fetch = open('/mutual-funds/120717');
  const panel = within(await screen.findByRole('region', { name: 'Fund holdings' }));
  expect(await panel.findByText('HDFC Bank Ltd')).toBeVisible();
  expect(fetch.mock.calls.some(([url]) => url === mutualFundApi + '/120717/holdings')).toBe(true);
  expect(panel.getByText('30 Nov 2026')).toHaveAttribute('datetime', '2026-11-30');
  expect(panel.getByText(/Direct Growth/)).toBeVisible();
  expect(panel.getByText('11.09%')).toBeVisible();
  expect(panel.getByText('−0.03%')).toBeVisible();
  fireEvent.click(panel.getByRole('button', { name: 'Expand holdings' }));
  const dialog = within(panel.getByRole('dialog'));
  fireEvent.change(dialog.getByRole('searchbox'), { target: { value: 'financial' } });
  expect(dialog.getByText('HDFC Bank Ltd')).toBeVisible();
  expect(dialog.queryByText('Net payables')).toBeNull();
});

it.each(['panel', 'dialog'])('opens the matching stock from the holdings %s', async (view) => {
  const fetch = open('/mutual-funds/120716');
  const panel = await screen.findByRole('region', { name: 'Fund holdings' });
  await within(panel).findByRole('link', { name: 'HDFC Bank Ltd' });
  expect(within(panel).queryByRole('link', { name: 'Net payables' })).toBeNull();
  if (view === 'dialog') {
    fireEvent.click(within(panel).getByRole('button', { name: 'Expand holdings' }));
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search holdings' }), { target: { value: 'bank' } });
  }
  const table = view === 'panel' ? panel : screen.getByRole('dialog');
  const link = within(table).getByRole('link', { name: 'HDFC Bank Ltd' });
  expect(link).toHaveAttribute('href', '/stocks/nse-hdfcbank');
  fireEvent.click(link);
  expect(screen.getByLabelText('Current route')).toHaveTextContent('/stocks/nse-hdfcbank');
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(fetch.mock.calls.filter(([path]) => path.endsWith('/stocks/catalog'))).toHaveLength(1);
});

it('links abbreviated catalog names without linking other instruments from the same issuer', async () => {
  const equity = { ...holdings.items[0], name: 'Central Depository Services (India) Ltd.' };
  const future = { ...equity, instrument: 'Futures' };
  const stock = { ...bank, name: 'CENTRAL DEPO SER (I) LTD', id: 'nse-cdsl', quoteId: 'cdsl', symbol: 'CDSL' };
  open('/mutual-funds/120716', undefined, async () => reply({ ...holdings, items: [equity, future] }),
    async () => reply({ listings: [stock] }));
  expect(await screen.findByRole('link', { name: equity.name })).toHaveAttribute('href', '/stocks/nse-cdsl');
  expect(screen.getAllByText(equity.name)).toHaveLength(2);
});

it('resolves a renamed company on click and opens the listing with its ISIN', async () => {
  const stock = { ...bank, symbol: 'CEMPRO', name: 'CEMINDIA PROJECTS LIMITED',
    id: 'nse-isin-ine686a01026', quoteId: 'isin-ine686a01026' };
  const renamed = { ...holdings.items[0], name: 'ITD Cementation India Ltd', stockSearchId: 'itd-cementation-india-ltd' };
  const fetch = open('/mutual-funds/120717', undefined,
    async (_, id) => id ? reply({ symbol: 'CEMPRO', isin: 'INE686A01026' }) : reply({ ...holdings, items: [renamed] }),
    async () => reply({ listings: [stock] }));
  const link = await screen.findByRole('link', { name: renamed.name });
  const url = mutualFundApi + '/120717/holdings?stock=' + renamed.stockSearchId;
  expect(fetch.mock.calls.some(([path]) => path === url)).toBe(false);
  fireEvent.click(link);
  await screen.findByRole('heading', { name: 'Stock details' });
  expect(fetch.mock.calls.some(([path]) => path === url)).toBe(true);
  expect(screen.getByLabelText('Current route')).toHaveTextContent('/stocks/nse-isin-ine686a01026');
});

it('leaves ambiguous holdings unlinked and rejects a mismatched stock ID', async () => {
  const duplicate = { ...bank, id: 'nse-isin-ine001a01011', quoteId: 'isin-ine001a01011', symbol: 'OTHER' };
  const renamed = { ...holdings.items[0], name: 'Old Company', stockSearchId: 'old-company' };
  open('/mutual-funds/120716', undefined,
    async (_, id) => id ? reply({ symbol: 'OTHER', isin: 'INE999A01011' }) : reply({ ...holdings, items: [...holdings.items, renamed] }),
    async () => reply({ listings: [bank, duplicate] }));
  const link = await screen.findByRole('link', { name: renamed.name });
  expect(screen.queryByRole('link', { name: 'HDFC Bank Ltd' })).toBeNull();
  fireEvent.click(link);
  expect(await screen.findByText('Stock details are unavailable for this holding.')).toBeVisible();
  fireEvent.click(screen.getByRole('link', { name: 'Back to fund' }));
  expect(await screen.findByText('HDFC Bank Ltd')).toBeVisible();
});

it('keeps holdings visible without guessing a stock when the catalog fails', async () => {
  open('/mutual-funds/120716', undefined, undefined, async () => new Response(null, { status: 503 }));
  expect(await screen.findByText('HDFC Bank Ltd')).toBeVisible();
  expect(screen.queryByRole('link', { name: 'HDFC Bank Ltd' })).toBeNull();
});

it('isolates holdings failures from the chart and clears holdings when switching schemes', async () => {
  let failed = false;
  open('/mutual-funds/120716', undefined, async (code) => {
    if (code === second.schemeCode) return new Response(null, { status: 404 });
    if (failed) return reply(holdings);
    failed = true;
    return new Response(null, { status: 503 });
  });
  fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
  expect(await screen.findByText('HDFC Bank Ltd')).toBeVisible();
  fireEvent.click(screen.getByRole('link', { name: new RegExp(second.name) }));
  expect(await screen.findByText('No holdings available for this scheme.')).toBeVisible();
  expect(screen.queryByText('HDFC Bank Ltd')).toBeNull();
  expect(screen.getByLabelText('Plotted NAV history')).toBeVisible();
});

it('opens a direct link and plots ranges against the published NAV date', async () => {
  open('/mutual-funds/120717');
  const panel = screen.getByRole('region', { name: 'Fund detail' });
  expect(await within(panel).findByRole('heading', { name: second.name })).toBeVisible();
  expect(within(panel).getByText('4 Dec 2026', { selector: 'time' })).toHaveAttribute('datetime', '2026-12-04');
  expect(within(panel).getByText(/Cached/)).toBeVisible();
  expect(within(panel).getByText('₹23,635.4331 Cr')).toBeVisible();
  expect(within(panel).getByText('1Y NAV change')).toBeVisible();
  expect(within(panel).queryByText('3Y CAGR')).toBeNull();
  expect(within(panel).getAllByText('—').length).toBeGreaterThan(0);
  expect(within(panel).getByText(/2 comparable schemes/)).toBeVisible();
  const chart = within(panel).getByLabelText('Plotted NAV history');
  expect(chart).toHaveTextContent('2026-01-05: 130.1222');
  fireEvent.click(within(panel).getByRole('button', { name: '1M' }));
  expect(within(panel).getByLabelText('Plotted NAV history')).toHaveTextContent('2026-11-04: 180');
  expect(within(panel).getByLabelText('Plotted NAV history')).not.toHaveTextContent('2026-01-05');
  fireEvent.click(within(panel).getByRole('button', { name: 'All' }));
  expect(within(panel).getByLabelText('Plotted NAV history')).toHaveTextContent('2021-12-02: 12');
});

it('keeps filters and the screener page while selecting a scheme', async () => {
  const fetch = open('/mutual-funds/120716', async (code) => reply(detail(code === first.schemeCode ? first : third)));
  const screener = screen.getByRole('region', { name: 'Fund screener' });
  const selects = within(screener);
  await selects.findByRole('option', { name: 'Index Funds/ETFs' });
  fireEvent.change(selects.getByLabelText('Category'), { target: { value: 'index-funds' } });
  fireEvent.change(selects.getByLabelText('Plan'), { target: { value: 'Direct' } });
  fireEvent.change(selects.getByLabelText('Option'), { target: { value: 'IDCW' } });
  fireEvent.click(selects.getByLabelText('Active only'));
  fireEvent.change(selects.getByRole('searchbox'), { target: { value: 'UTI' } });
  fireEvent.click(selects.getByRole('button', { name: '1Y NAV change' }));
  await waitFor(() => expect(fetch.mock.calls.some(([path]) => {
    const query = new URL(path, 'http://localhost').searchParams;
    return query.get('q') === 'UTI' && query.get('category') === 'index-funds' && query.get('plan') === 'Direct'
      && query.get('option') === 'IDCW' && query.get('activeOnly') === 'false'
      && query.get('sort') === 'oneYear' && query.get('direction') === 'desc';
  })).toBe(true));
  fireEvent.click(await selects.findByRole('button', { name: 'Next page' }));
  fireEvent.click(await selects.findByRole('link', { name: new RegExp(third.name) }));
  expect(await screen.findByRole('heading', { name: third.name })).toBeVisible();
  expect(selects.getByText('2 / 2')).toBeVisible();
  expect(selects.getByLabelText('Category')).toHaveValue('index-funds');
  expect(selects.getByRole('searchbox')).toHaveValue('UTI');
});

it('prevents a delayed scheme response from replacing the current header and chart', async () => {
  let finishFirst: (response: Response) => void = () => undefined;
  open('/mutual-funds/120716', async (code) => code === first.schemeCode
    ? new Promise<Response>((resolve) => { finishFirst = resolve; }) : reply(detail(second)));
  fireEvent.click(await screen.findByRole('link', { name: new RegExp(second.name) }));
  expect(await screen.findByRole('heading', { name: second.name })).toBeVisible();
  await act(async () => finishFirst(reply(detail(first))));
  expect(screen.getByRole('heading', { name: second.name })).toBeVisible();
  expect(screen.getByLabelText('Plotted NAV history')).toHaveTextContent('2026-12-04: 17.1234');
  expect(screen.getByLabelText('Plotted NAV history')).not.toHaveTextContent('181.0474');
});

it('clamps a chart cutoff to the end of a short month', () => {
  const history = [{ date: '2026-02-27', nav: 9 }, { date: '2026-02-28', nav: 10 }, { date: '2026-03-31', nav: 11 }];
  expect(navWindow(history, '1M')).toEqual(history.slice(1));
});
