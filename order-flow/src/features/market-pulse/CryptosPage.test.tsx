import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { NiftyCandle } from './indicators/niftyCandles';
import { createPivotCalculator } from './indicators/pivots';
import { spotPivotPeriods } from './indicators/spotPivots';
import { MarketPulseRoutes } from './MarketPulseRoutes';

vi.mock('@/components/market-pulse/NiftyCandlestickChart', () => ({
  NiftyCandlestickChart: ({ label, candles }: { label: string; candles: NiftyCandle[] }) =>
    <output aria-label={`${label} plot`}>
      {candles.map(({ start, close, volume, session }) => `${start}/${close}/${volume}/${session}`).join(' ')}
    </output>,
}));

const endpoint = '/api/v1/market/spot';
const sat = '2026-12-05T23:45:00Z';
const sun = '2026-12-06T00:00:00Z';
const markets = [
  { pair: 'I-BTC_INR', asset: 'BTC', quoteCurrency: 'INR', tracked: true, history: true, primary: true },
  { pair: 'B-BTC_USDT', asset: 'BTC', quoteCurrency: 'USDT', tracked: true, history: true },
  { pair: 'I-ETH_INR', asset: 'ETH', quoteCurrency: 'INR', tracked: true, history: true, pricePrecision: 1 },
  { pair: 'I-SOL_INR', asset: 'SOL', quoteCurrency: 'INR', tracked: true, history: false, candleIntervals: ['15m'] },
];

function candle(pair: string, close: number, openTime: string, interval = '15m') {
  return { pair, close, openTime, interval, open: close, high: close + 1, low: close - 1, completed: true, volume: 18 };
}

class SpotStream extends EventTarget {
  static instances: SpotStream[] = [];
  close = vi.fn();
  constructor(readonly url: string) {
    super();
    SpotStream.instances.push(this);
  }
  emit(event: string, snapshot: unknown) {
    this.dispatchEvent(new MessageEvent(event, { data: JSON.stringify(snapshot) }));
  }
  static latest(url: string) {
    return this.instances.filter((stream) => stream.url === url).at(-1)!;
  }
}

function open() {
  return render(<MemoryRouter initialEntries={['/cryptos']}><MarketPulseRoutes /></MemoryRouter>);
}

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
  SpotStream.instances = [];
});

