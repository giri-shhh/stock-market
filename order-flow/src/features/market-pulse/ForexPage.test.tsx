import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { MarketPulseRoutes } from './MarketPulseRoutes';
import type { NiftyCandle } from './indicators/niftyCandles';

vi.mock('@/components/market-pulse/NiftyCandlestickChart', () => ({
  NiftyCandlestickChart: ({ label, instrument, candles, formatPrice, unavailable, sessionGaps }: {
    label: string; instrument: string; candles: NiftyCandle[]; formatPrice: (price: number) => string;
    unavailable: Record<string, string>; sessionGaps: boolean;
  }) => <output aria-label={`${label} plot`} data-instrument={instrument} data-volume={unavailable.volume}
    data-gaps={sessionGaps}>{candles.map(({ close }) => formatPrice(close)).join(' ')}</output>,
}));

const api = '/api/v1/market/forex';
const start = Date.parse('2026-11-30T00:00:00Z');
const iso = (value: number) => new Date(value).toISOString();
const bar = (value: number, time = start) => ({ start: iso(time), end: iso(time + 900_000), session: iso(time).slice(0, 10),
  open: value, high: value + .1, low: value - .1, close: value, volume: null });
const row = (instrumentId: string, value: number, precision: number, bid?: number) => {
  const [base, currency] = instrumentId.split('/');
  return { id: `${base}-${currency}`.toLowerCase(), instrumentId, base, currency, precision, status: 'Latest',
    quote: { value, timestamp: iso(start), changePercent: .42, bid, low: value - 1, high: value + 1 } };
};
const inr = row('USD/INR', 87.12567, 4);
const eur = row('EUR/USD', 1.18234, 4);
const jpy = row('USD/JPY', 149.126, 2, 149.11);
const open = () => render(<MemoryRouter initialEntries={['/forex']}><MarketPulseRoutes /></MemoryRouter>);
const selector = () => screen.findByRole('button', { name: 'Chart instrument' });

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('uses the shared chart and keeps selection, provider data and format in sync during rapid switching', async () => {
  vi.spyOn(Date, 'now').mockReturnValue(start + 7 * 86_400_000);
  let late: ((response: Response) => void) | undefined;
  let pending: AbortSignal | null | undefined;
  vi.stubGlobal('fetch', vi.fn(async (path: string, options?: RequestInit) => {
    const url = new URL(path, 'http://localhost');
    if (url.pathname === api) return Response.json([inr, eur, jpy]);
    const pair = [inr, eur, jpy].find(({ id }) => url.pathname === `${api}/${id}/candles`);
    if (!pair) return Response.json([]);
    const interval = url.searchParams.get('interval');
    if (pair === eur && interval === 'M15') {
      pending = options?.signal;
      return new Promise<Response>((resolve) => { late = resolve; });
    }
    const candles = interval === 'D1' ? [bar(pair.quote.value, start - 3 * 86_400_000), bar(pair.quote.value)] : [bar(pair.quote.value)];
    return Response.json({ id: pair.id, instrumentId: pair.instrumentId, interval, candles });
  }));

  const page = open();
  expect(screen.getByRole('link', { name: 'Forex' })).toHaveAttribute('aria-current', 'page');
  const symbol = await selector();
  expect(symbol).toHaveValue('usd-inr');
  expect(await screen.findByLabelText('USD/INR plot')).toHaveTextContent('₹87.1257');
  const watchlist = within(screen.getByRole('table', { name: 'Forex Watchlist' }));
  const table = within(screen.getByRole('table', { name: 'Forex Markets' }));
  fireEvent.click(watchlist.getByRole('button', { name: 'EUR/USD' }));
  expect(symbol).toHaveValue('eur-usd');
  await waitFor(() => expect(late).toBeDefined());

  fireEvent.click(screen.getByRole('button', { name: 'Show USD/JPY chart' }));
  expect(pending?.aborted).toBe(true);
  expect(symbol).toHaveValue('usd-jpy');
  const plot = await screen.findByLabelText('USD/JPY plot');
  expect(plot).toHaveTextContent('¥149.13');
  expect(plot).toHaveAttribute('data-instrument', 'Twelve Data:USD/JPY');
  expect(plot).toHaveAttribute('data-volume', 'Traded volume unavailable.');
  expect(plot).toHaveAttribute('data-gaps', 'true');
  await act(async () => late?.(Response.json({ id: eur.id, instrumentId: eur.instrumentId, interval: 'M15', candles: [bar(9)] })));
  expect(screen.queryByLabelText('EUR/USD plot')).toBeNull();
  expect(screen.getByRole('button', { name: 'Show USD/JPY chart' })).toHaveAttribute('aria-pressed', 'true');
  expect(watchlist.getByRole('button', { name: 'USD/JPY' })).toHaveAttribute('aria-pressed', 'true');
  const jpyCells = within(table.getByRole('button', { name: 'USD/JPY' }).closest('tr')!).getAllByRole('cell');
  expect(jpyCells[0]).toHaveTextContent('¥149.11');
  expect(jpyCells[1]).toHaveTextContent('—');
  expect(jpyCells[2]).toHaveTextContent('+0.42%');
  expect(jpyCells[3]).toHaveTextContent('¥148.13 – ¥150.13');
  expect(table.getByRole('img', { name: 'USD/JPY seven-day trend' })).toBeVisible();
  fireEvent.click(screen.getByRole('radio', { name: 'INR pairs' }));
  expect(symbol).toHaveValue('usd-jpy');
  expect(table.queryByRole('button', { name: 'USD/JPY' })).toBeNull();
  expect(watchlist.queryByRole('button', { name: 'EUR/USD' })).toBeNull();
  fireEvent.click(table.getByRole('button', { name: 'USD/INR' }));
  expect(symbol).toHaveValue('usd-inr');
  fireEvent.click(screen.getByRole('radio', { name: 'Majors' }));
  expect(symbol).toHaveValue('usd-inr');
  expect(table.queryByRole('button', { name: 'USD/INR' })).toBeNull();
  fireEvent.click(symbol);
  fireEvent.click(screen.getByRole('option', { name: /USD\/JPY/ }));
  expect(watchlist.getByRole('button', { name: 'USD/JPY' })).toHaveAttribute('aria-pressed', 'true');
  page.unmount();
  open();
  expect(await selector()).toHaveValue('usd-inr');
});

