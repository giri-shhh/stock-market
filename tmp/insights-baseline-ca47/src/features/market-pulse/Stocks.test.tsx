import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MarketLayout } from '@/components/chrome/ViewNavigation';
import { Stocks } from './Stocks';
import { equityBars, sessionVwap, stockBookStatus, stockQuoteStatus } from './stockDataService';
import type { UpstoxHistory, UpstoxSnapshot } from './upstoxDataService';

vi.mock('@/components/market-pulse/NiftyCandlestickChart', () => ({
  NiftyCandlestickChart: ({ label, timeframe, candles }: {
    label: string; timeframe: string; candles: { close: number; volume?: number }[];
  }) => <output aria-label={label + ' ' + timeframe + ' plot'}>
    {candles.map(({ close, volume }) => close + '/' + (volume ?? '-')).join(',')}
  </output>,
}));

const session = '2026-11-26';
const open = Date.parse(session + 'T09:15:00+05:30');
const quote = {
  id: 'reliance', provider: 'Upstox', instrumentKey: 'NSE_EQ|INE002A01018', unit: 'INR',
  value: 1373.9, previousClose: 1351, timestamp: open + 60_000, session,
  sessionChange: 22.9, sessionChangePercent: 1.7, marketState: 'OPEN', delivery: 'STREAM',
} as const;
const listings = [
  { id: 'nse-reliance', quoteId: 'reliance', symbol: 'RELIANCE', name: 'Reliance Industries',
    exchange: 'NSE', status: 'SUPPORTED', derivatives: true },
  { id: 'nse-cash', quoteId: 'cash', symbol: 'CASH', name: 'Cash Equity',
    exchange: 'NSE', status: 'SUPPORTED', derivatives: false },
  { id: 'bse-cash-bse', quoteId: 'cash-bse', symbol: 'CASH', name: 'Cash Equity',
    exchange: 'BSE', status: 'UNSUPPORTED', derivatives: false },
];

class FixtureStream extends EventTarget {
  static instances: FixtureStream[] = [];
  onopen = () => {};
  onerror = () => {};
  close = vi.fn();
  constructor(readonly url: string) {
    super();
    FixtureStream.instances.push(this);
  }
  emit(name: string, value: unknown) {
    this.dispatchEvent(new MessageEvent(name, { data: JSON.stringify(value) }));
  }
}

function fixtureRoute(initialEntry: string) {
  function CurrentRoute() {
    const { pathname, search } = useLocation();
    return <output data-testid="route">{pathname + search}</output>;
  }
  return render(<MemoryRouter initialEntries={[initialEntry]}>
    <CurrentRoute />
    <Routes><Route element={<MarketLayout />}><Route path="/stocks/:stockId?" element={<Stocks />} /></Route></Routes>
  </MemoryRouter>);
}

const json = (data: unknown) => new Response(JSON.stringify(data), { headers: { 'Content-Type': 'application/json' } });
function candle(index: number, close: number, volume: number | null = 100) {
  return { start: open + index * 60_000, open: close, high: close + 2, low: close - 2, close, volume,
    provisional: false, revision: index + 1 };
}

beforeEach(() => vi.clearAllMocks());
afterEach(() => {
  FixtureStream.instances = [];
  vi.unstubAllGlobals();
});