describe('Cryptos route', () => {
  it('selects the provider pair in every control and drops stale history and live events', async () => {
    vi.stubGlobal('EventSource', SpotStream);
    const btc = markets[1].pair;
    const eth = markets[2].pair;
    let btcRequests = 0;
    let finishLate: ((response: Response) => void) | undefined;
    let lateSignal: AbortSignal | undefined;
    const fetch = vi.fn(async (path: string, options?: RequestInit) => {
      if (path === endpoint) return Response.json(markets);
      if (path.includes('/coins/markets?')) return Response.json([{ id: 'bitcoin', market_cap: 2e12 }]);
      const request = new URL(path, 'http://localhost');
      if (path.startsWith(endpoint) && request.searchParams.get('limit') === '350') {
        const pair = request.pathname.split('/').at(-2)!;
        const interval = request.searchParams.get('interval')!;
        if (pair === btc && ++btcRequests === 2) {
          lateSignal = options?.signal ?? undefined;
          return new Promise<Response>((resolve) => { finishLate = resolve; });
        }
        if (pair === btc) return Response.json([candle(btc, 51, sun, interval), candle(btc, 50, sat, interval)]);
        if (pair === eth) return Response.json([candle(eth, 201, sun, interval), candle(btc, 51, sat, interval)]);
      }
      return Response.json([]);
    });
    vi.stubGlobal('fetch', fetch);

    const page = open();
    const selector = await screen.findByRole('button', { name: 'Chart instrument' });
    expect(screen.getByRole('link', { name: 'Cryptos' })).toHaveAttribute('aria-current', 'page');
    expect(selector).toHaveValue(`coindcx-${btc}`);
    const watchlist = within(screen.getByRole('table', { name: 'Crypto Watchlist' }));
    const table = within(screen.getByRole('table', { name: 'Crypto Markets' }));
    expect(watchlist.getByRole('button', { name: 'Show BTC/USDT chart' })).toHaveAttribute('aria-pressed', 'true');
    expect(table.getByRole('button', { name: 'Show BTC/USDT chart' })).toHaveAttribute('aria-pressed', 'true');
    expect(await screen.findByLabelText('BTC/USDT plot')).toHaveTextContent(
      `${Date.parse(sat)}/50/18/2026-12-05 ${Date.parse(sun)}/51/18/2026-12-06`);

    const timestamp = new Date().toISOString();
    act(() => SpotStream.latest(`${endpoint}/stream`).emit('quote', {
      pair: eth, symbol: 'ETHINR', quoteCurrency: 'INR', connected: true, freshnessMs: 90_000, revision: 1,
      quote: { lastPrice: 201.34, priceTimestamp: timestamp, receivedAt: timestamp, source: 'SOCKET',
        change24h: 2, volume24h: 1000, statisticsTimestamp: timestamp },
    }));
    expect(within(screen.getByRole('region', { name: 'Ethereum' })).getByText('₹201.3')).toBeVisible();
    expect(table.getByText('1K INR')).toBeVisible();
    expect(table.getByText('$2T')).toBeVisible();

    const btcStream = SpotStream.latest(`${endpoint}/${btc}/stream`);
    fireEvent.click(watchlist.getByRole('button', { name: 'Show ETH/INR chart' }));
    expect(selector).toHaveValue(`coindcx-${eth}`);
    expect(btcStream.close).toHaveBeenCalledOnce();
    expect(screen.queryByLabelText('BTC/USDT plot')).not.toBeInTheDocument();
    expect(await screen.findByLabelText('ETH/INR plot')).toHaveTextContent('/201/18/');

    fireEvent.click(selector);
    fireEvent.click(screen.getByRole('option', { name: /BTC\/USDT/ }));
    await waitFor(() => expect(finishLate).toBeDefined());
    expect(screen.queryByLabelText('ETH/INR plot')).not.toBeInTheDocument();
    fireEvent.click(table.getByRole('button', { name: 'Show ETH/INR chart' }));
    expect(lateSignal?.aborted).toBe(true);
    const ethStream = SpotStream.latest(`${endpoint}/${eth}/stream`);
    await act(async () => {
      finishLate?.(Response.json([candle(btc, 999, sun)]));
      btcStream.emit('candle', candle(btc, 997, sun));
      ethStream.emit('candle', candle(eth, 998, sun, '1m'));
      ethStream.emit('candle', candle(eth, 202, '2026-12-06T00:15:00Z'));
    });
    const plot = screen.getByLabelText('ETH/INR plot');
    expect(plot).toHaveTextContent('/202/18/');
    expect(plot).not.toHaveTextContent(/\/99[789]\//);
    expect(watchlist.getByRole('button', { name: 'Show ETH/INR chart' })).toHaveAttribute('aria-pressed', 'true');
    expect(table.getByRole('button', { name: 'Show ETH/INR chart' })).toHaveAttribute('aria-pressed', 'true');

    fireEvent.change(screen.getByRole('combobox', { name: 'Chart timeframe' }), { target: { value: '1h' } });
    expect(ethStream.close).toHaveBeenCalledOnce();
    await screen.findByLabelText('ETH/INR plot');
    page.unmount();
    open();
    expect(await screen.findByRole('button', { name: 'Chart instrument' })).toHaveValue(`coindcx-${eth}`);
    expect(screen.getByRole('combobox', { name: 'Chart timeframe' })).toHaveValue('1h');
  });

  it('uses provider coverage and keeps empty and failed histories distinct', async () => {
    vi.stubGlobal('EventSource', SpotStream);
    vi.stubGlobal('fetch', vi.fn(async (path: string) => {
      if (path === endpoint) return Response.json([markets[0], markets[3]]);
      if (path.includes('I-BTC_INR/history') && path.includes('limit=350')) return Response.json(null, { status: 503 });
      return Response.json([]);
    }));
    open();
    expect(await screen.findByRole('button', { name: 'Chart instrument' })).toHaveValue('coindcx-I-BTC_INR');
    const failed = await screen.findByRole('region', { name: 'BTC/INR' });
    expect(await within(failed).findByText('Could not load chart history for BTC/INR.')).toBeVisible();
    expect(within(failed).getByRole('button', { name: 'Retry' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Show Solana chart' }));
    expect(await screen.findByText('Chart history unavailable for SOL/INR.')).toBeVisible();
    expect(within(screen.getByRole('combobox', { name: 'Chart timeframe' })).getAllByRole('option')).toHaveLength(1);
    expect(SpotStream.instances.some(({ url }) => url.includes('I-SOL_INR/stream'))).toBe(false);
  });
});

it('uses completed weekend UTC candles for pivots and leaves missing periods blank', () => {
  const bars = ['2026-12-05', '2026-12-06', '2026-12-08'].map((date, index) => ({
    start: Date.parse(`${date}T00:00:00Z`), open: 10, high: 15 + index, low: 7, close: 11, completed: true,
  }));
  const sets = createPivotCalculator()(spotPivotPeriods(bars, bars[2].start, 'Daily'), 4);
  expect(sets.find(({ date }) => date === '2026-12-07')?.source).toBe('2026-12-06');
  expect(sets.find(({ date }) => date === '2026-12-07')?.values?.P).toBeCloseTo(34 / 3);
  expect(sets.find(({ date }) => date === '2026-12-08')?.values).toBeUndefined();
});
