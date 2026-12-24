import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import type { NiftyCandle } from './indicators/niftyCandles';
import { MarketPulseRoutes } from './MarketPulseRoutes';
import { mcxCandles } from './mcxDataService';

vi.mock('@/components/market-pulse/NiftyCandlestickChart', () => ({
  NiftyCandlestickChart: ({ label, instrument, candles, minMove }: {
    label: string; instrument: string; candles: NiftyCandle[]; minMove?: number;
  }) => <output aria-label={`${label} plot`} data-instrument={instrument} data-tick={minMove}>
    {candles.map(({ close, volume }) => `${close}/${volume}`).join(' ')}
  </output>,
}));

const api = '/api/v1/market/upstox/mcx';
const time = (day: string, clock: string) => Date.parse(`${day}T${clock}:00+05:30`);
const session = '2026-12-08';
const start = time(session, '09:00');
const observedAt = time(session, '09:31');
const contract = (token: number, product: string, expiry: string, frontMonth: boolean, tickSize = 1) => ({
  instrumentKey: `MCX_FO|${token}`, product, expiry, symbol: `${product.toUpperCase()} FUT ${expiry}`,
  frontMonth, tickSize, unit: product === 'crude-oil' ? 'INR/bbl' : 'INR/10 g',
});
const gold = contract(11, 'gold', '2027-02-05', true);
const crude = contract(22, 'crude-oil', '2026-12-18', true, .05);
const nextGold = contract(33, 'gold', '2027-04-05', false);
const bar = (close: number, time = start, volume: number | null = 30) =>
  ({ start: time, open: close, high: close + 1, low: close - 1, close, volume });
const history = (contract: object, candles: ReturnType<typeof bar>[]) => ({
  ...contract, candles, observedAt, sessions: { [session]: [{ start, end: time(session, '23:30') }] },
});
const quote = (contract: object, value: number, volume: number | null, openInterest: number | null) =>
  ({ ...contract, value, timestamp: observedAt - 10, observedAt, changePercent: 1.25, volume, openInterest });

class McxStream extends EventTarget {
  static instances: McxStream[] = [];
  close = vi.fn();
  constructor(readonly url: string) {
    super();
    McxStream.instances.push(this);
  }
  emit(data: unknown) {
    this.dispatchEvent(new MessageEvent('mcx-update', { data: JSON.stringify(data) }));
  }
  static current(instrumentKey: string) {
    return this.instances.filter(({ url }) => url.startsWith(api)
      && new URL(url, 'http://localhost').searchParams.get('instrumentKey') === instrumentKey).at(-1)!;
  }
}

const open = () => render(<MemoryRouter initialEntries={['/commodities']}><MarketPulseRoutes /></MemoryRouter>);