describe('Stock Detail', () => {
  it('shows the NSE closing date when market cap is the only fundamental', async () => {
    vi.stubGlobal('EventSource', FixtureStream);
    vi.stubGlobal('fetch', vi.fn(async (path: string) => json(path.endsWith('/stocks') ? listings
      : path.endsWith('/fundamentals') ? [{ label: 'Market cap', value: '₹1,234.57 Cr', period: '25 Nov 2026', fetchedAt: open }] : [])));
    fixtureRoute('/stocks/nse-reliance');
    expect(await screen.findByText('NSE close · 25 Nov 2026')).toBeVisible();
    expect(screen.getByText('₹1,234.57 Cr')).toBeVisible();
    expect(screen.queryByText(/Upstox key ratios/)).toBeNull();
  });

  it('shares the stock stream with the dashboard chart and keeps its timeframe in the URL', async () => {
    vi.stubGlobal('EventSource', FixtureStream);
    const history = { instrumentId: 'reliance', session, interval: '1m', candles: [candle(0, 100), candle(1, 105)] };
    vi.stubGlobal('fetch', vi.fn(async (path: string) => {
      if (path.endsWith('/stocks')) return json(listings);
      if (path.endsWith('/minute')) return json(history);
      if (path.endsWith('/daily')) return json([{ ...candle(0, 92), start: open - 86_400_000 }, candle(0, 109)]);
      if (path.endsWith('/quote')) return json({ connection: 'CONNECTED', revision: 2, freshnessMs: 90_000,
        quotes: [{ ...quote, marketState: 'CLOSED' }] });
      return json([]);
    }));
    fixtureRoute('/stocks/nse-reliance?interval=1m');
    const plot = await screen.findByLabelText('RELIANCE 1m plot');
    expect(plot).toHaveTextContent('100/100,105/100');
    expect(screen.getByRole('button', { name: 'Indicators' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Fullscreen chart' })).toBeEnabled();
    expect(FixtureStream.instances.filter(({ url }) => url.endsWith('/nse-reliance/stream'))).toHaveLength(1);
    const stream = FixtureStream.instances.find(({ url }) => url.endsWith('/nse-reliance/stream'));
    act(() => stream?.emit('candles', { ...history, candles: [{ ...candle(1, 107, 120), revision: 3 }] }));
    expect(plot).toHaveTextContent('100/100,107/120');
    fireEvent.change(screen.getByLabelText('Chart timeframe'), { target: { value: '1D' } });
    await waitFor(() => expect(screen.getByLabelText('RELIANCE 1D plot')).toHaveTextContent('92/100,109/100'));
    expect(screen.getByTestId('route')).toHaveTextContent('/stocks/nse-reliance?interval=1D');
  });

  it('reports unsupported and unknown listing IDs separately', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json(listings)));
    const unsupported = fixtureRoute('/stocks/bse-cash-bse');
    expect(await screen.findByText(/unsupported by the Upstox equity catalog/i)).toBeVisible();
    unsupported.unmount();
    fixtureRoute('/stocks/bse-reliance');
    expect(await screen.findByText(/outside the configured stock directory/i)).toBeVisible();
  });

  it('opens the existing detail route for a Nifty constituent outside the configured directory', async () => {
    const member = { id: 'nse-isin-ine123a01011', quoteId: 'isin-ine123a01011', symbol: 'MEMBER',
      name: 'Member Company', exchange: 'NSE', status: 'SUPPORTED', derivatives: false };
    vi.stubGlobal('fetch', vi.fn(async (path: string) => json(path.endsWith('/stocks') ? listings
      : path.endsWith('/listing') ? member : [])));
    fixtureRoute('/stocks/' + member.id);
    expect(await screen.findByRole('heading', { name: 'MEMBER', level: 1 })).toBeVisible();
    expect(screen.getByRole('combobox', { name: 'Switch stock' })).toHaveValue(member.id);
    await waitFor(() => expect(document.querySelector('.mp-stock-heading img'))
      .toHaveAttribute('src', '/stock-logos/INE123A01011.svg'));
  });

  it('keeps the switching flow listing-scoped across late REST and SSE data', async () => {
    vi.stubGlobal('EventSource', FixtureStream);
    let finishReliance: (response: Response) => void = () => {};
    const pending = new Promise<Response>((resolve) => { finishReliance = resolve; });
    const fetcher = vi.fn(async (path: string) => {
      if (path.endsWith('/stocks')) return json(listings);
      if (path.endsWith('/nse-reliance/minute')) return pending;
      if (path.endsWith('/nse-cash/minute')) return json({
        instrumentId: 'cash', session, interval: '1m', candles: [candle(0, 217)],
      });
      if (path.endsWith('/quote')) {
        const row = path.includes('nse-cash')
          ? { ...quote, id: 'cash', instrumentKey: 'NSE_EQ|INE000A00000', value: 218 }
          : quote;
        return json({ connection: 'CONNECTED', revision: 2, freshnessMs: 90_000, quotes: [row] });
      }
      if (path.endsWith('/nse-cash/depth')) return json({
        timestamp: open + 80_000, live: false, bids: [{ price: 217, quantity: 1000 }], asks: [{ price: 219, quantity: 500 }],
      });
      return json([]);
    });
    vi.stubGlobal('fetch', fetcher);
    fixtureRoute('/stocks/nse-reliance?tab=technicals&interval=1m');
    expect(await screen.findByRole('heading', { name: 'RELIANCE' })).toBeVisible();
    expect(screen.getByRole('link', { name: 'Technicals' })).toHaveAttribute('aria-current', 'page');
    const old = FixtureStream.instances.find((stream) => stream.url.endsWith('/nse-reliance/stream'));
    expect(old).toBeDefined();
    fireEvent.change(screen.getByLabelText('Switch stock'), { target: { value: 'nse-cash' } });

    expect(await screen.findByLabelText('CASH 1m plot')).toBeVisible();
    expect(screen.getByTestId('route')).toHaveTextContent('/stocks/nse-cash?tab=technicals&interval=1m');
    expect(within(screen.getByRole('navigation', { name: 'Market views' })).getByRole('link', { name: 'Stocks' }))
      .toHaveAttribute('aria-current', 'page');
    expect(screen.queryByRole('link', { name: 'F&O' })).toBeNull();
    expect(old?.close).toHaveBeenCalledOnce();

    await act(async () => {
      finishReliance(json({ instrumentId: 'reliance', session, interval: '1m', candles: [candle(0, 1499)] }));
      old?.emit('quotes', { connection: 'CONNECTED', revision: 20, freshnessMs: 90_000, quotes: [quote] });
      old?.emit('depth', { timestamp: open + 95_000, live: true, bids: [{ price: 1499, quantity: 7 }], asks: [] });
    });
    fireEvent.click(screen.getByRole('link', { name: 'Terminal' }));
    expect(await screen.findAllByText('\u20b9218.00')).toHaveLength(2);
    expect(await screen.findByRole('region', { name: 'CASH cash order book' })).toBeVisible();
    expect(await screen.findByText('Fundamentals unavailable.')).toBeVisible();
    expect(screen.queryByText(/1,499/)).toBeNull();
    expect(screen.queryByText('F&O snapshot')).toBeNull();
    expect(fetcher.mock.calls.some(([path]) => path.includes('/nse-cash/expiries') || path.includes('/nse-cash/futures'))).toBe(false);
  });

  it('aggregates real minute volume and estimates VWAP only with continuous session coverage', () => {
    const history: UpstoxHistory = { session, candles: [candle(0, 100, 100), candle(1, 110, 300), candle(5, 120, 200)] };
    const aggregated = equityBars(history, '5m');
    expect(aggregated.map(({ close, volume }) => [close, volume])).toEqual([[110, 400], [120, 200]]);
    expect(sessionVwap(history, aggregated, '5m')).toEqual([]);
    const complete = { ...history, candles: history.candles.slice(0, 2) };
    expect(sessionVwap(complete, equityBars(complete, '5m'), '5m')).toEqual([107.5]);
    expect(sessionVwap({ ...complete, candles: [candle(0, 100, null)] }, aggregated, '5m')).toEqual([]);
    const next = { ...complete, candles: [candle(0, 200, 100)] };
    expect(sessionVwap(next, equityBars(next, '1m'), '1m')).toEqual([200]);
  });

  it('keeps depth freshness independent of the last trade and handles stale and missing states', () => {
    const snapshot: UpstoxSnapshot = { revision: 1, connection: 'CONNECTED', freshnessMs: 90_000, quotes: [] };
    const now = open + 70_000;
    expect(stockQuoteStatus(snapshot, quote, now, false)).toBe('Live');
    expect(stockQuoteStatus(snapshot, { ...quote, marketState: 'PRE_OPEN', timestamp: open - 86_400_000 }, now, false)).toBe('Stale');
    expect(stockQuoteStatus(snapshot, { ...quote, marketState: 'CLOSED' }, now + 300_000, false)).toBe('Market closed');
    expect(stockQuoteStatus(snapshot, { ...quote, session: '2026-11-25' }, now, false)).toBe('Stale');
    expect(stockQuoteStatus(snapshot, undefined, now, false)).toBe('Unavailable');
    const book = { timestamp: now, live: true, bids: [{ price: 100, quantity: 500 }], asks: [] };
    expect(stockBookStatus(book, quote, now, false)).toBe('Live');
    expect(stockBookStatus(book, quote, now, true)).toBe('Reconnecting');
    expect(stockBookStatus(book, { ...quote, marketState: 'CLOSED' }, now + 60_000, false)).toBe('Stale');
    expect(stockBookStatus(undefined, quote, now, false)).toBe('Unavailable');
  });
});