it('labels a timestamped reference rate and releases its stream when switching to spot', async () => {
  vi.spyOn(Date, 'now').mockReturnValue(start + 3000);
  const close = vi.fn();
  vi.stubGlobal('EventSource', class extends EventTarget { close = close; });
  const request = vi.fn(async (path: string) => {
    if (path === api) return Response.json([eur]);
    if (path === '/api/v1/market/upstox') return Response.json({ revision: 1, connection: 'CONNECTED', freshnessMs: 180000,
      quotes: [{ id: 'usd-inr', provider: 'Upstox', instrumentKey: 'GLOBAL_INDICATOR|USDINR', unit: 'INR',
        value: inr.quote.value, timestamp: start, sessionChangePercent: .42, delivery: 'STREAM' }] });
    return Response.json([]);
  });
  vi.stubGlobal('fetch', request);
  open();
  await screen.findByRole('button', { name: 'Show USD/INR chart' });
  expect(await selector()).toHaveValue('usd-inr');
  expect(screen.getByText('Spot candles unavailable for this reference rate.')).toBeVisible();
  const time = screen.getAllByText(/Reference rate/).flatMap((element) => Array.from(element.querySelectorAll('time')))[0];
  expect(time).toHaveAttribute('datetime', iso(start));
  expect(screen.getByRole('combobox', { name: 'Chart timeframe' })).toBeDisabled();
  const markets = within(screen.getByRole('table', { name: 'Forex Markets' }));
  const cells = within(markets.getByRole('button', { name: 'USD/INR' }).closest('tr')!).getAllByRole('cell');
  for (const index of [0, 1, 3, 4]) expect(cells[index]).toHaveTextContent('—');
  expect(request.mock.calls.some(([path]) => path.includes('usd-inr/candles'))).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: 'Show EUR/USD chart' }));
  expect(close).toHaveBeenCalledOnce();
  expect(await selector()).toHaveValue('eur-usd');
});