afterEach(() => {
  cleanup();
  localStorage.clear();
  McxStream.instances = [];
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('uses one exact contract across the chart, watchlist, cards, live feed and futures table', async () => {
  vi.spyOn(Date, 'now').mockReturnValue(observedAt + 5_000);
  vi.stubGlobal('EventSource', McxStream);
  let firstGoldLoads = 0;
  let lateSignal: AbortSignal | null | undefined;
  let finishLate: ((response: Response) => void) | undefined;
  vi.stubGlobal('fetch', vi.fn(async (path: string, options?: RequestInit) => {
    const url = new URL(path, 'http://localhost');
    if (url.pathname === `${api}/contracts`) return Response.json([crude, gold, nextGold]);
    if (url.pathname === `${api}/quotes`) return Response.json({ marketState: 'OPEN',
      quotes: [quote(gold, 88001, 1400, 28000), quote(crude, 6170.05, 0, null), quote(nextGold, 90333, null, 1500)] });
    if (url.pathname === `${api}/history`) {
      const picked = [gold, crude, nextGold].find((value) => value.instrumentKey === url.searchParams.get('instrumentKey'))!;
      expect(url.searchParams.get('expiry')).toBe(picked.expiry);
      if (url.searchParams.get('range') === 'week') {
        return Response.json(history(picked, [bar(101, start - 86_400_000), bar(102)]));
      }
      if (picked === gold && ++firstGoldLoads === 2) {
        lateSignal = options?.signal;
        return new Promise<Response>((resolve) => { finishLate = resolve; });
      }
      return Response.json(history(picked, [bar(picked === gold ? 88000 : picked === crude ? 6170 : 90300)]));
    }
    return Response.json([]);
  }));

  const page = open();
  expect(screen.getByRole('link', { name: 'Commodities' })).toHaveAttribute('aria-current', 'page');
  const selector = await screen.findByRole('button', { name: 'Chart instrument' });
  const toolbar = within(selector.closest<HTMLElement>('.mp-nifty-controls')!);
  expect(toolbar.getAllByRole('button')).toEqual([
    selector, toolbar.getByRole('button', { name: 'Orders' }), toolbar.getByRole('button', { name: 'Indicators' }), toolbar.getByRole('button', { name: 'Layout' }),
    toolbar.getByRole('button', { name: 'Fit chart' }), toolbar.getByRole('button', { name: 'Fullscreen chart' }),
  ]);
  const timeframe = screen.getByRole('combobox', { name: 'Chart timeframe' });
  expect(timeframe).toHaveValue('15m');
  expect(selector).toHaveValue('mcx-11:2027-02-05');
  expect(within(screen.getByRole('region', { name: 'Gold Futures' })).getByText('5 Feb 2027')).toBeVisible();
  expect(await screen.findByLabelText('Gold Futures plot')).toHaveTextContent('88000/30');
  const goldStream = McxStream.current(gold.instrumentKey);
  expect(new URL(goldStream.url, 'http://localhost').searchParams.get('expiry')).toBe(gold.expiry);

  fireEvent.click(screen.getByRole('button', { name: 'Show Crude Oil chart' }));
  expect(goldStream.close).toHaveBeenCalledOnce();
  expect(selector).toHaveValue('mcx-22:2026-12-18');
  expect(await screen.findByLabelText('Crude Oil Futures plot')).toHaveAttribute('data-tick', '0.05');
  expect(screen.getByLabelText('Crude Oil Futures plot')).toHaveTextContent('6170/30');
  const crudePanel = within(screen.getByRole('region', { name: 'Crude Oil Futures' }));
  expect(crudePanel.getByText('18 Dec 2026')).toBeVisible();
  expect(crudePanel.getByText('₹6,170.05/bbl')).toBeVisible();
  const watchlist = within(screen.getByRole('table', { name: 'Commodity Watchlist' }));
  fireEvent.click(watchlist.getByRole('button', { name: 'Show Gold futures expiring 5 Feb 2027' }));
  await waitFor(() => expect(finishLate).toBeDefined());

  const table = within(screen.getByRole('table', { name: 'Commodity Futures' }));
  fireEvent.click(table.getByRole('button', { name: 'Show Gold futures expiring 5 Apr 2027' }));
  expect(lateSignal?.aborted).toBe(true);
  expect(selector).toHaveValue('mcx-33:2027-04-05');
  expect(await screen.findByLabelText('Gold Futures plot')).toHaveAttribute('data-instrument', 'mcx-33:2027-04-05');
  const live = McxStream.current(nextGold.instrumentKey);
  await act(async () => {
    finishLate?.(Response.json(history(gold, [bar(99991)])));
    goldStream.emit({ ...gold, observedAt, minute: [bar(99992)] });
    live.emit({ ...nextGold, expiry: gold.expiry, observedAt, minute: [bar(99993)] });
    live.emit({ ...nextGold, observedAt: observedAt + 2000, streaming: true, marketState: 'OPEN',
      quote: { ...quote(nextGold, 90375, null, 1400), timestamp: observedAt + 500, observedAt: observedAt + 2000 },
      minute: [bar(90375, start + 30 * 60_000, null)] });
  });
  const plot = screen.getByLabelText('Gold Futures plot');
  expect(plot).toHaveTextContent('90300/30 90375/null');
  expect(plot).not.toHaveTextContent('9999');
  expect(within(screen.getByRole('region', { name: 'Gold Futures' })).getByText('₹90,375/10 g')).toBeVisible();
  expect(await table.findByRole('img', { name: 'GOLD FUT 2027-04-05 seven-day price trend' })).toBeVisible();
  const cells = within(table.getByRole('button', { name: 'Show Gold futures expiring 5 Apr 2027' }).closest('tr')!).getAllByRole('cell');
  expect(cells[3]).toHaveTextContent('—');
  expect(cells[4]).toHaveTextContent('1.4K');

  fireEvent.click(selector);
  fireEvent.click(screen.getByRole('option', { name: /Gold .*5 Feb 2027/ }));
  expect(live.close).toHaveBeenCalledOnce();
  expect(await screen.findByLabelText('Gold Futures plot')).toHaveTextContent('88000/30');
  fireEvent.change(timeframe, { target: { value: '1h' } });
  page.unmount();
  open();
  expect(await screen.findByRole('button', { name: 'Chart instrument' })).toHaveValue('mcx-11:2027-02-05');
  expect(screen.getByRole('combobox', { name: 'Chart timeframe' })).toHaveValue('1h');
});

it('does not aggregate across a closed morning, holiday, or another trading session', () => {
  const holiday = '2026-12-07';
  const window = (day: string, start: string, end: string) => ({ start: time(day, start), end: time(day, end) });
  const morning = window(session, '09:00', '11:00');
  const evening = window(session, '17:05', '23:30');
  const earlier = window('2026-12-04', '09:00', '23:30');
  const candles = mcxCandles({
    partial: false, observedAt: time(session, '22:00'), sessions: { [holiday]: [], [session]: [morning, evening], '2026-12-04': [earlier] },
    candles: [bar(100, time('2026-12-04', '23:24')), bar(999, time(holiday, '17:06')),
      bar(101, time(session, '10:49')), bar(999, time(session, '12:30')), bar(102, time(session, '17:14'))],
  }, undefined, '1h');
  expect(candles.map(({ start, close, marketSessionOpen }) => [start, close, marketSessionOpen])).toEqual([
    [time('2026-12-04', '23:00'), 100, earlier.start], [time(session, '10:00'), 101, morning.start],
    [time(session, '17:05'), 102, evening.start],
  ]);
});

it('keeps the exact expiry visible through a failed history request and an empty retry', async () => {
  vi.stubGlobal('EventSource', McxStream);
  let historyReads = 0;
  vi.stubGlobal('fetch', vi.fn(async (path: string) => {
    const url = new URL(path, 'http://localhost');
    if (url.pathname === `${api}/contracts`) return Response.json([gold]);
    if (url.pathname === `${api}/quotes`) return Response.json({ marketState: 'CLOSED', quotes: [] });
    if (url.pathname === `${api}/history`) {
      if (url.searchParams.get('range') === 'minute' && ++historyReads === 1) return new Response(null, { status: 503 });
      return Response.json(history(gold, []));
    }
    return Response.json([]);
  }));
  open();
  const chart = within(await screen.findByRole('region', { name: 'Gold Futures' }));
  expect(await chart.findByText('Could not load chart history for Gold Futures.')).toBeVisible();
  expect(chart.getByText('5 Feb 2027')).toBeVisible();
  fireEvent.click(chart.getByRole('button', { name: 'Retry' }));
  expect(await chart.findByText('Chart history unavailable for Gold Futures.')).toBeVisible();
  const table = within(screen.getByRole('table', { name: 'Commodity Futures' }));
  expect(table.getAllByText('—')).toHaveLength(5);
  expect(screen.queryByLabelText('Gold Futures plot')).not.toBeInTheDocument();
});
