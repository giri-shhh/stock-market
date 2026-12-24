import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PortfolioPage } from './PortfolioPage';
import { addDecimals, amount, divideDecimal, type Connection, type Dashboard, type Holding, type Position } from './portfolioApi';

const time = '2026-11-27T08:00:00Z';
const base: Holding = {
  id: 'groww', name: 'RELIANCE', instrumentId: 'INE002A01018', asset: 'INDIAN_STOCK', accountId: 'GROWW:main',
  account: 'Groww', folio: null, currency: 'INR', quantity: '10', price: { value: '2750', at: time, source: 'Broker' },
  fx: null, cost: '2500', pledgedQuantity: null, value: '27500', dayPnl: null, freshness: 'CURRENT', asOf: time, source: 'Broker',
  investedValue: '25000', unrealizedPnl: '2500', groww: null,
};
const dashboard: Dashboard = {
  summary: {
    currency: 'INR', demo: true, equity: '41250', dayPnl: null, dayPercent: null, cash: null, collateral: null,
    buyingPower: null, mtfLiability: null, exposure: null, optionPremium: null, positionMarketValue: null,
    equityPartial: true, dayPartial: true, fundsPartial: true, exposurePartial: true, stale: false, failed: false, asOf: time,
  },
  allocation: { value: '41250', partial: false, slices: [{ asset: 'INDIAN_STOCK', value: '41250', percent: '100' }] },
  holdings: [base, { ...base, id: 'upstox', accountId: 'UPSTOX:other', account: 'Upstox', quantity: '5', cost: '2600',
    investedValue: '13000', value: '13750', unrealizedPnl: '750' }],
  positions: [], connections: [],
};
const growwConnection: Connection = {
  provider: 'GROWW', label: 'Groww', accountId: 'GROWW:main', custody: 'main', refreshable: true,
  scopes: [{ scope: 'EQUITIES', method: 'Broker API', status: 'Synced', lastSuccess: time, lastAttempt: time },
    { scope: 'POSITIONS', method: 'Broker API', status: 'Synced', lastSuccess: time, lastAttempt: time }],
};

function Location() {
  const location = useLocation();
  return <output aria-label="Current URL">{location.pathname + location.search}</output>;
}

function unlock() {
  fireEvent.change(screen.getByLabelText('Portfolio PIN'), { target: { value: '0724' } });
}

function mockFetch(handler: (path: string) => Response | Promise<Response>) {
  const fetch = vi.fn(async (path: string) => path.endsWith('/unlock')
    ? Response.json({ token: 'portfolio-test-session', expiresInSeconds: 28_800 }) : handler(path));
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

afterEach(() => vi.unstubAllGlobals());

describe('Portfolio', () => {
  it('tries the ISIN after a broken bundled logo and retains the initial if both fail', async () => {
    mockFetch((path) => path.endsWith('/manifest.json')
      ? Response.json({ RELIANCE: { file: 'RELIANCE.svg', name: 'Reliance Industries' } })
      : Response.json(path.includes('history') ? [] : dashboard));
    render(<MemoryRouter initialEntries={['/portfolio']}><PortfolioPage /></MemoryRouter>);
    unlock();
    const table = await screen.findByRole('table', { name: 'Largest holdings' });
    const logo = await waitFor(() => {
      const image = table.querySelector('img');
      expect(image).toHaveAttribute('src', '/brand/underlyings/RELIANCE.svg');
      return image!;
    });
    const mark = logo.parentElement;
    fireEvent.load(logo);
    expect(mark).toHaveClass('has-art');
    fireEvent.error(logo);
    expect(mark?.querySelector('img')).toHaveAttribute('src', '/stock-logos/INE002A01018.svg');
    fireEvent.error(mark!.querySelector('img')!);
    expect(mark).toHaveTextContent('R');
    expect(mark?.querySelector('img')).toBeNull();
  });

  it('focuses the masked PIN, checks four digits automatically, and lets users retry failures', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(Response.json({ detail: 'Enter a valid four-digit portfolio PIN.' }, { status: 401 }))
      .mockResolvedValueOnce(Response.json({ detail: 'Too many PIN attempts. Try again in 15 minutes.' }, { status: 429 }));
    vi.stubGlobal('fetch', fetch);
    render(<MemoryRouter initialEntries={['/portfolio']}><PortfolioPage /></MemoryRouter>);
    const input = screen.getByLabelText<HTMLInputElement>('Portfolio PIN');
    expect(input).toHaveFocus();
    expect(input).toHaveAttribute('type', 'password');
    expect(input).toHaveAttribute('inputmode', 'numeric');
    fireEvent.change(input, { target: { value: '12ab' } });
    expect(input).toBeInvalid();
    fireEvent.click(screen.getByRole('button', { name: 'Unlock portfolio' }));
    expect(fetch).not.toHaveBeenCalled();

    fireEvent.change(input, { target: { value: '072' } });
    expect(fetch).not.toHaveBeenCalled();
    unlock();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(input).toHaveAttribute('readonly');
    fireEvent.submit(input.form!);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(await screen.findByRole('alert')).toHaveTextContent('Enter a valid four-digit portfolio PIN.');
    expect(input).toHaveValue('');
    expect(input).toHaveFocus();
    unlock();
    expect(await screen.findByText('Too many PIN attempts. Try again in 15 minutes.')).toBeVisible();
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch).toHaveBeenCalledWith('/api/v1/portfolio/unlock', expect.objectContaining({
      method: 'POST', headers: { 'X-Portfolio-Pin': '0724' },
    }));
  });

  it('revokes the session when the user locks the portfolio', async () => {
    const fetch = mockFetch((path) => path.endsWith('/lock') ? new Response(null, { status: 204 }) : Response.json(dashboard));
    render(<MemoryRouter initialEntries={['/portfolio?tab=holdings']}><PortfolioPage /></MemoryRouter>);
    unlock();
    fireEvent.click(await screen.findByRole('button', { name: 'Lock portfolio' }));
    expect(screen.getByLabelText('Portfolio PIN')).toHaveFocus();
    expect(fetch).toHaveBeenCalledWith('/api/v1/portfolio/lock', expect.objectContaining({
      method: 'POST', headers: { 'X-Portfolio-Session': 'portfolio-test-session' },
    }));
  });

  it('honors a deep-linked tab and groups holdings without losing custody rows', async () => {
    const fetch = mockFetch(() => Response.json(dashboard));
    render(<MemoryRouter initialEntries={['/portfolio?tab=holdings']}><PortfolioPage /><Location /></MemoryRouter>);
    expect(fetch).not.toHaveBeenCalled();
    unlock();
    const holdings = await screen.findByRole('region', { name: 'Holdings table' });
    expect(within(holdings).getByText('2 accounts')).toBeVisible();
    expect(within(holdings).getByText('15')).toBeVisible();
    expect(within(holdings).getByText('₹41,250')).toBeVisible();
    expect(within(holdings).getByText('₹2,533.33333333')).toBeVisible();
    fireEvent.click(within(holdings).getByRole('button', { name: 'RELIANCE details' }));
    expect(within(holdings).getByText('Groww · main')).toBeVisible();
    expect(within(holdings).getByText('Upstox · other')).toBeVisible();
    fireEvent.change(screen.getByLabelText('Filter by account'), { target: { value: 'UPSTOX:other' } });
    expect(within(holdings).queryByText('Groww · main')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Open Positions' }));
    expect(screen.getByLabelText('Current URL')).toHaveTextContent('/portfolio?tab=positions');
    expect(fetch).toHaveBeenCalledWith('/api/v1/portfolio/dashboard',
      expect.objectContaining({ headers: { 'X-Portfolio-Session': 'portfolio-test-session' } }));
  });

  it('changes history range through the URL and shows empty history', async () => {
    const fetch = mockFetch((path) => Response.json(path.includes('history') ? [] : dashboard));
    render(<MemoryRouter initialEntries={['/portfolio']}><PortfolioPage /><Location /></MemoryRouter>);
    unlock();
    expect(await screen.findByText('No valuations recorded for this range.')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '1W' }));
    expect(screen.getByLabelText('Current URL')).toHaveTextContent('/portfolio?range=1W');
    expect(await screen.findByText('No valuations recorded for this range.')).toBeVisible();
    expect(fetch).toHaveBeenCalledWith('/api/v1/portfolio/history?range=1W', expect.anything());
  });

  it('starts authorization for the selected INDmoney custody account', async () => {
    const url = 'https://mcp.indmoney.com/authorize?scope=portfolio%3Aread';
    const fetch = mockFetch((path) => Response.json(
      path.includes('/indmoney/connect') ? { url } : { ...dashboard, connections: [{
        provider: 'INDMONEY', label: 'INDmoney / INDstocks', accountId: 'INDMONEY:primary',
        custody: 'primary', refreshable: true, indmoneyUs: 'CONSENT_REQUIRED',
        scopes: [{ scope: 'US_EQUITIES', method: 'INDmoney consent', status: 'Authorization required',
          lastSuccess: null, lastAttempt: null }],
      }] },
    ));
    render(<MemoryRouter initialEntries={['/portfolio?tab=connections']}><PortfolioPage /></MemoryRouter>);
    unlock();
    fireEvent.click(await screen.findByRole('button', { name: 'Connect US stocks' }));
    expect(await screen.findByRole('link', { name: 'Continue on INDmoney' })).toHaveAttribute('href', url);
    expect(fetch).toHaveBeenCalledWith('/api/v1/portfolio/connections/indmoney/connect?account=INDMONEY%3Aprimary',
      expect.objectContaining({ method: 'POST', headers: { 'X-Portfolio-Session': 'portfolio-test-session' } }));
  });

  it('shows Groww cost basis without a quote and keeps signed positions and reported P&L in their own view', async () => {
    const groww: Holding = { ...base, price: null, value: null, unrealizedPnl: null,
      freshness: 'MISSING_PRICE', groww: { pledge: '2', dematLocked: '1', growwLocked: '1.5', repledge: '0.5',
        t1: '3', dematFree: '5', corporateActionAdditional: '1', activeDematTransfer: '0' } };
    const short: Position = {
      id: 'NSE:FNO:NIFTY26NOVFUT:NRML', instrumentId: 'NSE_FO|12345', contract: 'NIFTY26NOVFUT', account: 'Groww',
      segment: 'INDEX', type: 'FUTURE', expiry: null, side: 'Short', unit: 'UNITS', quantity: '-75', multiplier: '1',
      currency: 'INR', entry: '25481.25', mark: null, fx: null, margin: null, exposure: null, premium: null,
      marketValue: null, pnl: null, freshness: 'MISSING_PRICE', asOf: time, groww: { exchange: 'NSE', segment: 'FNO',
        product: 'NRML', isin: null, creditPrice: null, debitPrice: null, carryForwardCreditPrice: null,
        carryForwardDebitPrice: null, netCarryForwardPrice: null, realizedPnl: '-240' },
    };
    mockFetch(() => Response.json({
      ...dashboard, holdings: [groww, dashboard.holdings[1]], positions: [short], connections: [growwConnection],
    }));
    render(<MemoryRouter initialEntries={['/portfolio?tab=holdings']}><PortfolioPage /></MemoryRouter>);
    unlock();
    expect(await screen.findByText('1 of 2 account holdings priced · Partial market value')).toBeVisible();
    fireEvent.change(screen.getByLabelText('Filter by broker'), { target: { value: 'GROWW' } });
    const holdings = screen.getByRole('region', { name: 'Holdings table' });
    expect(within(holdings).getByText('₹25,000')).toBeVisible();
    expect(within(holdings).getByText('Price unavailable')).toBeVisible();
    expect(within(holdings).queryByText('NIFTY26NOVFUT')).not.toBeInTheDocument();
    fireEvent.click(within(holdings).getByRole('button', { name: 'RELIANCE details' }));
    expect(within(holdings).getByText('Groww locked')).toBeVisible();
    expect(screen.getByText(/Last synced ·/)).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Open Positions' }));
    const positions = screen.getByRole('region', { name: 'Open positions table' });
    expect(within(positions).getByText('−75 units')).toBeVisible();
    expect(within(positions).getByText('NSE · FNO · NRML')).toBeVisible();
    expect(within(positions).getByText('Realized · Groww')).toBeVisible();
  });

  it('distinguishes empty holdings from failed positions and avoids duplicate refresh requests', async () => {
    const connection: Connection = { ...growwConnection, scopes: [
      { ...growwConnection.scopes[0], status: 'Synced · empty' },
      { ...growwConnection.scopes[1], status: 'Sync failed', failure: 'NETWORK' },
    ] };
    const result = { succeeded: 1, failed: 1, inProgress: false };
    let complete: (response: Response) => void = () => undefined;
    const pending = new Promise<Response>((resolve) => { complete = resolve; });
    const fetch = mockFetch((path) => path.includes('/refresh') ? pending
      : Response.json({ ...dashboard, holdings: [], connections: [connection] }));
    render(<MemoryRouter initialEntries={['/portfolio?tab=holdings']}><PortfolioPage /></MemoryRouter>);
    unlock();
    expect(await screen.findByText('The synced holdings are empty.')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Connections' }));
    const coverage = screen.getByRole('region', { name: 'Groww coverage' });
    expect(within(coverage).getByText('Showing prior snapshot')).toBeVisible();
    expect(within(coverage).getByText('Groww could not be reached or returned a temporary error.')).toBeVisible();
    const refresh = screen.getByRole('button', { name: 'Refresh account' });
    fireEvent.click(refresh);
    fireEvent.click(refresh);
    expect(fetch.mock.calls.filter(([path]) => path.includes('/refresh'))).toHaveLength(1);
    await act(async () => complete(Response.json(result)));
    expect(await screen.findByText('Synced 1 data scope.')).toBeVisible();
  });

  it('shows how to check the subscription after Groww denies portfolio access', async () => {
    const connection: Connection = { ...growwConnection, scopes: [
      { ...growwConnection.scopes[0], status: 'Access or subscription required', failure: 'ACCESS' },
    ] };
    mockFetch(() => Response.json({
      ...dashboard, connections: [connection],
    }));
    render(<MemoryRouter initialEntries={['/portfolio?tab=connections']}><PortfolioPage /></MemoryRouter>);
    unlock();
    const coverage = await screen.findByRole('region', { name: 'Groww coverage' });
    expect(within(coverage).getByText('Groww denied access')).toBeVisible();
    expect(within(coverage).getByText(/active Trading API subscription/)).toBeVisible();
  });

  it('shows Groww key approval guidance and keeps account refresh available', async () => {
    const connection: Connection = { ...growwConnection, scopes: [
      { ...growwConnection.scopes[0], status: 'Groww authorization required', failure: 'AUTHORIZATION' },
    ] };
    mockFetch(() => Response.json({ ...dashboard, connections: [connection] }));
    render(<MemoryRouter initialEntries={['/portfolio?tab=connections']}><PortfolioPage /></MemoryRouter>);
    unlock();
    const coverage = await screen.findByRole('region', { name: 'Groww coverage' });
    expect(within(coverage).getByText('Groww authorization required')).toBeVisible();
    expect(within(coverage).getByText(/approve the key in Groww Cloud/)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Refresh account' })).toBeEnabled();
  });

  it('keeps fractional and large decimal values exact before display rounding', () => {
    expect(addDecimals(['9007199254740993.02', '0.125'])).toBe('9007199254740993.145');
    expect(amount('9007199254740993.145', 'INR')).toBe('₹9,00,71,99,25,47,40,993.15');
    expect(amount('0.00000000000005')).toBe('0.00000000000005');
    expect(divideDecimal('9007199254740993.145', '3', 8)).toBe('3002399751580331.04833333');
  });
});
