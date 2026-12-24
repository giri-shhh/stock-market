import { readFileSync } from 'node:fs';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { CrosshairMode, type ISeriesPrimitive, type IPrimitivePaneRenderer } from 'lightweight-charts';
import { MemoryRouter } from 'react-router-dom';
import type { ComponentProps } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { IndianStockHeatmap } from '@/components/market-pulse/IndianStockHeatmap';
import { MarketHeatmap } from '@/components/market-pulse/MarketLists';
import { newerBrentQuote, type BrentDataService, type BrentQuote } from './brentDataService';
import { defaultCryptoAssets, type CryptoDataService, type CryptoQuote } from './cryptoDataService';
import { createDashboardFixture } from './dashboardFixtures';
import { DeltaDerivatives } from './DeltaDerivatives';
import type { DeltaDataService, DeltaProduct, DeltaSnapshot } from './deltaDataService';
import { fallbackIndices, parseDirectory } from './indexDataService';
import { MarketPulsePage as Dashboard } from './MarketPulsePage';
import { marketNewsDataService } from './marketNewsDataService';
import type { DashboardSnapshot } from './marketTypes';
import { workspacePreference } from './chartWorkspace';
import { upstoxDataService, type UpstoxDataService, type UpstoxHandlers, type UpstoxHistory,
  type UpstoxQuote, type UpstoxSnapshot } from './upstoxDataService';
import { mergeUpstoxCandles, upstoxStatus } from './useUpstoxMarket';

const { chart, series, timeline, scale, priceScale } = vi.hoisted(() => {
  const series = { setData: vi.fn(), update: vi.fn(), applyOptions: vi.fn(), attachPrimitive: vi.fn(), detachPrimitive: vi.fn(),
    priceToCoordinate: vi.fn(), coordinateToPrice: vi.fn() };
  const scale = { fitContent: vi.fn(), getVisibleLogicalRange: vi.fn(), setVisibleLogicalRange: vi.fn(),
    subscribeVisibleLogicalRangeChange: vi.fn(), unsubscribeVisibleLogicalRangeChange: vi.fn(),
    coordinateToTime: vi.fn(), timeToCoordinate: vi.fn(), getVisibleRange: vi.fn(), setVisibleRange: vi.fn(),
    subscribeVisibleTimeRangeChange: vi.fn(), unsubscribeVisibleTimeRangeChange: vi.fn() };
  const priceScale = { applyOptions: vi.fn(), width: () => 0 };
  const timeline = { setData: vi.fn() };
  const chart = {
    addSeries: (_definition: unknown, options?: { visible?: boolean }) => options?.visible === false ? timeline : series,
    timeScale: () => scale, priceScale: () => priceScale,
    options: () => ({ crosshair: { mode: CrosshairMode.Magnet } }), paneSize: () => ({ width: 400, height: 200 }),
    applyOptions: vi.fn(), subscribeCrosshairMove: vi.fn(), unsubscribeCrosshairMove: vi.fn(),
    setCrosshairPosition: vi.fn(), clearCrosshairPosition: vi.fn(), remove: vi.fn(), chartElement: vi.fn(),
  };
  return { chart, series, timeline, scale, priceScale };
});
const { chartElement } = chart;

vi.mock('lightweight-charts', async (importOriginal) => ({
  ...await importOriginal<typeof import('lightweight-charts')>(),
  createChart: () => chart,
}));

const unavailableCrypto: CryptoDataService = {
  loadAssets: async () => defaultCryptoAssets,
  loadQuotes: async () => new Map(),
};
const emptyNews = { loadTopNews: async () => [] };
const emptyEvents = { loadEvents: async () => ({ events: [], sources: [] }) };
const demoWatchlist = { load: async () => ({ enabled: false, rows: [] }), history: async () => [] };
const brentQuote: BrentQuote = {
  displayName: 'Brent Crude Oil', price: 92.94, previousClose: 95.17, open: 94, high: 95.22, low: 92,
  change: -2.23, changePercent: -2.34, marketStatus: 'UNKNOWN', dataStatus: 'UPDATING',
  providerRefreshIntervalSeconds: 20, transport: 'REST_POLLING', source: 'LAST_TRADE',
  sourceTimestamp: '2026-11-24T08:00:00.000Z', evaluatedAt: '2026-11-24T08:00:05.000Z',
};
const unavailableBrent: BrentDataService = {
  loadQuote: async () => ({ ...brentQuote, price: null, dataStatus: 'UNAVAILABLE' }),
  loadHistory: async () => ({ candles: [], pending: false, partial: false }),
};
const unavailableUpstox: UpstoxDataService = {
  loadQuotes: async () => ({ revision: 1, connection: 'DISABLED', freshnessMs: 90_000, quotes: [] }),
  loadHistory: async () => ({ session: null, candles: [] }),
  subscribe: () => () => {},
};

function MarketPulsePage(props: ComponentProps<typeof Dashboard>) {
  return <Dashboard newsService={emptyNews} eventsService={emptyEvents} cryptoService={unavailableCrypto}
    watchlistService={demoWatchlist} brentService={unavailableBrent} upstoxService={unavailableUpstox} {...props} />;
}

function cardInfo(title: string) {
  return within(screen.getByRole('region', { name: title })).getByRole('button', { name: /quote status/ });
}

function charts() {
  return within(screen.getByRole('group', { name: 'Chart controls' }).closest<HTMLElement>('.mp-chart-workspace')!);
}

function drawingTools() {
  return within(charts().getByRole('group', { name: 'Drawing tools' }));
}

function quoteStatusDetails(label: string) {
  return within(screen.getByRole('tooltip')).getByText(label, { selector: '.mp-card-status-name' }).closest('li')!;
}

function expectQuoteStatus(title: string, label: string, status: string) {
  const info = cardInfo(title);
  fireEvent.click(info);
  expect(within(quoteStatusDetails(label)).getByText(status, { exact: true })).toBeVisible();
  fireEvent.keyDown(info, { key: 'Escape' });
}

function pickInstrument(value: string, name = 'Chart instrument') {
  fireEvent.click(screen.getByRole('button', { name }));
  const input = screen.getByRole('combobox', { name: 'Search instruments' });
  fireEvent.change(input, { target: { value } });
  fireEvent.keyDown(input, { key: 'Enter' });
}

describe('Market Pulse chart workspace', () => {
  const session = '2026-11-20';
  const start = Date.parse(`${session}T09:15:00+05:30`);
  const history = (price: number) => ({ session, candles: [{ start, open: price, high: price + 2,
    low: price - 2, close: price, provisional: false, revision: 1 }] });
  const workspace = () => within(screen.getByRole('dialog', { name: 'Chart workspace' }));
  const chooseLayout = (label: string) => {
    fireEvent.click(screen.getByRole('button', { name: 'Layout' }));
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Chart layout' })).getByRole('button', { name: label }));
  };
  const setInstrument = (id: string) => pickInstrument(id, 'Select instrument for chart 2');

  it('plots earlier Nifty sessions without requiring an indicator', async () => {
    const earlier = { ...history(24900).candles[0], start: start - 86_400_000 };
    const loadHistory = vi.fn(async (_signal: AbortSignal, warmup?: boolean) =>
      ({ ...history(25000), warmupCandles: warmup ? [earlier] : undefined }));
    render(<MarketPulsePage upstoxService={{ ...unavailableUpstox, loadHistory }} />);
    const plot = await screen.findByRole('group', { name: 'Nifty 50 1-minute candlestick chart' });
    await waitFor(() => expect(series.setData).toHaveBeenLastCalledWith([
      expect.objectContaining({ time: earlier.start / 1000, close: 24900 }),
      expect.objectContaining({ time: start / 1000, close: 25000 }),
    ]));
    fireEvent.keyDown(plot, { key: 'Home' });
    expect(screen.getByRole('status', { name: 'Nifty 50 candle values' })).toHaveTextContent('Nov 19');
  });

  it('keeps candle values visible without a pivot price panel on hover', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async url =>
      Response.json(String(url).includes('/pivot-history?') ? { sessions: [], periods: [
        { date: '2026-11-19', next: session, completed: { high: 25100, low: 24900, close: 25030 } },
        { date: session, next: '2026-11-23', completed: null },
      ] } : []));
    try {
      render(<MarketPulsePage upstoxService={{ ...unavailableUpstox, loadHistory: async () => history(25000) }} />);
      await screen.findByRole('group', { name: 'Nifty 50 1-minute candlestick chart' });
      fireEvent.click(charts().getByRole('button', { name: 'Indicators' }));
      fireEvent.click(charts().getByRole('option', { name: /Pivot Points Standard/ }));
      fireEvent.click(charts().getByRole('button', { name: 'Close indicators' }));
      await waitFor(() => expect(screen.queryByText(/Loading completed pivot candles/)).toBeNull());
      expect(screen.getByText(/Pivots Traditional/)).toBeVisible();
      const crosshair = chart.subscribeCrosshairMove.mock.lastCall![0];
      await act(async () => crosshair({ point: { x: 40, y: 25 }, time: start / 1000, paneIndex: 0 }));
      expect(screen.getByRole('status', { name: 'Nifty 50 candle values' })).toHaveTextContent('C 25,000.00');
      expect(screen.queryByRole('group', { name: /Pivot prices/ })).toBeNull();
      expect(screen.queryByText('25,010.00')).toBeNull();
    } finally { fetcher.mockRestore(); }
  });

  it('loads previous Nifty Next 50 sessions and pages daily candles without losing the selected dates', async () => {
    const path = '/api/v1/market/upstox/indices/nifty-next-50/';
    const latest = history(73000).candles[0];
    const earlier = { ...latest, start: start - 86_400_000, close: 72000 };
    const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async url => {
      if (url === path + 'minute' || url === path + 'daily') return Response.json([latest]);
      if (url === path + 'minute?before=' + session || url === path + 'daily?before=' + session) {
        return Response.json([latest, earlier]);
      }
      return Response.json([]);
    });
    try {
      render(<MarketPulsePage />);
      pickInstrument('nifty-next-50');
      const both = [expect.objectContaining({ close: 72000 }), expect.objectContaining({ close: 73000 })];
      await waitFor(() => expect(series.setData).toHaveBeenLastCalledWith(both));
      fireEvent.change(charts().getByRole('combobox', { name: 'Chart timeframe' }), { target: { value: '1D' } });
      await screen.findByRole('group', { name: 'Nifty Next 50 daily candlestick chart' });
      expect(series.setData).toHaveBeenLastCalledWith([expect.objectContaining({ close: 73000 })]);
      const pan = scale.subscribeVisibleLogicalRangeChange.mock.lastCall![0];
      scale.getVisibleLogicalRange.mockReturnValueOnce({ from: -1, to: 1 });
      await act(async () => { pan({ from: -1 }); pan({ from: -1 }); });
      expect(fetcher.mock.calls.filter(([url]) => url === path + 'daily?before=' + session)).toHaveLength(1);
      expect(series.setData).toHaveBeenLastCalledWith(both);
      expect(scale.setVisibleLogicalRange).toHaveBeenLastCalledWith({ from: 0, to: 2 });
      await act(async () => pan({ from: 0 }));
      expect(fetcher).toHaveBeenCalledWith(path + 'daily?before=2026-11-19', expect.anything());
    } finally { fetcher.mockRestore(); }
  });

  it('uses the faint chart grid color on both axes', async () => {
    render(<>
      <style>{readFileSync('src/styles/market-pulse.css', 'utf8')}</style>
      <MarketPulsePage upstoxService={{ ...unavailableUpstox, loadHistory: async () => history(25000) }} />
    </>);
    const plot = await screen.findByRole('group', { name: 'Nifty 50 1-minute candlestick chart' });
    const color = getComputedStyle(plot).getPropertyValue('--mp-chart-grid').trim();
    expect(color).toMatch(/12%,\s*transparent/);
    expect(chart.applyOptions).toHaveBeenCalledWith(expect.objectContaining({
      grid: { vertLines: { color }, horzLines: { color } },
    }));
  });

  it('joins the shared toolbars to the chart grid and keeps spacing between charts', () => {
    const { container } = render(<>
      <style>{readFileSync('src/styles/market-pulse.css', 'utf8')}</style>
      <MarketPulsePage />
    </>);

    const view = container.querySelector<HTMLElement>('.mp-chart-workspace-view')!;
    const body = view.querySelector<HTMLElement>('.mp-chart-workspace-body')!;
    const grid = body.querySelector<HTMLElement>('.mp-chart-workspace-grid')!;
    const heading = grid.querySelector<HTMLElement>('.mp-nifty > .mp-panel-head')!;
    expect(heading).not.toBeVisible();
    expect(getComputedStyle(view).gap).toBe('0px');
    expect(getComputedStyle(body).gap).toBe('0px');

    chooseLayout('Two side by side');
    expect(heading).toBeVisible();
    expect(getComputedStyle(view).gap).toBe('0px');
    expect(getComputedStyle(body).gap).toBe('0px');
    expect(getComputedStyle(grid).gap).toBe('8px');
  });

  it('tracks the active chart in multi-chart layouts', () => {
    render(<MarketPulsePage />);
    const grid = document.querySelector('.mp-chart-workspace-grid');
    expect(grid).toHaveAttribute('data-multiple-charts', 'false');
    chooseLayout('Two side by side');
    expect(grid).toHaveAttribute('data-multiple-charts', 'true');
    fireEvent.click(screen.getByRole('group', { name: 'Chart 2' }));
    expect(screen.getByRole('group', { name: 'Chart 2' })).toHaveAttribute('data-active', 'true');
    chooseLayout('Single chart');
    expect(grid).toHaveAttribute('data-multiple-charts', 'false');
  });

  it('shares one rail and isolates drawings and controls between panes with the same instrument', async () => {
    const candles = [history(25000).candles[0], { ...history(25001).candles[0], start: start + 60_000 }];
    render(<MarketPulsePage upstoxService={{ ...unavailableUpstox, loadHistory: async () => ({ session, candles }) }} />);
    const slot = (id: string) => document.querySelector<HTMLElement>(`[data-slot="${id}"]`)!;
    const selected = (id: string) => {
      expect(slot(id)).toHaveAttribute('data-active', 'true');
      expect(document.querySelectorAll('[data-slot][data-active="true"]')).toHaveLength(1);
      expect(charts().getAllByRole('group', { name: 'Drawing tools' })).toHaveLength(1);
      expect(within(slot(id)).queryByRole('group', { name: 'Drawing tools' })).toBeNull();
      expect(charts().queryByText('Active', { exact: true })).toBeNull();
    };
    const plotFor = (id: string) => within(slot(id)).findByRole('group', { name: 'Nifty 50 1-minute candlestick chart' });
    const command = (name: string) => drawingTools().getByRole('button', { name });
    const startTrend = () => {
      fireEvent.click(command('Lines'));
      fireEvent.click(drawingTools().getByRole('menuitem', { name: 'Trend Line' }));
      return series.attachPrimitive.mock.lastCall?.[0] as ISeriesPrimitive;
    };
    const tap = (plot: HTMLElement, x: number, y: number) => {
      chartElement.mockReturnValue(plot);
      const point = { pointerId: 1, isPrimary: true, pointerType: 'mouse', button: 0, clientX: x, clientY: y };
      fireEvent.pointerDown(plot, { ...point, buttons: 1 });
      fireEvent.pointerUp(plot, point);
      fireEvent.click(plot);
    };
    const strokeCount = (primitive: ISeriesPrimitive) => {
      const context = { beginPath: vi.fn(), moveTo: vi.fn(), lineTo: vi.fn(), stroke: vi.fn() };
      primitive.paneViews?.()[0].renderer()?.draw({
        useMediaCoordinateSpace: (draw: (scope: unknown) => void) => draw({ context, mediaSize: chart.paneSize() }),
      } as Parameters<IPrimitivePaneRenderer['draw']>[0]);
      return context.stroke.mock.calls.length;
    };
    const primary = await plotFor('primary');
    selected('primary');
    chooseLayout('Two side by side');
    selected('primary');
    setInstrument('nifty-50');
    const second = await plotFor('second');
    chooseLayout('One above two');
    pickInstrument('nifty-50', 'Select instrument for chart 3');
    const third = await plotFor('third');
    selected('third');
    expect(charts().getByRole('group', { name: 'Drawing tools' }).closest('.mp-chart-workspace-drawing')?.nextElementSibling)
      .toBe(slot('primary').parentElement);

    scale.coordinateToTime.mockImplementation((x: number) => start / 1000 + (x < 80 ? 0 : 60));
    scale.timeToCoordinate.mockImplementation((time: number) => time === start / 1000 ? 40 : 120);
    series.coordinateToPrice.mockImplementation((y: number) => 26000 - y);
    series.priceToCoordinate.mockImplementation((price: number) => 26000 - price);
    chart.remove.mockClear();
    chart.subscribeCrosshairMove.mockClear();
    try {
      fireEvent.click(within(slot('second')).getByRole('heading'));
      selected('second');
      const leftLine = startTrend();
      tap(second, 40, 50);
      tap(second, 120, 90);
      expect(strokeCount(leftLine)).toBe(1);
      expect(primary).toHaveAttribute('data-drawing-tool', 'cursor');
      expect(third).toHaveAttribute('data-drawing-tool', 'cursor');

      startTrend();
      tap(second, 40, 55);
      expect(within(slot('second')).getByText('Choose the second point.')).toBeVisible();
      tap(third, 40, 50);
      selected('third');
      expect(second).toHaveAttribute('data-drawing-tool', 'cursor');
      expect(within(slot('second')).queryByText('Choose the second point.')).toBeNull();
      expect(command('Delete selected drawing')).toHaveAttribute('aria-disabled', 'true');
      expect(strokeCount(leftLine)).toBe(1);

      const rightLine = startTrend();
      expect(rightLine).not.toBe(leftLine);
      tap(third, 40, 50);
      tap(third, 120, 90);
      expect(strokeCount(rightLine)).toBe(1);
      fireEvent.click(command('Hide drawings'));
      fireEvent.click(command('Lock drawings'));
      selected('third');
      expect(strokeCount(rightLine)).toBe(0);
      expect(strokeCount(leftLine)).toBe(1);
      act(() => second.focus());
      selected('second');
      expect(command('Hide drawings')).toHaveAttribute('aria-pressed', 'false');
      expect(command('Lock drawings')).toHaveAttribute('aria-pressed', 'false');
      act(() => third.focus());
      expect(command('Show drawings')).toHaveAttribute('aria-pressed', 'true');
      expect(command('Unlock drawings')).toHaveAttribute('aria-pressed', 'true');
      fireEvent.click(command('Show drawings'));
      tap(third, 80, 70);
      expect(command('Delete selected drawing')).toHaveAttribute('aria-disabled', 'true');
      fireEvent.click(command('Unlock drawings'));
      tap(third, 80, 70);
      fireEvent.click(command('Delete selected drawing'));
      expect(strokeCount(rightLine)).toBe(0);
      expect(strokeCount(leftLine)).toBe(1);
      expect(chart.remove).not.toHaveBeenCalled();
      expect(chart.subscribeCrosshairMove).not.toHaveBeenCalled();

      chooseLayout('Two side by side');
      selected('primary');
      chooseLayout('Single chart');
      selected('primary');
      expect(await plotFor('primary')).toBe(primary);
    } finally {
      for (const mock of [chartElement, scale.coordinateToTime, scale.timeToCoordinate,
        series.coordinateToPrice, series.priceToCoordinate]) mock.mockReset();
    }
  });

  it('opens option charts from the dashboard LTP and only replaces the selected leg', async () => {
    const expiry = '2035-12-04', next = '2035-12-11';
    const leg = (key: number, ltp: number | null) => ({ key: `NSE_FO|${key}`, label: 'NIFTY', ltp, oi: 100 });
    const calls: URLSearchParams[] = [];
    const subscribe = vi.fn();
    const disconnect = vi.fn();
    class ChainStream extends EventTarget {
      constructor(path: string) { super(); subscribe(path); }
      close = disconnect;
    }
    vi.stubGlobal('EventSource', ChainStream);
    vi.stubGlobal('fetch', vi.fn(async (path: string) => {
      const url = new URL(path, 'http://localhost');
      if (url.pathname.endsWith('/expiries')) return Response.json([expiry, next]);
      if (url.pathname.endsWith('/chain')) {
        const selection = url.searchParams.get('expiry');
        return Response.json({ expiry: selection, fetchedAt: Date.now(), coverage: {
          expectedCalls: 1, expectedPuts: 1, quotedCalls: 1, quotedPuts: 1, callsWithOi: 1, putsWithOi: 1,
        }, pcr: { status: 'UNAVAILABLE' }, strikes: [{ strike: 26000,
          call: selection === expiry ? leg(101, 25) : leg(201, null),
          put: leg(selection === expiry ? 102 : 202, 30) }] });
      }
      if (url.pathname.endsWith('/option-candles')) {
        calls.push(url.searchParams);
        if (url.searchParams.get('contract') === 'NSE_FO|201') return new Response(null, { status: 503 });
        const today = url.searchParams.get('through');
        return Response.json({ status: 'AVAILABLE', candles: [{ ...history(25).candles[0],
          start: Date.parse(`${today}T09:15:00+05:30`) }] });
      }
      return Response.json([]);
    }));
    try {
      const page = render(<MarketPulsePage upstoxService={{ ...unavailableUpstox,
        loadQuotes: async () => ({ revision: 1, connection: 'CONNECTED', freshnessMs: 90_000, quotes: [] }),
        loadHistory: async () => history(25000),
      }} />);
      const open = async (side: 'Call' | 'Put', date: string, ltp: string) => {
        const label = ltp === '—' ? 'LTP unavailable' : ltp;
        const button = await screen.findByRole('button', { name: `${label} · Open in ${side} chart · 26000 · ${date}` });
        expect(button.textContent).toBe(ltp);
        act(() => button.focus());
        fireEvent.click(button);
        return button;
      };
      const call = await open('Call', expiry, '₹25.00');
      const toolbar = within(screen.getByRole('group', { name: 'Chart controls' }));
      expect(toolbar.getByText(/26000 CE/)).toBeVisible();
      expect(screen.getByRole('region', { name: 'Nifty 50 Intraday' })).toBeVisible();
      expect(screen.getByText('Select a put from the option chain')).toBeVisible();
      expect(screen.getByRole('group', { name: 'Chart 2' })).toHaveAttribute('data-active', 'true');
      expect(screen.queryByRole('dialog', { name: 'Chart workspace' })).toBeNull();
      expect(await screen.findByRole('group', { name: /26000 CE.*15-minute candlestick/ })).toBeVisible();
      expect(calls[0].get('contract')).toBe('NSE_FO|101');
      expect(calls[0].get('from')).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(subscribe.mock.calls.filter(([path]) => path.includes(`/chain/stream?expiry=${expiry}`))).toHaveLength(1);
      expect(call).toHaveFocus();
      expect(disconnect).not.toHaveBeenCalled();

      await open('Put', expiry, '₹30.00');
      expect(toolbar.getByText(/26000 PE/)).toBeVisible();
      expect(await screen.findByRole('group', { name: /26000 PE.*15-minute candlestick/ })).toBeVisible();
      expect(screen.getByRole('region', { name: `NIFTY 26000 CE · ${expiry} · 15m` })).toBeVisible();
      fireEvent.change(screen.getByRole('combobox', { name: 'Expiry' }), { target: { value: next } });
      chooseLayout('NIFTY Options');
      expect(screen.getByRole('region', { name: `NIFTY 26000 CE · ${expiry} · 15m` })).toBeVisible();
      expect(screen.getByRole('region', { name: `NIFTY 26000 PE · ${expiry} · 15m` })).toBeVisible();
      await open('Call', next, '—');
      expect(await screen.findByText(`Could not load chart history for NIFTY 26000 CE · ${next}.`)).toBeVisible();
      expect(await screen.findByRole('group', { name: /26000 PE.*15-minute candlestick/ })).toBeVisible();
      expect(calls.some((params) => params.get('contract') === 'NSE_FO|201' && params.get('expiry') === next)).toBe(true);
      page.unmount();
      expect(disconnect).toHaveBeenCalledTimes(subscribe.mock.calls.length);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('opens the layout picker by keyboard, switches all five templates in place, and restores inline focus', async () => {
    render(<MarketPulsePage />);
    const inline = screen.getByRole('region', { name: 'Nifty 50 Intraday' });
    const layout = charts().getByRole('button', { name: 'Layout' });
    expect(screen.queryByRole('dialog', { name: 'Chart workspace' })).toBeNull();
    act(() => layout.focus());
    fireEvent.keyDown(layout, { key: 'ArrowDown' });
    const picker = within(screen.getByRole('dialog', { name: 'Chart layout' }));
    const single = picker.getByRole('button', { name: 'Single chart' });
    expect(single).toHaveFocus();
    expect(single).toHaveAttribute('aria-pressed', 'true');
    fireEvent.keyDown(single, { key: 'ArrowRight' });
    const side = picker.getByRole('button', { name: 'Two side by side' });
    expect(side).toHaveFocus();
    fireEvent.click(side);
    expect(screen.getByRole('button', { name: 'Layout' })).toHaveFocus();
    const slots = () => screen.getAllByRole('group', { name: /^Chart [1-4]$/ });
    expect(slots()).toHaveLength(2);
    for (const [layout, key, count] of [
      ['Two stacked', 'stacked', 2], ['One above two', 'three', 3],
      ['Four in a 2×2 grid', 'four', 4],
    ] as const) {
      chooseLayout(layout);
      expect(slots()).toHaveLength(count);
      expect(slots()[0].parentElement).toHaveAttribute('data-layout', key);
      expect(screen.queryByRole('dialog', { name: 'Chart workspace' })).toBeNull();
    }
    fireEvent.click(screen.getByRole('button', { name: 'Layout' }));
    fireEvent.keyDown(screen.getByRole('button', { name: 'Four in a 2×2 grid' }), { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Chart layout' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Layout' })).toHaveFocus();
    fireEvent.click(screen.getByRole('button', { name: 'Fullscreen chart' }));
    expect(workspace().getAllByRole('group', { name: /^Chart [1-4]$/ })).toHaveLength(4);
    fireEvent.keyDown(workspace().getByRole('button', { name: 'Layout' }), { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Chart workspace' })).toBeNull();
    expect(slots()).toHaveLength(4);
    expect(screen.getByRole('button', { name: 'Fullscreen chart' })).toHaveFocus();
    chooseLayout('Single chart');
    expect(screen.queryByRole('group', { name: 'Chart 2' })).toBeNull();
    expect(charts().getByRole('button', { name: 'Layout' })).toHaveFocus();
    expect(inline).toBeVisible();
  });

  it('syncs explicit selections and supported intervals, then restores the saved dashboard layout', async () => {
    const loadUsdInrHistory = vi.fn(async () => history(83));
    const service = { ...unavailableUpstox, loadHistory: async () => history(25000), loadUsdInrHistory };
    const page = render(<MarketPulsePage upstoxService={service} />);
    chooseLayout('One above two');
    setInstrument('usd-inr');
    const toggle = (name: string) => {
      fireEvent.click(screen.getByRole('button', { name: 'Layout' }));
      const popover = within(screen.getByRole('dialog', { name: 'Chart layout' }));
      const checkbox = popover.getByRole('checkbox', { name });
      expect(checkbox).toHaveAccessibleDescription();
      fireEvent.click(checkbox);
      fireEvent.keyDown(checkbox, { key: 'Escape' });
    };
    toggle('Symbol');
    expect(screen.getByRole('region', { name: 'Nifty 50 Intraday' })).toBeVisible();
    for (const id of ['nifty-50', 'usd-inr']) pickInstrument(id);
    expect(screen.getAllByRole('region', { name: 'USD/INR Intraday' })).toHaveLength(2);
    expect(screen.getByRole('button', { name: 'Select instrument for chart 3' })).toBeVisible();
    const interval = (value: string) => fireEvent.change(screen.getByRole('combobox', { name: 'Chart timeframe' }), { target: { value } });
    interval('5m');
    expect(await screen.findByRole('group', { name: 'USD/INR 1-minute candlestick chart' })).toBeVisible();
    toggle('Interval');
    interval('30m');
    interval('15m');
    expect(await screen.findAllByRole('group', { name: 'USD/INR 15-minute candlestick chart' })).toHaveLength(2);

    page.unmount();
    loadUsdInrHistory.mockClear();
    render(<MarketPulsePage upstoxService={service} />);
    expect(screen.queryByRole('dialog', { name: 'Chart workspace' })).toBeNull();
    expect(await screen.findAllByRole('group', { name: 'USD/INR 15-minute candlestick chart' })).toHaveLength(2);
    expect(screen.getByRole('group', { name: 'Chart 2' })).toHaveAttribute('data-active', 'true');
    fireEvent.click(screen.getByRole('button', { name: 'Layout' }));
    expect(screen.getByRole('checkbox', { name: 'Symbol' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Interval' })).toBeChecked();
  });

  it('retains an expired option identity and uses the existing archived-history state', async () => {
    const expiry = '2025-12-02';
    const option = { provider: 'upstox', key: 'NSE_FO|991', expiry, strike: 25000, side: 'call' };
    localStorage.setItem(workspacePreference, JSON.stringify({ version: 1, layout: 'three', optionsPreset: true, active: 'second',
      slots: { second: { instrument: { id: `upstox:${option.key}:${expiry}`, option }, timeframe: '5m' } },
      optionsSync: { crosshair: false, interval: true, symbol: true, dateRange: true },
    }));
    const expiredRequests: URL[] = [];
    vi.stubGlobal('fetch', vi.fn(async (path: string) => {
      const url = new URL(path, 'http://localhost');
      if (!url.pathname.endsWith('/option-candles')) return Response.json([]);
      expiredRequests.push(url);
      return Response.json({ status: 'EXPIRED_UNAVAILABLE', candles: [] });
    }));
    try {
      render(<MarketPulsePage />);
      expect(await screen.findByText('Upstox has no archived history for this contract.')).toBeVisible();
      expect(screen.getByRole('region', { name: `NIFTY 25000 CE · ${expiry} · 5m` })).toBeVisible();
      expect(screen.getByText('Expired')).toBeVisible();
      expect(expiredRequests[0].searchParams.get('contract')).toBe(option.key);
      expect(expiredRequests[0].searchParams.get('through')).toBe(expiry);
      fireEvent.click(screen.getByRole('button', { name: 'Layout' }));
      expect(screen.getByRole('checkbox', { name: 'Crosshair' })).not.toBeChecked();
      expect(screen.getByRole('checkbox', { name: 'Date range' })).toBeChecked();
      expect(screen.getByRole('checkbox', { name: 'Symbol' })).toBeDisabled();
      expect(screen.getByRole('checkbox', { name: 'Symbol' })).not.toBeChecked();
    } finally { vi.unstubAllGlobals(); }
  });

  it('retains slot settings, routes the toolbar by focus, and releases hidden candle requests and chart listeners', async () => {
    const loadHistory = vi.fn(async () => ({ ...history(25_100), warmupCandles: [] }));
    const loadUsdInrHistory = vi.fn(async (_signal?: AbortSignal) => history(82));
    const unsubscribe = vi.fn();
    const subscribe = vi.fn(() => unsubscribe);
    const page = render(<MarketPulsePage upstoxService={{ ...unavailableUpstox, loadHistory, loadUsdInrHistory, subscribe }} />);
    const inline = within(screen.getByRole('region', { name: 'Nifty 50 Intraday' }));
    const primary = await inline.findByRole('group', { name: 'Nifty 50 1-minute candlestick chart' });
    const addIndicator = (scope: ReturnType<typeof within>) => {
      fireEvent.click(scope.getByRole('button', { name: 'Indicators' }));
      fireEvent.click(scope.getByRole('option', { name: /Exponential Moving Average/ }));
      fireEvent.click(scope.getByRole('button', { name: 'Close indicators' }));
    };
    addIndicator(charts());
    chooseLayout('One above two');
    setInstrument('usd-inr');
    await screen.findByRole('group', { name: 'USD/INR 1-minute candlestick chart' });
    expect(screen.getByRole('group', { name: 'Chart 2' })).toHaveAttribute('data-active', 'true');
    expect(screen.getByRole('button', { name: 'Indicators' })).not.toHaveTextContent('1');
    fireEvent.change(screen.getByRole('combobox', { name: 'Chart timeframe' }), { target: { value: '15m' } });
    addIndicator(screen);
    const secondary = await screen.findByRole('group', { name: 'USD/INR 15-minute candlestick chart' });
    expect(within(screen.getByRole('group', { name: 'Chart 2' })).getByRole('group', { name: /^EMA/ })).toBeVisible();
    act(() => primary.focus());
    expect(screen.getByRole('combobox', { name: 'Chart timeframe' })).toHaveValue('1m');
    expect(screen.getByRole('button', { name: 'Chart instrument' })).toHaveValue('nifty-50');
    expect(screen.getByRole('button', { name: 'Indicators' })).toHaveTextContent('1');
    act(() => secondary.focus());

    chart.remove.mockClear();
    chart.unsubscribeCrosshairMove.mockClear();
    chooseLayout('Single chart');
    expect(screen.queryByRole('group', { name: 'Chart 2' })).toBeNull();
    expect(loadUsdInrHistory.mock.calls[0][0]?.aborted).toBe(true);
    expect(chart.remove).toHaveBeenCalledTimes(1);
    expect(chart.unsubscribeCrosshairMove).toHaveBeenCalledTimes(1);
    chooseLayout('Two stacked');
    const restored = await screen.findByRole('group', { name: 'USD/INR 15-minute candlestick chart' });
    act(() => restored.focus());
    expect(screen.getByRole('button', { name: 'Chart instrument' })).toHaveValue('usd-inr');
    expect(screen.getByRole('combobox', { name: 'Chart timeframe' })).toHaveValue('15m');
    expect(screen.getByRole('button', { name: 'Indicators' })).toHaveTextContent('1');
    chooseLayout('Single chart');
    expect(inline.getByRole('group', { name: 'Nifty 50 1-minute candlestick chart' })).toBe(primary);
    expect(charts().getByRole('button', { name: 'Indicators' })).toHaveTextContent('1');
    expect(subscribe).toHaveBeenCalledTimes(1);
    expect(loadUsdInrHistory).toHaveBeenCalledTimes(2);
    page.unmount();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });

  it('shows one slot at narrow widths and restores the desktop template when widened', async () => {
    const initialWidth = window.innerWidth;
    const setWidth = (width: number) => {
      window.innerWidth = width;
      fireEvent.resize(window);
    };
    try {
      setWidth(550);
      render(<MarketPulsePage />);
      chooseLayout('Four in a 2×2 grid');
      expect(screen.getAllByRole('group', { name: /^Chart [1-4]$/ })).toHaveLength(4);
      fireEvent.click(screen.getByRole('button', { name: 'Fullscreen chart' }));
      const visible = workspace().getByRole('combobox', { name: 'Visible chart' });
      fireEvent.change(visible, { target: { value: 'second' } });
      setInstrument('india-vix');
      const grid = workspace().getByRole('group', { name: 'Chart 2' }).parentElement;
      expect(grid).toHaveAttribute('data-multiple-charts', 'false');
      expect(workspace().queryByRole('group', { name: 'Chart 1' })).toBeNull();
      expect(workspace().getByRole('button', { name: 'Chart instrument' })).toHaveValue('india-vix');
      setWidth(1100);
      expect(grid).toHaveAttribute('data-multiple-charts', 'true');
      expect(workspace().queryByRole('combobox', { name: 'Visible chart' })).toBeNull();
      expect(workspace().getAllByRole('group', { name: /^Chart [1-4]$/ })).toHaveLength(4);
      expect(workspace().getByRole('group', { name: 'Chart 2' })).toHaveAttribute('data-active', 'true');
      expect(workspace().getByRole('button', { name: 'Chart instrument' })).toHaveValue('india-vix');
    } finally {
      setWidth(initialWidth);
    }
  });
});

describe('Market Pulse Delta India', () => {
  const venue = 'delta-india';
  const iso = (time: number) => new Date(time).toISOString();
  const product = (underlying: string, contract: Partial<DeltaProduct> = {}): DeltaProduct => ({
    id: underlying === 'BTC' ? 27 : 139, symbol: `${underlying}USD`, underlying, type: 'perpetual_futures',
    expiry: null, strike: null, quoteCurrency: 'USD', tickSize: 0.5, contractSize: 0.001,
    contractUnit: underlying, fundingIntervalSeconds: 28_800, referenceIndex: '.DELTAUSD', ...contract,
  });
  const catalog = (underlying: string, expiries: string[], futures = true) =>
    ({ venue, underlying, expiries, futures, updatedAt: iso(Date.now()), stale: false });

  function service(expiries = [iso(Date.now() + 60_000), iso(Date.now() + 120_000)]) {
    const closed = vi.fn();
    const listeners = new Map<string, (data: unknown) => void>();
    const failures = new Map<string, () => void>();
    const delta: DeltaDataService = {
      catalog: vi.fn(async (asset) => catalog(asset, expiries)),
      subscribe: vi.fn((path, callbacks, onError) => {
        const url = new URL(path, 'http://localhost');
        const [, underlying, category, subpath] = url.pathname.match(/delta\/([^/]+)\/([^/]+)\/([^/]+)/)!;
        const expiry = url.searchParams.get('expiry')!;
        const kind = category === 'options' ? 'options' : subpath === 'stream' ? 'futures' : 'chart';
        const contract = kind === 'options' ? product(underlying, {
          id: 100, type: 'call_options', expiry, strike: 65_000, symbol: `${underlying}-CALL`,
        }) : product(underlying);
        const selection: DeltaSnapshot['selection'] = kind === 'chart'
          ? { venue, underlying, kind, productId: Number(subpath), resolution: url.searchParams.get('resolution')! }
          : kind === 'options' ? { venue, underlying, kind, expiry } : { venue, underlying, kind };
        const snapshot: DeltaSnapshot = { selection, status: 'live', updatedAt: iso(Date.now()), products: [contract],
          quotes: [{ productId: contract.id, symbol: contract.symbol, prices: {
            timestampMicros: Date.now() * 1000, last: 4.5, ivPercent: 125, index: 65_010, mark: 65_100, bid: 0,
            ask: 5, oiContracts: 0, greeks: null,
          }, volume: { timestampMicros: null, contracts: 10, underlyingUnits: 0.01, unit: underlying },
          funding: kind === 'futures' ? { timestampMicros: null, percent: 0.01, intervalSeconds: 28_800 } : null }],
          candles: kind === 'chart' ? [{ start: Date.now() - 600_000, open: 20, high: 25, low: 19,
            close: 24, volume: 0, timestampMicros: null }] : [],
        };
        listeners.set(path, callbacks.snapshot);
        failures.set(path, onError);
        queueMicrotask(() => callbacks.snapshot(snapshot));
        return () => closed(path);
      }),
    };
    return { delta, closed, listeners, failures };
  }

  it('changes expiry, charts a perpetual by product ID, and restores the spot timeframe', async () => {
    const { delta, closed } = service();
    render(<MarketPulsePage deltaService={delta} />);
    const select = (asset: string) => fireEvent.click(screen.getByRole('button', { name: `${asset}/USD` }));
    select('BTC');
    const card = within(screen.getByRole('region', { name: 'BTC Derivatives · Delta India' }));
    const details = await card.findByRole('button', { name: /nearest to index/ });
    fireEvent.click(details);
    expect(card.getByText('No listed contract', { exact: false })).toBeVisible();
    expect(card.getByText('125.00%')).toBeVisible();
    expect(card.getByRole('cell', { name: '0.00' })).toBeVisible();
    const expiry = card.getByRole('combobox', { name: 'Expiry' }) as HTMLSelectElement;
    const first = expiry.value;
    fireEvent.change(expiry, { target: { value: expiry.options[1].value } });
    await card.findByRole('button', { name: /nearest to index/ });
    expect(closed).toHaveBeenCalledWith(expect.stringContaining(encodeURIComponent(first)));
    const frame = screen.getByRole('combobox', { name: 'Chart timeframe' });
    fireEvent.change(frame, { target: { value: '15m' } });

    fireEvent.click(card.getByRole('tab', { name: 'Futures' }));
    fireEvent.click(await card.findByRole('button', { name: 'Chart BTCUSD on Delta India' }));
    expect(await screen.findByRole('region', { name: 'BTCUSD · Delta India Intraday' })).toBeVisible();
    expect(card.getByText('Funding 0.0100% / 8h')).toBeVisible();
    expect(delta.subscribe).toHaveBeenCalledWith('/api/v1/market/delta/BTC/futures/27/stream?resolution=15m',
      expect.any(Object), expect.any(Function), expect.any(Function));
    fireEvent.change(frame, { target: { value: '30m' } });
    fireEvent.click(card.getByRole('button', { name: 'Back to spot' }));
    expect(screen.getByRole('button', { name: 'Chart instrument' })).toHaveValue('btc-usd');
    expect(frame).toHaveValue('15m');

    fireEvent.click(card.getByRole('button', { name: 'Chart BTCUSD on Delta India' }));
    select('ETH');
    const eth = within(screen.getByRole('region', { name: 'ETH Derivatives · Delta India' }));
    expect(await eth.findByRole('button', { name: 'Chart ETHUSD on Delta India' })).toBeVisible();
    expect(eth.getByRole('tab', { name: 'Futures' })).toHaveAttribute('aria-selected', 'true');
    expect(eth.queryByRole('button', { name: 'Back to spot' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Chart instrument' })).toHaveValue('eth-usd');
  });

  it('rolls the chain at the exchange settlement instant and preserves cached data on disconnect', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-12-06T11:59:59Z'));
      const first = iso(Date.now() + 1000);
      const next = iso(Date.now() + 86_401_000);
      const { delta, failures, closed } = service([first, next]);
      render(<DeltaDerivatives asset="BTC" service={delta} preferred="options" onTab={() => {}} contract={null} onContract={() => {}} />);
      await act(async () => vi.advanceTimersByTimeAsync(0));
      const expiry = screen.getByRole('combobox', { name: 'Expiry' });
      expect(expiry).toHaveValue(first);
      expect(screen.getByRole('option', { name: '6 Dec 2026 · 17:30:00 IST' })).toBeVisible();
      const firstPath = [...failures.keys()][0];
      await act(async () => vi.advanceTimersByTimeAsync(1000));
      expect(expiry).toHaveValue(next);
      expect(expiry).not.toHaveTextContent('6 Dec 2026');
      expect(closed).toHaveBeenCalledWith(firstPath);
      const nextPath = [...failures.keys()].at(-1)!;
      act(() => failures.get(nextPath)!());
      expect(screen.getByText(/Stale data · Updated/)).toBeVisible();
      expect(screen.getByRole('button', { name: /nearest to index/ })).toBeVisible();
      await act(async () => vi.advanceTimersByTimeAsync(1000));
      expect(screen.queryByText(/Stale data · Updated/)).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('ignores a delayed BTC catalog during rapid switching and distinguishes empty and failed responses', async () => {
    let resolveBtc!: (value: ReturnType<typeof catalog>) => void;
    const { delta } = service();
    delta.catalog = (asset) => {
      if (asset === 'BTC') return new Promise((resolve) => { resolveBtc = resolve; });
      if (asset === 'ETH') return Promise.resolve(catalog(asset, [], false));
      return Promise.reject(new Error('Exchange unavailable'));
    };
    render(<MarketPulsePage deltaService={delta} />);
    fireEvent.click(screen.getByRole('button', { name: 'BTC/USD' }));
    fireEvent.click(screen.getByRole('button', { name: 'ETH/USD' }));
    await waitFor(() => expect(screen.queryByRole('region', { name: /ETH Derivatives/ })).toBeNull());
    await act(async () => resolveBtc(catalog('BTC', [iso(Date.now() + 1000)])));
    expect(screen.queryByRole('region', { name: /Derivatives .*Delta India/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'BNB/USD' }));
    const bnb = within(screen.getByRole('region', { name: 'BNB Derivatives · Delta India' }));
    expect(await bnb.findByText('Delta India market data unavailable.')).toBeVisible();
    expect(bnb.getByRole('button', { name: 'Retry' })).toBeVisible();
  });
});

describe('Market Pulse', () => {
  it('places the Nifty market insights after the analysis cards and before the heatmaps', async () => {
    render(<MarketPulsePage
      service={{ loadSnapshot: async () => createDashboardFixture() }} />);

    await screen.findByRole('region', { name: 'Global Indices' });
    const dashboard = screen.getByRole('main');
    const rows = Array.from(dashboard.children);
    expect(rows[0]).toHaveClass('mp-overview');
    expect(rows[1]).toHaveClass('mp-nifty-analysis');
    expect(within(rows[1].children[0] as HTMLElement).getByRole('region', { name: 'Nifty 50 Intraday' })).toBeVisible();
    expect(rows[1].children[1]).toHaveClass('mp-index-panel');
    expect(rows[2]).toHaveClass('mp-nifty-insights');
    expect(rows[2].firstElementChild).toBe(screen.getByRole('region', { name: 'NIFTY 50 Movement' }));
    expect(rows.map((row) => within(row as HTMLElement).getAllByRole('heading', { level: 2 })
      .map((heading) => heading.textContent))).toEqual([
      ['Global Indices', 'Indian Indices', 'Commodities', 'Crypto', 'Forex', 'U.S. Treasury Yields'],
      ['Nifty 50 Intraday', 'NIFTY 50 options chain'],
      ['NIFTY 50 Movement', 'Market Breadth', 'Futures Market Depth'],
      ['Indian Stock Heatmap', 'US Stock Heatmap'],
      ['Top News', 'Upcoming Events'],
      ['Market TV'],
    ]);
    expect(rows[4]).toHaveClass('mp-row', 'mp-news-events');
  });

  it('switches movement, breadth and the futures book together and clears unsupported selections', async () => {
    const catalog = parseDirectory(fallbackIndices.map(index => index.id === 'sensex'
      ? { ...index, insights: { constituents: true, history: false, futuresDepth: true, depthStream: false } } : index));
    const contract = { key: 'BSE_FO|100', expiry: '2099-12-30', label: 'SENSEX FUT' };
    const fetcher = vi.fn(async (url: string) => {
      if (url.endsWith('/sensex/constituents')) return Response.json([
        { symbol: 'TESTBSE', name: 'Test', instrumentKey: 'BSE_EQ|IN0000000001', quote: { value: 54, changePercent: 2 } },
        { symbol: 'SECOND', name: 'Second', instrumentKey: 'BSE_EQ|IN0000000002', quote: null },
      ]);
      if (url.endsWith('/sensex/futures')) return Response.json([contract]);
      if (url.endsWith('/sensex/depth?contract=BSE_FO%7C100')) return Response.json({
        ...contract, bids: [{ price: 83001, quantity: 10 }], asks: [],
      });
      return Response.json([]);
    });
    vi.stubGlobal('fetch', fetcher);
    try {
      const view = render(<MemoryRouter><MarketPulsePage indexCatalog={catalog} /></MemoryRouter>);
      const indices = within(screen.getByRole('region', { name: 'Indian Indices' }));
      fireEvent.click(indices.getByText('Sensex'));
      const movement = within(await screen.findByRole('region', { name: 'Sensex Movement' }));
      expect(await movement.findByText('TESTBSE')).toBeVisible();
      expect(movement.getByRole('button', { name: '1W' })).toBeDisabled();
      const breadth = within(screen.getByRole('region', { name: 'Market Breadth' }));
      expect(breadth.getByText('1 of 2 available')).toBeVisible();
      expect(breadth.getByText('Advancing').nextElementSibling).toHaveTextContent('1');
      expect(await screen.findByRole('table', { name: 'Futures order book' })).toHaveTextContent('83,001.00');
      expect(screen.getByText('SENSEX FUT')).toBeVisible();
      fireEvent.click(indices.getByText('India VIX'));
      expect(await screen.findByRole('region', { name: 'India VIX Movement' })).toBeVisible();
      expect(screen.queryByText('TESTBSE')).toBeNull();
      expect(screen.queryByText('SENSEX FUT')).toBeNull();
      expect(screen.getByText('Futures depth unavailable for India VIX.')).toBeVisible();
      expect(fetcher.mock.calls.some(([url]) => /sensex\/constituent-history|india-vix\/(constituents|futures)/.test(url))).toBe(false);
      view.unmount();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('resizes the six overview cards together with pointer and keyboard input', async () => {
    render(<MarketPulsePage />);
    const handle = screen.getByRole('separator', { name: 'Resize market overview cards' });
    const overview = document.getElementById(handle.getAttribute('aria-controls')!)!;
    const chartHandle = screen.getByRole('separator', { name: 'Resize chart and options cards' });
    await within(overview).findByText('$1.1498');
    expect(within(overview).getAllByRole('region')).toHaveLength(6);
    expect(overview.lastElementChild).toBe(handle);
    expect(handle).toHaveAttribute('aria-valuenow', '0');

    fireEvent.keyDown(chartHandle, { key: 'ArrowDown' });
    fireEvent.keyDown(handle, { key: 'ArrowUp' });
    expect(handle).toHaveAttribute('aria-valuenow', '-24');
    expect(overview.style.getPropertyValue('--mp-overview-extra-height')).toBe('-24px');

    overview.style.setProperty('--mp-card-rows', '2');
    const pointer = { pointerId: 1, button: 0 };
    fireEvent.pointerDown(handle, { ...pointer, clientY: 100 });
    fireEvent.pointerMove(handle, { ...pointer, clientY: 244 });
    fireEvent.pointerUp(handle, pointer);
    expect(handle).toHaveAttribute('aria-valuenow', '48');
    expect(overview.style.getPropertyValue('--mp-overview-extra-height')).toBe('48px');

    fireEvent.keyDown(handle, { key: 'End' });
    expect(handle).toHaveAttribute('aria-valuenow', handle.getAttribute('aria-valuemax'));
    fireEvent.keyDown(handle, { key: 'Home' });
    expect(handle).toHaveAttribute('aria-valuenow', handle.getAttribute('aria-valuemin'));
    expect(chartHandle).toHaveAttribute('aria-valuenow', '24');
  });

  it('prefixes overview prices with the quote currency at the instrument precision', async () => {
    const quote: UpstoxQuote = { id: 'usd-inr', value: 92.98, timestamp: Date.now(), unit: 'INR',
      marketState: 'UNKNOWN', sessionChange: null, sessionChangePercent: null };
    render(<MarketPulsePage
      brentService={{ ...unavailableBrent, loadQuote: async () => brentQuote }}
      upstoxService={{ ...unavailableUpstox, loadQuotes: async () => ({
        revision: 1, connection: 'CONNECTED', freshnessMs: 90_000, quotes: [
          quote,
          { ...quote, id: 'wti', value: 80.19, unit: 'USD/bbl' },
          { ...quote, id: 'gold', value: 122250, unit: 'INR/10 g' },
        ],
      }) }} />);

    const forex = within(await screen.findByRole('region', { name: 'Forex' }));
    expect(await forex.findByText('₹92.9800')).toBeVisible();
    expect(await forex.findByText('$1.1498')).toBeVisible();
    expect(forex.getByText('$1.3134')).toBeVisible();
    const commodities = within(screen.getByRole('region', { name: 'Commodities' }));
    expect(commodities.getByText('$80.19')).toBeVisible();
    expect(commodities.getByText('$92.94')).toBeVisible();
    expect(commodities.getByText('₹1,22,250')).toBeVisible();
  });

  it('keeps headings outside the keyboard-scrollable quote lists and quotes all twelve crypto assets in USD', async () => {
    const assets = ['BTC', 'ETH', 'USDT', 'BNB', 'USDC', 'XRP', 'SOL', 'TRX', 'HYPE', 'ZEC', 'DOGE', 'LINK'];
    render(<>
      <style>{readFileSync('src/styles/market-pulse.css', 'utf8')}</style>
      <MarketPulsePage />
    </>);

    for (const name of ['Forex', 'Crypto', 'Commodities', 'Global Indices', 'Indian Indices', 'U.S. Treasury Yields']) {
      const section = await screen.findByRole('region', { name });
      expect(section).toHaveClass('mp-quotes');
      const panel = within(section);
      const scroll = panel.getByRole('group', { name: `${name} quotes` });
      expect(getComputedStyle(scroll).blockSize).toBe('calc(3 * var(--mp-quote-row-height) + var(--mp-overview-extra-height, 0px))');
      expect(scroll).toHaveAttribute('tabindex', '0');
      const list = panel.getByRole('list');
      expect(scroll).toContainElement(list);
      expect(within(list).getAllByRole('listitem').every((row) => row.classList.contains('mp-quote-row'))).toBe(true);
      expect(within(list).queryByRole('button', { name: /quote status/ })).toBeNull();
      expect(panel.getAllByRole('button', { name: /quote status/ })).toEqual([cardInfo(name)]);
      expect(section.querySelector('.mp-panel-icon')).toContainElement(cardInfo(name));
      expect(section.querySelectorAll('.mp-panel-head svg')).toHaveLength(1);
      expect(scroll).not.toContainElement(panel.getByRole('heading', { name }));
    }
    expect(screen.queryByRole('region', { name: 'Crude Oil' })).not.toBeInTheDocument();
    const crypto = within(screen.getByRole('group', { name: 'Crypto quotes' }));
    expect(await crypto.findAllByRole('listitem')).toHaveLength(12);
    for (const asset of assets) expect(crypto.getByText(`${asset}/USD`)).toBeInTheDocument();
  });

  it('shows card quote details on hover, focus and touch, and dismisses with Escape', async () => {
    render(<MarketPulsePage />);
    await screen.findByRole('region', { name: 'Crypto' });
    const status = cardInfo('Crypto');
    expect(status).toHaveAccessibleName('Crypto quote status: Unavailable');
    fireEvent.pointerOver(status, { pointerType: 'mouse' });
    expect(screen.getByRole('tooltip')).toHaveTextContent('BTC/USD');
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(status).toHaveAttribute('aria-expanded', 'false');

    act(() => status.focus());
    expect(status).toHaveFocus();
    expect(status).toHaveAccessibleDescription(/Unavailable.*CoinGecko.*As-of time unavailable/);
    fireEvent.keyDown(status, { key: 'Escape' });
    expect(screen.queryByRole('tooltip')).toBeNull();
    expect(status).toHaveFocus();

    act(() => status.blur());
    fireEvent.pointerOver(status, { pointerType: 'touch' });
    expect(screen.queryByRole('tooltip')).toBeNull();
    fireEvent.pointerDown(status, { pointerType: 'touch' });
    fireEvent.pointerUp(status, { pointerType: 'touch' });
    fireEvent.click(status);
    expect(screen.getByRole('tooltip')).toBeVisible();
    fireEvent.pointerDown(document.body, { pointerType: 'touch' });
    expect(screen.queryByRole('tooltip')).toBeNull();
  });

  it('shows a signed crypto price change next to its parenthesized percentage', async () => {
    render(<MarketPulsePage cryptoService={{
      loadAssets: async () => ['BTC'],
      loadQuotes: async () => new Map([['BTC', { value: 95, timestamp: Date.now(), change24h: -5 }]]),
    }} />);
    const card = within(await screen.findByRole('region', { name: 'Crypto' }));
    const change = await card.findByText('−5.00 (−5.00%)');
    expect(change).toHaveClass('mp-down');
    expect(change.querySelector('.mp-direction')).toBeNull();
    expect(change).toHaveTextContent('24-hour change');
  });

  it('uses exchange session dates and preserves the quote as-of time across refresh and heartbeat', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-11-25T10:00:00+05:30'));
      const timestamp = '2026-11-24T20:55:00.000Z';
      const reliance: UpstoxQuote = {
        id: 'reliance', value: 1489.75, timestamp: Date.parse('2026-11-25T03:46:00Z'),
        session: '2026-11-25', marketState: 'CLOSED', unit: 'INR',
        delivery: 'STREAM', sessionChange: -12, sessionChangePercent: -0.8,
      };
      const aapl = { id: 'aapl', label: 'AAPL', group: 'us-stocks' as const, unit: 'USD' as const,
        value: 200, precision: 2, sessionChangePercent: -0.5, timestamp,
        timed: true, name: 'Apple', exchange: 'NASDAQ', low: null, high: null };
      const closed: UpstoxSnapshot = {
        connection: 'CONNECTED', revision: 1, freshnessMs: 90_000, quotes: [reliance],
      };
      let handlers!: UpstoxHandlers;
      render(<MarketPulsePage service={{ loadSnapshot: async () => createDashboardFixture() }}
        upstoxService={{ ...unavailableUpstox, loadQuotes: async () => closed,
          subscribe: (next) => { handlers = next; return () => {}; } }}
        watchlistService={{ ...demoWatchlist, load: async () => ({ enabled: true,
          rows: [{ ...aapl, status: 'Closed', quote: aapl }] }) }} />);
      await act(async () => {});
      const india = within(screen.getByRole('region', { name: 'Indian Stock Heatmap' }));
      const us = within(screen.getByRole('region', { name: 'US Stock Heatmap' }));
      expect(india.getByText('INR')).toBeVisible();
      expect(us.getByText('USD')).toBeVisible();
      expect(india.getByText('25 Nov 2026')).toHaveAttribute('datetime', '2026-11-25');
      expect(us.getByText('24 Nov 2026')).toHaveAttribute('datetime', '2026-11-24');
      expect(us.getByRole('link', { name: 'Twelve Data' })).toBeVisible();
      expect(india.getByRole('link', { name: 'Upstox' })).toBeVisible();

      const status = india.getByRole('button', { name: 'Indian Stock Heatmap quote status: Mixed statuses' });
      fireEvent.click(status);
      expect(screen.getByRole('tooltip')).toHaveTextContent('Market closed, Unavailable');
      const quoteTime = () => within(screen.getByRole('tooltip')).getByText('09:16:00 IST').closest('time')?.dateTime;
      const asOf = quoteTime();
      fireEvent.keyDown(status, { key: 'Escape' });

      vi.setSystemTime(Date.now() + 1_000);
      await act(async () => handlers.onOpen());
      act(() => handlers.quotes({ ...closed, revision: 2 }));
      fireEvent.click(status);
      expect(quoteTime()).toBe(asOf);
      fireEvent.keyDown(status, { key: 'Escape' });

      act(() => handlers.quoteUpdate({ ...closed, revision: 3, quotes: [
        { ...reliance, id: 'hdfcbank', session: '2026-11-24', timestamp: Date.parse(timestamp) },
      ] }));
      expect(india.getByText('Mixed sessions')).toBeVisible();
      expect(india.getByText('Times vary')).toBeVisible();
      fireEvent.click(status);
      expect(screen.getByRole('tooltip')).toHaveTextContent('Quote times vary');
      fireEvent.keyDown(status, { key: 'Escape' });
      act(() => india.getByRole('link', { name: /HDFCBANK/ }).focus());
      expect(screen.getByRole('tooltip')).toHaveTextContent('Session 24 Nov 2026');
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows unknown as-of times and uses Delayed only for an explicit timed feed delay', async () => {
    const quote: UpstoxQuote = {
      id: 'spx', value: 7257.67, timestamp: null, marketState: 'UNKNOWN', delivery: 'SNAPSHOT',
      sessionChange: null, sessionChangePercent: null,
    };
    const stock = { id: 'aapl', label: 'AAPL', group: 'us-stocks' as const, unit: 'USD' as const, value: 200,
      precision: 2, sessionChangePercent: -0.5, timestamp: '2025-11-17T15:00:00Z',
      timed: true, name: 'Apple', exchange: 'NASDAQ', low: null, high: null };
    render(<MarketPulsePage
      watchlistService={{ ...demoWatchlist, load: async () => ({ enabled: true, rows: [
        { ...stock, status: 'Delayed', quote: stock },
        { id: 'msft', label: 'MSFT', group: 'us-stocks', status: 'As reported',
          quote: { ...stock, id: 'msft', label: 'MSFT', timed: false } },
      ] }) }}
      upstoxService={{ ...unavailableUpstox,
        loadQuotes: async () => ({ connection: 'CONNECTED', revision: 1, freshnessMs: 90_000, quotes: [quote] }) }} />);
    const indices = within(await screen.findByRole('region', { name: 'Global Indices' }));
    expect(await indices.findByText('7,257.67')).toBeVisible();
    const status = cardInfo('Global Indices');
    fireEvent.click(status);
    expect(quoteStatusDetails('S&P 500')).toHaveTextContent('Stale');
    expect(quoteStatusDetails('S&P 500')).toHaveTextContent('As-of time unavailable');
    expect(quoteStatusDetails('S&P 500').querySelector('time')).toBeNull();
    fireEvent.keyDown(status, { key: 'Escape' });
    const msft = screen.getByRole('link', { name: /MSFT/ });
    act(() => msft.focus());
    expect(screen.getByRole('tooltip')).toHaveTextContent('As-of time unavailable');
    expect(screen.getByRole('tooltip')).toHaveTextContent('Session 17 Nov 2025');
    fireEvent.keyDown(msft, { key: 'Escape' });
    act(() => screen.getByRole('link', { name: /AAPL/ }).focus());
    expect(screen.getByRole('tooltip')).toHaveTextContent('As of 17 Nov 2025 · 20:30:00 IST');
  });

  it('loads the selected metal contract instead of its sparkline and follows expiry rolls', async () => {
    const start = Date.parse('2026-11-20T10:00:00+05:30');
    const gold: UpstoxQuote = {
      id: 'gold', instrumentKey: 'MCX_FO|495213', expiry: '2026-12-04', unit: 'INR/10 g',
      value: 122250, sessionChange: null, sessionChangePercent: null, timestamp: start, marketState: 'OPEN',
      sparkline: [{ timestamp: new Date(start).toISOString(), value: 122250 }],
    };
    const snapshot = (revision: number, quote: UpstoxQuote): UpstoxSnapshot =>
      ({ revision, quotes: [quote], freshnessMs: 90_000, connection: 'CONNECTED' });
    const path = '/api/v1/market/upstox/mcx/history?instrumentKey=MCX_FO%7C';
    const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async url => {
      if (!String(url).startsWith(path)) return Response.json([]);
      const params = new URL(String(url), 'http://localhost').searchParams;
      const instrumentKey = params.get('instrumentKey'), expiry = params.get('expiry');
      const open = instrumentKey === gold.instrumentKey ? 122200 : 125950;
      const count = instrumentKey === gold.instrumentKey ? 200 : 1;
      return Response.json({ instrumentKey, expiry, observedAt: start + count * 60_000,
        candles: Array.from({ length: count }, (_, i) => ({
          start: start + i * 60_000, open, high: open + 60, low: open - 10, close: open + 50,
        })) });
    });
    try {
      let handlers!: UpstoxHandlers;
      render(<MarketPulsePage upstoxService={{
        ...unavailableUpstox, loadQuotes: async () => snapshot(1, gold),
        subscribe: next => { handlers = next; return () => {}; },
      }} />);
      const button = await screen.findByRole('button', { name: 'Gold · MCX' });
      expect(fetcher.mock.calls.some(([url]) => String(url).startsWith(path))).toBe(false);
      fireEvent.click(button);
      const label = 'Gold · MCX 1-minute candlestick chart';
      expect(await screen.findByRole('group', { name: label })).toBeVisible();
      expect(series.setData.mock.lastCall?.[0]).toHaveLength(200);
      expect(series.setData.mock.lastCall?.[0][0]).toEqual({
        time: start / 1000, open: 122200, high: 122260, low: 122190, close: 122250,
      });
      expect(scale.setVisibleLogicalRange).toHaveBeenLastCalledWith({ from: 40, to: 212 });
      act(() => handlers.quoteUpdate(snapshot(2, { ...gold, instrumentKey: 'MCX_FO|559933', expiry: '2027-02-05', value: 126000 })));
      expect(await screen.findByRole('group', { name: label })).toBeVisible();
      expect(button).toHaveAttribute('aria-pressed', 'true');
      expect(series.setData).toHaveBeenLastCalledWith([
        { time: start / 1000, open: 125950, high: 126010, low: 125940, close: 126000 },
      ]);
      expect(fetcher.mock.calls.map(([url]) => url).filter(url => String(url).startsWith(path))).toEqual([
        path + '495213&expiry=2026-12-04&range=minute', path + '559933&expiry=2027-02-05&range=minute',
      ]);
    } finally { fetcher.mockRestore(); }
  });

  it('shows independent MCX rows and replaces the price and change together on a contract roll', async () => {
    const now = Date.now();
    const snapshot = (revision: number, ...quotes: UpstoxQuote[]): UpstoxSnapshot =>
      ({ revision, quotes, freshnessMs: 90_000, connection: 'CONNECTED' });
    const gold: UpstoxQuote = {
      id: 'gold', instrumentKey: 'MCX_FO|495213', contractSymbol: 'GOLD FUT 04 DEC 26', expiry: '2026-12-04',
      value: 122250, previousClose: 122000, sessionChange: 250, sessionChangePercent: 0.2,
      timestamp: now - 1000, marketState: 'OPEN', unit: 'INR/10 g', delivery: 'STREAM',
      sparkline: [{ timestamp: new Date(now - 60_000).toISOString(), value: 122100 },
        { timestamp: new Date(now - 1000).toISOString(), value: 122250 }],
    };
    const silver: UpstoxQuote = {
      id: 'silver', instrumentKey: 'MCX_FO|495214', contractSymbol: 'SILVER FUT 04 DEC 26', expiry: '2026-12-04',
      value: 145150, sessionChange: null, sessionChangePercent: null,
      timestamp: now - 1000, marketState: 'OPEN', unit: 'INR/kg', delivery: 'SNAPSHOT',
    };
    const copper: UpstoxQuote = {
      id: 'copper', instrumentKey: 'MCX_FO|578634', contractSymbol: 'COPPER FUT 30 NOV 26', expiry: '2026-11-30',
      value: null, sessionChange: null, sessionChangePercent: null, timestamp: null, marketState: 'UNKNOWN',
      unit: 'INR/kg', freshness: 'UNAVAILABLE',
    };
    let handlers!: UpstoxHandlers;
    render(<MarketPulsePage upstoxService={{
      ...unavailableUpstox, loadQuotes: async () => snapshot(1, gold, silver, copper),
      subscribe: (next) => { handlers = next; return () => {}; },
    }} />);
    const panel = within(await screen.findByRole('region', { name: 'Commodities' }));
    expect(panel.getAllByRole('listitem').map((item) => item.querySelector('.mp-quote-label > button')?.textContent))
      .toEqual(['Oil (WTI)', 'Brent Crude Oil', 'Gold · MCX', 'Silver · MCX', 'Copper · MCX']);
    const row = (metal: string) => panel.getByText(`${metal} · MCX`).closest('li')!;
    expect(await within(row('Gold')).findByText('₹1,22,250')).toBeVisible();
    expect(panel.queryByText(/₹\/|· Exp/)).not.toBeInTheDocument();
    expectQuoteStatus('Commodities', 'Silver · MCX', 'Snapshot');
    expect(row('Silver').querySelector('polyline')).toBeNull();
    expectQuoteStatus('Commodities', 'Copper · MCX', 'Unavailable');
    expect(panel.queryByText('12,348')).toBeNull();

    act(() => handlers.quoteUpdate(snapshot(2, { ...copper, value: 1133.05, timestamp: now,
      marketState: 'CLOSED', freshness: 'MARKET_CLOSED', delivery: 'SNAPSHOT' })));
    expect(within(row('Copper')).getByText('₹1,133.05')).toBeVisible();
    expectQuoteStatus('Commodities', 'Copper · MCX', 'Market closed');
    expect(within(row('Silver')).getByText('₹1,45,150')).toBeVisible();

    const nextGold: UpstoxQuote = { ...gold, instrumentKey: 'MCX_FO|559933', contractSymbol: 'GOLD FUT 05 FEB 27',
      expiry: '2027-02-05', value: null, previousClose: null, sessionChange: null, sessionChangePercent: null,
      timestamp: null, sparkline: [], freshness: 'UNAVAILABLE' };
    act(() => handlers.quoteUpdate(snapshot(4, nextGold)));
    expect(within(row('Gold')).queryByText('₹1,22,250')).toBeNull();
    expect(within(row('Gold')).queryByText('+0.20%')).toBeNull();
    expect(row('Gold').querySelector('polyline')).toBeNull();
    expect(within(row('Gold')).queryByText(/· Exp/)).not.toBeInTheDocument();
    act(() => handlers.quoteUpdate(snapshot(3, { ...gold, value: 123000, timestamp: now })));
    expect(within(row('Gold')).queryByText('₹1,23,000')).toBeNull();
    expectQuoteStatus('Commodities', 'Gold · MCX', 'Unavailable');

    act(() => handlers.quoteUpdate(snapshot(5, { ...nextGold, value: 126000, previousClose: 125000,
      sessionChange: 1000, sessionChangePercent: 0.8, timestamp: now - 120_000, freshness: 'STALE' })));
    expect(within(row('Gold')).getByText('₹1,26,000')).toBeVisible();
    expect(within(row('Gold')).getByText('1,000 (0.80%)')).toBeVisible();
    expectQuoteStatus('Commodities', 'Gold · MCX', 'Stale');
    expect(row('Gold').querySelector('polyline')).toBeNull();
  });

  it('shows the Brent quote when candles are unavailable and keeps the last price during an outage', async () => {
    let handlers: UpstoxHandlers | undefined;
    const currentBrent = { ...brentQuote, sourceTimestamp: new Date(Date.now() - 5_000).toISOString(),
      evaluatedAt: new Date().toISOString(), transport: 'WEBSOCKET' as const };
    const loadQuote = vi.fn<BrentDataService['loadQuote']>().mockResolvedValueOnce(currentBrent)
      .mockRejectedValue(new Error('Offline'));
    const loadHistory = vi.fn(unavailableBrent.loadHistory);
    render(<MarketPulsePage brentService={{ loadQuote, loadHistory }}
      upstoxService={{ ...unavailableUpstox, subscribe: (next) => { handlers = next; return () => {}; } }} />);

    const panel = within(await screen.findByRole('region', { name: 'Commodities' }));
    const brent = within((await panel.findByText('$92.94')).closest('li')!);
    const price = brent.getByText('$92.94').parentElement;
    expect(brent.getByText('USD/bbl')).toHaveClass('mp-sr-only');
    const change = brent.getByText('−2.23 (−2.34%)');
    expect(change).toBeVisible();
    expect(price?.nextElementSibling).toBe(change);
    expect(panel.queryAllByText(/^(Prev\. close|Open|High|Low)$/)).toHaveLength(0);
    expect(brent.queryByText('95.17')).not.toBeInTheDocument();
    const status = cardInfo('Commodities');
    fireEvent.click(status);
    const details = quoteStatusDetails('Brent Crude Oil');
    expect(details).toHaveTextContent('Live');
    expect(details).toHaveTextContent('Last trade');
    expect(details.querySelector('time')).toHaveAttribute('datetime', currentBrent.sourceTimestamp);
    fireEvent.keyDown(status, { key: 'Escape' });
    expect(brent.getByText('Brent Crude Oil')).toBeVisible();
    expect(brent.getByRole('button', { name: 'Brent Crude Oil' })).toHaveAttribute('aria-pressed', 'false');
    expect(change.nextElementSibling).toBeNull();
    expect(panel.getByText('Oil (WTI)')).toBeVisible();
    expect(panel.queryByText(/EIA/)).toBeNull();

    act(() => handlers?.onError());
    expectQuoteStatus('Commodities', 'Brent Crude Oil', 'Reconnecting');
    expect(brent.getByText('$92.94')).toBeVisible();

    act(() => handlers?.brentQuote?.({ ...currentBrent, price: 92.99, marketStatus: 'CLOSED', dataStatus: 'DELAYED' }));
    expect(brent.getByText('$92.99')).toBeVisible();
    expectQuoteStatus('Commodities', 'Brent Crude Oil', 'Market closed');
    expect(loadHistory).toHaveBeenCalledWith('5m', '5D', expect.any(AbortSignal));
  });

  it('retries pending Brent history and retains the latest IST session with multiple bars', async () => {
    vi.useFakeTimers();
    try {
      const candle = (timestamp: string, close: number) => ({ timestamp, open: close, high: close, low: close,
        close, volume: null, complete: true });
      const loadHistory = vi.fn<BrentDataService['loadHistory']>()
        .mockResolvedValueOnce({ candles: [], pending: true, partial: true })
        .mockResolvedValueOnce({ pending: false, partial: false, candles: [
          candle('2026-11-27T18:30:00Z', 94),
          candle('2026-11-27T18:25:00Z', 90),
          candle('2026-11-26T18:25:00Z', 88),
          candle('2026-11-27T18:20:00Z', 92),
        ] }).mockRejectedValue(new Error('Offline'));
      render(<MarketPulsePage service={{ loadSnapshot: async () => createDashboardFixture() }}
        brentService={{ loadQuote: async () => brentQuote, loadHistory }} />);
      await act(async () => {});

      const panel = within(screen.getByRole('region', { name: 'Commodities' }));
      const brentRow = panel.getByText('Brent Crude Oil').closest('li')!;
      await act(() => vi.advanceTimersByTimeAsync(20_000));
      const status = cardInfo('Commodities');
      fireEvent.click(status);
      expect(screen.getByRole('tooltip')).toHaveTextContent('Session 27 Nov 2026');
      fireEvent.keyDown(status, { key: 'Escape' });

      await act(() => vi.advanceTimersByTimeAsync(60_000));
      expect(loadHistory).toHaveBeenCalledTimes(3);
      expect(within(brentRow).getByText('$92.94')).toBeVisible();
      fireEvent.click(status);
      expect(screen.getByRole('tooltip')).toHaveTextContent('Session 27 Nov 2026');
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows a Brent skeleton before the first response and an unavailable state on error', async () => {
    let fail: (error: Error) => void = () => {};
    const loadQuote = () => new Promise<BrentQuote>((_resolve, reject) => { fail = reject; });
    render(<MarketPulsePage brentService={{ ...unavailableBrent, loadQuote }} />);
    const panel = within(await screen.findByRole('region', { name: 'Commodities' }));
    const row = panel.getByText('Brent Crude Oil').closest('li');
    expect(row).toHaveAttribute('aria-busy', 'true');
    await act(async () => fail(new Error('Offline')));
    expect(row).not.toHaveAttribute('aria-busy');
    expectQuoteStatus('Commodities', 'Brent Crude Oil', 'Unavailable');
    expect(panel.queryByText('USD/bbl')).toBeNull();
  });

  it('keeps the newest Brent source timestamp when evaluation times disagree', () => {
    const earlier = { ...brentQuote, sourceTimestamp: '2026-11-24T07:59:00.000Z', evaluatedAt: '2026-11-24T08:01:00.000Z' };
    expect(newerBrentQuote(brentQuote, earlier)).toBe(brentQuote);
    expect(newerBrentQuote(earlier, brentQuote)).toBe(brentQuote);
    expect(newerBrentQuote(brentQuote, { ...earlier, sourceTimestamp: null })).toBe(brentQuote);
  });

  it('links watchlist tiles to stock pages and keeps quote status accessible on the dashboard', async () => {
    const timestamp = '2025-11-17T15:00:00Z';
    const history = vi.fn(async () => [{ timestamp, value: 197 }, { timestamp: '2025-11-17T15:05:00Z', value: 200 }]);
    render(<MarketPulsePage watchlistService={{
      history,
      load: async () => ({ enabled: true, rows: [
        { id: 'spx', label: 'S&P 500', group: 'global', status: 'Unavailable', quote: null },
        { id: 'aapl', label: 'AAPL', group: 'us-stocks', status: 'Latest', quote: {
          id: 'aapl', label: 'AAPL', group: 'us-stocks', value: 200, unit: 'USD', precision: 2,
          sessionChangePercent: 1.25, name: 'Apple Inc', exchange: 'NASDAQ', low: 197, high: 201, timestamp, timed: true,
        } },
      ] }),
    }} />);
    const indices = within(await screen.findByRole('region', { name: 'Global Indices' }));
    expect(cardInfo('Global Indices')).toHaveAttribute('data-status', 'Unavailable');
    expect(indices.queryByText(/6,602/)).toBeNull();
    const heatmap = within(screen.getByRole('region', { name: 'US Stock Heatmap' }));
    const tile = await heatmap.findByRole('link', { name: /AAPL.*1\.25%/ });
    const status = heatmap.getByRole('button', { name: 'US Stock Heatmap quote status: Snapshot' });
    expect(status).toHaveAttribute('data-status', 'Snapshot');
    expect(heatmap.getAllByRole('button')).toEqual([status]);
    expect(status.closest('.mp-panel-head')).not.toBeNull();
    expect(tile).toHaveAttribute('href', '/stocks/us/aapl');
    expect(tile).not.toHaveAttribute('aria-expanded');
    expect(history).not.toHaveBeenCalled();
  });

  it('links nine Indian stock tiles to detail pages and streams Upstox price changes', async () => {
    const now = Date.now();
    const reliance: UpstoxQuote = {
      id: 'reliance', value: 1489.75, unit: 'INR', timestamp: now, marketState: 'OPEN', delivery: 'STREAM',
      sessionChange: 12, sessionChangePercent: 0.81,
    };
    const snapshot: UpstoxSnapshot = {
      revision: 1, connection: 'CONNECTED', freshnessMs: 90_000, quotes: [reliance],
    };
    const loadStockHistory = vi.fn(async () => [
      { timestamp: new Date(now - 60_000).toISOString(), value: 1477.75 },
      { timestamp: new Date(now).toISOString(), value: 1489.75 },
    ]);
    let handlers!: UpstoxHandlers;
    render(<MarketPulsePage upstoxService={{
      ...unavailableUpstox, loadQuotes: async () => snapshot, loadStockHistory,
      subscribe: (next) => { handlers = next; return () => {}; },
    }} />);

    const heatmap = within(await screen.findByRole('region', { name: 'Indian Stock Heatmap' }));
    const tile = await heatmap.findByRole('link', { name: /RELIANCE.*0\.81%/ });
    expect(heatmap.getAllByRole('listitem')).toHaveLength(9);
    expect(tile).toHaveTextContent('₹1,489.75');
    expect(tile).toHaveTextContent('+0.81%');
    const status = heatmap.getByRole('button', { name: 'Indian Stock Heatmap quote status: Mixed statuses' });
    expect(heatmap.getAllByRole('button')).toEqual([status]);
    expect(status.closest('.mp-panel-head')).not.toBeNull();
    expect(tile).toHaveAttribute('href', '/stocks/nse-reliance');
    expect(tile).not.toHaveAttribute('aria-expanded');
    expect(heatmap.getByRole('link', { name: 'HDFCBANK' })).toHaveAttribute('href', '/stocks/nse-hdfcbank');

    act(() => handlers.quoteUpdate({ ...snapshot, revision: 2,
      quotes: [{ ...reliance, value: 1466.5, sessionChangePercent: -0.76 }] }));
    expect(tile).toHaveTextContent('₹1,466.50');
    expect(tile).toHaveTextContent('−0.76%');
    expect(tile.closest('li')).toHaveClass('mp-heat-negative');
    expect(status).toBeVisible();
    expect(loadStockHistory).not.toHaveBeenCalled();
    const us = within(screen.getByRole('region', { name: 'US Stock Heatmap' }));
    expect(await us.findByText('AAPL')).toBeVisible();
    expect(us.queryByText('RELIANCE')).toBeNull();
  });

  it('updates order, area and displayed changes together when the dashboard range changes', async () => {
    const timestamp = '2026-11-25T18:00:00Z';
    const loadHistory = vi.fn(async (id: string) => [
      { timestamp: '2026-11-20T12:00:00Z', value: id === 'aapl' || id === 'reliance' ? 100 : 80 },
    ]);
    const usRows = ['aapl', 'nvda'].map((id, index) => {
      const stock = { id, label: id.toUpperCase(), group: 'us-stocks' as const, unit: 'USD' as const,
        value: 100, precision: 2, timestamp, timed: true, sessionChangePercent: index ? +1 : -4,
        name: id, exchange: 'NASDAQ', low: null, high: null };
      return { ...stock, status: 'Latest' as const, quote: stock };
    });
    const indianRows = ([
      { id: 'reliance', label: 'RELIANCE', name: 'Reliance Industries' },
      { id: 'hdfcbank', label: 'HDFCBANK', name: 'HDFC Bank' },
    ] as const).map((row, index) => ({ ...row, group: 'indian-stocks' as const, status: 'Market closed' as const,
      quote: { id: row.id, value: 100, timestamp: Date.parse(timestamp), marketState: 'CLOSED' as const,
        sessionChangePercent: index ? +1 : -4, sessionChange: null },
    }));
    const maps = (range: '1D' | '1W') => <>
      <IndianStockHeatmap range={range} rows={indianRows} revision={0} loadHistory={loadHistory}
        loading={false} failed={false} retry={() => {}} />
      <MarketHeatmap range={range} rows={usRows} revision={0} loadHistory={loadHistory} />
    </>;
    const view = render(maps('1D'));

    const us = within(await screen.findByRole('region', { name: 'US Stock Heatmap' }));
    const india = within(screen.getByRole('region', { name: 'Indian Stock Heatmap' }));
    function checkTiles(card: typeof us, first: RegExp, second: RegExp) {
      const tiles = within(card.getByRole('list')).getAllByRole('link');
      expect(tiles[0]).toHaveAccessibleName(first);
      expect(tiles[1]).toHaveAccessibleName(second);
      const area = (tile: HTMLElement) => {
        const style = tile.closest('li')!.style;
        return parseFloat(style.width) * parseFloat(style.height);
      };
      expect(area(tiles[0])).toBeGreaterThan(area(tiles[1]));
    }
    checkTiles(us, /AAPL.*−4\.00%/, /NVDA.*\+1\.00%/);
    checkTiles(india, /RELIANCE.*−4\.00%/, /HDFCBANK.*\+1\.00%/);
    expect(loadHistory).not.toHaveBeenCalled();

    view.rerender(maps('1W'));
    const compact = await us.findByRole('link', { name: /AAPL.*1W change 0\.00%/ });
    checkTiles(us, /NVDA.*\+25\.00%/, /AAPL.*0\.00%/);
    checkTiles(india, /HDFCBANK.*\+25\.00%/, /RELIANCE.*0\.00%/);
    expect(compact).toHaveAttribute('href', '/stocks/us/aapl');
    act(() => compact.focus());
    expect(screen.getByRole('tooltip')).toHaveTextContent('100.00 USD');
    expect(screen.getByRole('tooltip')).toHaveTextContent('1W change 0.00%');
    expect(screen.getByRole('tooltip')).toHaveTextContent('Snapshot');
    fireEvent.keyDown(compact, { key: 'Escape' });
    expect(screen.queryByRole('tooltip')).toBeNull();

    view.rerender(maps('1D'));
    checkTiles(us, /AAPL.*−4\.00%/, /NVDA.*\+1\.00%/);
  });

  it('streams the Indian indices including India VIX and merges Nifty candles across a snapshot race and reconnect', async () => {
    const start = Date.parse('2026-11-23T04:30:00Z');
    const quote = (id: string, value: number) => ({
      id, value, timestamp: start, marketState: 'CLOSED' as const, sessionChange: null, sessionChangePercent: null,
    });
    const additionalIndices = [
      ['nifty-next-50', 'Nifty Next 50', 1001],
      ['nifty-500-value-50', 'Nifty 500V', 1002],
      ['nifty-it', 'Nifty IT', 1003],
      ['nifty-fmcg', 'Nifty FMCG', 1004],
      ['nifty-pharma', 'Nifty Pharma', 1005],
      ['nifty-metal', 'Nifty Metal', 1006],
      ['nifty-oil-and-gas', 'Nifty Oil & Gas', 1007],
      ['nifty-auto', 'Nifty Auto', 1008],
      ['fin-nifty', 'Fin Nifty', 1009],
    ] as const;
    const snapshot: UpstoxSnapshot = {
      revision: 2, connection: 'CONNECTED', freshnessMs: 90_000,
      quotes: [
        quote('nifty-50', 25101), quote('bank-nifty', 51200), quote('sensex', 80123),
        quote('india-vix', 14.87), quote('nifty-midcap-100', 54290), quote('nifty-smallcap-100', 17642),
        ...additionalIndices.map(([id, , price]) => quote(id, price)),
      ],
    };
    const bar = (minute: number, close: number, revision: number, provisional = false) => ({
      start: start + minute * 60_000, open: 25090, high: 25110, low: 25080, close, provisional, revision,
    });
    const history: UpstoxHistory = { session: '2026-11-23', candles: [bar(0, 25100, 2), bar(1, 25101, 3, true)], warmupCandles: [] };
    let handlers!: UpstoxHandlers;
    let resolveQuotes!: (snapshot: UpstoxSnapshot) => void;
    let resolveHistory!: (snapshot: UpstoxHistory) => void;
    const loadQuotes = vi.fn<UpstoxDataService['loadQuotes']>()
      .mockImplementationOnce(() => new Promise((resolve) => { resolveQuotes = resolve; }))
      .mockResolvedValueOnce(snapshot)
      .mockResolvedValue({ ...snapshot, revision: 5, quotes: [quote('nifty-50', 25107), ...snapshot.quotes.slice(1)] });
    const loadHistory = vi.fn<UpstoxDataService['loadHistory']>()
      .mockImplementationOnce(() => new Promise((resolve) => { resolveHistory = resolve; }))
      .mockResolvedValueOnce(history)
      .mockResolvedValue({ session: history.session, candles: [bar(1, 25103, 4), bar(2, 25107, 5)] });
    render(<MarketPulsePage service={{ loadSnapshot: async () => createDashboardFixture() }}
      upstoxService={{ loadQuotes, loadHistory, subscribe: (next) => { handlers = next; return () => {}; } }} />);
    const chart = within(await screen.findByRole('region', { name: 'Nifty 50 Intraday' }));
    expect(chart.getByRole('heading').closest('section')).toHaveAttribute('aria-busy', 'true');
    expect(chart.getByRole('heading').closest('section')?.querySelector('.mp-nifty-grid')).toHaveAttribute('aria-hidden', 'true');
    expect(charts().getByRole('button', { name: 'Fit chart' })).toBeDisabled();
    await act(async () => {
      handlers.quotes(snapshot);
      handlers.candles(history);
      resolveQuotes({ ...snapshot, revision: 1, quotes: [quote('nifty-50', 25099)] });
      resolveHistory({ session: history.session, candles: [bar(1, 25099, 1)] });
    });
    const indian = within(screen.getByRole('region', { name: 'Indian Indices' }));
    for (const [label, price] of [
      ['Nifty 50', '25,101.00'], ['Bank Nifty', '51,200.00'], ['Sensex', '80,123.00'],
      ['India VIX', '14.87'], ['Nifty Midcap 100', '54,290.00'], ['Nifty Smallcap 100', '17,642.00'],
      ...additionalIndices.map(([, label, price]) => [label, price.toLocaleString('en-IN', { minimumFractionDigits: 2 })]),
    ]) {
      const row = indian.getByText(label).closest('li')!;
      expect(within(row).getByText(price)).toBeVisible();
      expectQuoteStatus('Indian Indices', label, 'Market closed');
      expect(row.querySelector('polyline')).toBeNull();
    }
    expect(within(indian.getAllByRole('listitem')[0]).getByText('India VIX')).toBeVisible();
    expect(indian.getAllByRole('listitem').slice(6).map((row) => within(row).getByRole('button').textContent))
      .toEqual(additionalIndices.map(([, label]) => label));
    expect(screen.queryByRole('region', { name: 'Other Assets' })).toBeNull();
    const plot = chart.getByRole('group', { name: 'Nifty 50 1-minute candlestick chart' });
    const values = chart.getByRole('status', { name: 'Nifty 50 candle values' });
    fireEvent.keyDown(plot, { key: 'End' });
    expect(values).toHaveTextContent('C 25,101.00');
    expect(values).toHaveTextContent('Provisional');

    await act(async () => {
      handlers.quoteUpdate({ ...snapshot, revision: 4, quotes: [quote('nifty-50', 25105)] });
      handlers.quoteUpdate({ ...snapshot, revision: 3, quotes: [
        quote('bank-nifty', 51203),
        { ...quote('nifty-midcap-100', 54561.45), sessionChangePercent: 0.5 },
      ] });
    });
    expect(indian.getByText('25,105.00')).toBeVisible();
    expect(indian.getByText('51,203.00')).toBeVisible();
    const midcapRow = within(indian.getByText('Nifty Midcap 100').closest('li')!);
    expect(midcapRow.getByText('54,561.45')).toBeVisible();
    expect(midcapRow.getByText('271.45 (0.50%)')).toBeVisible();
    await act(async () => handlers.onError());
    expect(indian.getByText('25,105.00')).toBeVisible();
    await act(async () => handlers.onOpen());
    expect(loadQuotes).toHaveBeenCalledTimes(3);
    expect(loadHistory).toHaveBeenCalledTimes(3);
    expect(indian.getByText('25,107.00')).toBeVisible();
    expect(series.update).toHaveBeenCalledWith({ time: start / 1000 + 60, open: 25090,
      high: 25110, low: 25080, close: 25103 }, false);
    expect(series.update).toHaveBeenLastCalledWith({ time: start / 1000 + 120, open: 25090,
      high: 25110, low: 25080, close: 25107 }, false);
    fireEvent.keyDown(plot, { key: 'End' });
    expect(values).toHaveTextContent('C 25,107.00');
    fireEvent.keyDown(plot, { key: 'ArrowLeft' });
    expect(values).toHaveTextContent('C 25,103.00');
    expect(values).not.toHaveTextContent('Provisional');
  });

  it('isolates missing Upstox access and never reuses fixture values for the index panels', async () => {
    render(<MarketPulsePage />);
    const indian = within(await screen.findByRole('region', { name: 'Indian Indices' }));
    expect(cardInfo('Indian Indices')).toHaveAttribute('data-status', 'Unavailable');
    expect(indian.queryByText('25,423.20')).toBeNull();
    expect(await within(screen.getByRole('region', { name: 'Nifty 50 Intraday' })).findByText('Chart history unavailable for Nifty 50.')).toBeVisible();
    expect(screen.getByRole('region', { name: 'Crypto' })).toBeVisible();
    expect(screen.getByRole('region', { name: 'Upcoming Events' })).toBeVisible();
  });

  it('shows live Indian index quotes with clock skew and uses the latest Nifty quote above the minute chart', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const session = '2026-11-30';
      const now = Date.parse(`${session}T13:46:56+05:30`);
      vi.setSystemTime(now);
      const start = Date.parse(`${session}T13:46:00+05:30`);
      const nifty: UpstoxQuote = { id: 'nifty-50', session, value: 25_950, timestamp: start + 30_000,
        marketState: 'OPEN', delivery: 'STREAM', sessionChange: 342.8, sessionChangePercent: 1.34 };
      const snapshot: UpstoxSnapshot = {
        revision: 1, connection: 'CONNECTED', freshnessMs: 90_000, quotes: [nifty],
      };
      const candle = { start, open: 25_950, high: 25_952, low: 25_949, close: 25_951.7,
        provisional: false, revision: 1 };
      let handlers!: UpstoxHandlers;
      render(<MarketPulsePage service={{ loadSnapshot: async () => createDashboardFixture() }}
        upstoxService={{ ...unavailableUpstox,
        loadQuotes: async () => snapshot,
        loadHistory: async () => ({ session, previousClose: 25_607.2, candles: [candle] }),
        subscribe: (next) => { handlers = next; return () => {}; },
      }} />);
      const indian = within(await screen.findByRole('region', { name: 'Indian Indices' }));
      const panel = screen.getByRole('region', { name: 'Nifty 50 Intraday' });
      const summary = within(panel.querySelector<HTMLElement>('.mp-chart-summary')!);
      expect(summary.getByText('25,950.00')).toBeVisible();
      expect(within(panel).queryByText(/^Quote\s*·/)).toBeNull();

      const tick = { ...nifty, timestamp: now + 21_000 };
      await act(async () => handlers.quoteUpdate({ ...snapshot, revision: 2, quotes: [
        { ...tick, value: 25_954.1, sessionChange: 346.9, sessionChangePercent: 1.35 },
        { ...tick, id: 'bank-nifty', value: 64_096.55 },
        { ...tick, id: 'sensex', value: 84_633.76 },
        { ...tick, id: 'india-vix', value: 16.19 },
      ] }));
      for (const index of ['Nifty 50', 'Bank Nifty', 'Sensex', 'India VIX']) {
        expectQuoteStatus('Indian Indices', index, 'Live');
      }
      expect(indian.getByText('25,954.10')).toBeVisible();
      const chart = within(panel);
      const updatedSummary = within(panel.querySelector<HTMLElement>('.mp-chart-summary')!);
      expect(updatedSummary.getByText('25,954.10')).toBeVisible();
      expect(updatedSummary.getByText(/\+346\.90 \(\+1\.35%\)/)).toBeVisible();
      const live = updatedSummary.getByRole('button', { name: 'Nifty 50 quote status: Live' });
      expect(live.previousElementSibling).toHaveTextContent('+346.90 (+1.35%)');

      const plot = chart.getByRole('group', { name: 'Nifty 50 1-minute candlestick chart' });
      fireEvent.keyDown(plot, { key: 'End' });
      expect(chart.getByRole('status', { name: 'Nifty 50 candle values' })).toHaveTextContent('C 25,951.70');
    } finally {
      vi.useRealTimers();
    }
  });

  it('updates GIFT Nifty and USD/INR independently, with snapshot fallback and reconnect recovery', async () => {
    const now = Date.now();
    const gift: UpstoxQuote = {
      id: 'gift-nifty', value: 26100.5, timestamp: now - 120_000, unit: 'points',
      marketState: 'UNKNOWN', sessionChange: null, sessionChangePercent: null, freshnessMs: 300_000, delivery: 'SNAPSHOT',
    };
    const usd: UpstoxQuote = {
      id: 'usd-inr', value: 93.125, timestamp: now - 2_000, unit: 'INR',
      marketState: 'UNKNOWN', sessionChange: null, sessionChangePercent: null, freshnessMs: 180_000, delivery: 'STREAM',
    };
    const snapshot = (revision: number, ...quotes: UpstoxQuote[]): UpstoxSnapshot =>
      ({ revision, quotes, freshnessMs: 90_000, connection: 'CONNECTED' });
    const giftTick = { ...gift, delivery: 'STREAM' as const, value: 26104, timestamp: now - 10_000 };
    let handlers!: UpstoxHandlers;
    const loadQuotes = vi.fn<UpstoxDataService['loadQuotes']>()
      .mockResolvedValueOnce(snapshot(1, gift))
      .mockResolvedValue(snapshot(5, gift, { ...usd, value: 93.13, timestamp: now }));
    render(<MarketPulsePage
      watchlistService={{ ...demoWatchlist, load: async () => ({ enabled: true, rows: [
        { id: 'gift-nifty', label: 'GIFT Nifty', group: 'global', status: 'Unavailable', quote: null },
        { id: 'spx', label: 'S&P 500', group: 'global', status: 'Unavailable', quote: null },
      ] }) }}
      upstoxService={{ ...unavailableUpstox, loadQuotes, subscribe: (next) => { handlers = next; return () => {}; } }} />);
    const indices = within(await screen.findByRole('region', { name: 'Global Indices' }));
    expect(indices.getAllByText('GIFT Nifty')).toHaveLength(1);
    expect(await indices.findByText('S&P 500')).toBeVisible();
    const giftRow = () => within(indices.getByText('GIFT Nifty').closest('li')!);
    const forex = within(screen.getByRole('region', { name: 'Forex' }));
    const usdRow = () => within(forex.getByText('USD/INR').closest('li')!);
    expect(await giftRow().findByText('26,100.50')).toBeVisible();
    expectQuoteStatus('Global Indices', 'GIFT Nifty', 'Snapshot');
    expectQuoteStatus('Forex', 'USD/INR', 'Unavailable');
    expect(forex.queryByText('88.47')).toBeNull();

    await act(async () => handlers.quoteUpdate(snapshot(2, usd)));
    expect(usdRow().getByText('₹93.1250')).toBeVisible();
    expect(usdRow().getByText('INR per USD')).toBeInTheDocument();
    expectQuoteStatus('Forex', 'USD/INR', 'Live');
    expect(giftRow().getByText('26,100.50')).toBeVisible();
    await act(async () => {
      handlers.quoteUpdate(snapshot(3, giftTick));
      handlers.quoteUpdate(snapshot(4, { ...gift, value: 26102 }));
    });
    expect(giftRow().getByText('26,104.00')).toBeVisible();
    expectQuoteStatus('Global Indices', 'GIFT Nifty', 'Live');
    expect(usdRow().getByText('₹93.1250')).toBeVisible();
    const usdStatus = cardInfo('Forex');
    fireEvent.click(usdStatus);
    expect(screen.getByRole('tooltip').querySelector('time'))
      .toHaveAttribute('datetime', new Date(now - 2_000).toISOString());

    fireEvent.keyDown(usdStatus, { key: 'Escape' });
    await act(async () => handlers.onError());
    expectQuoteStatus('Forex', 'USD/INR', 'Reconnecting');
    expect(usdRow().getByText('₹93.1300')).toBeVisible();
    await act(async () => handlers.onOpen());
    expect(giftRow().getByText('26,104.00')).toBeVisible();
    expect(usdRow().getByText('₹93.1300')).toBeVisible();
    expect(upstoxStatus(snapshot(6, gift), gift, now + 180_000, false)).toBe('Stale');
    expect(upstoxStatus(snapshot(6, usd), usd, now + 178_000, false)).toBe('Stale');
  });

  it('shows Forex quotes without loading charts', async () => {
    const quote: UpstoxQuote = { id: 'usd-inr', value: 92.98, timestamp: Date.now(), unit: 'INR',
      marketState: 'UNKNOWN', sessionChange: 0.5, sessionChangePercent: 0.54, delivery: 'SNAPSHOT' };
    const loadUsdInrHistory = vi.fn(async () => ({ session: null, candles: [] }));
    render(<MarketPulsePage upstoxService={{ ...unavailableUpstox,
      loadQuotes: async () => ({ revision: 1, connection: 'CONNECTED', freshnessMs: 90_000, quotes: [quote] }),
      loadUsdInrHistory,
    }} />);
    const forex = await screen.findByRole('region', { name: 'Forex' });
    expect(await within(forex).findByText('₹92.9800')).toBeVisible();
    expect(within(forex).getByText('0.5000 (0.54%)')).toHaveClass('mp-change', 'mp-up');
    expect(within(forex).getByText('EUR/USD')).toBeVisible();
    expect(forex.querySelector('.mp-quote-spark')).toBeNull();
    expect(loadUsdInrHistory).not.toHaveBeenCalled();
  });

  it('charts Nasdaq snapshot OHLC and merges the live tick into the selected timeframe', async () => {
    const start = Date.parse('2026-11-20T15:00:00Z');
    const candles = [
      { start, open: 100, high: 105, low: 99, close: 104 },
      { start: start + 300_000, open: 104, high: 106, low: 101, close: 102 },
      { start: start + 370_000, open: 107, high: 107, low: 107, close: 107 },
    ];
    const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async url => Response.json(
      String(url) === '/api/global-indices' ? [{ id: 'nasdaq-100', value: 107, previousClose: 100,
        timestamp: start + 370_000, candles, points: [{ timestamp: new Date(start).toISOString(), value: 104 }] }] : [],
    ));
    try {
      render(<MarketPulsePage />);
      fireEvent.click(await screen.findByRole('button', { name: 'Nasdaq 100' }));
      expect(await screen.findByRole('group', { name: 'Nasdaq 100 5-minute candlestick chart' })).toBeVisible();
      expect(series.setData).toHaveBeenLastCalledWith([
        { time: start / 1000, open: 100, high: 105, low: 99, close: 104 },
        { time: start / 1000 + 300, open: 104, high: 107, low: 101, close: 107 },
      ]);
      fireEvent.change(screen.getByRole('combobox', { name: 'Chart timeframe' }), { target: { value: '15m' } });
      expect(series.setData).toHaveBeenLastCalledWith([
        { time: start / 1000, open: 100, high: 107, low: 99, close: 107 },
      ]);
    } finally { fetcher.mockRestore(); }
  });

  it('shows all twelve global indices in order and keeps snapshots usable without Upstox', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async url => Response.json(
      String(url) === '/api/global-indices'
        ? [{ id: 'kospi', value: 4950, previousClose: 5000, timestamp: Date.now(), points: [] }] : [],
    ));
    try {
      render(<MarketPulsePage upstoxService={unavailableUpstox} />);
      const panel = within(await screen.findByRole('region', { name: 'Global Indices' }));
      expect(await panel.findByText('4,950.00')).toBeVisible();
      expect(panel.getAllByRole('button', { pressed: false }).map(button => button.textContent)).toEqual([
        'GIFT Nifty', 'S&P 500', 'Nasdaq 100', 'FTSE 100', 'DAX', 'Nikkei 225',
        'Dow Jones', 'Hang Seng', 'Shanghai', 'KOSPI', 'CAC 40', 'S&P/ASX 200',
      ]);
      expect(panel.getByText(/50.00 .*1.00%/)).toHaveClass('mp-down');
      const kospi = panel.getByRole('button', { name: 'KOSPI' });
      fireEvent.click(kospi);
      expect(kospi).toHaveAttribute('aria-pressed', 'true');
    } finally { fetcher.mockRestore(); }
  });

  it('renders partial Upstox index quotes and uses the WTI candle session for quote freshness', async () => {
    const timestamp = Date.now() - 5_000;
    const spx: UpstoxQuote = {
      id: 'spx', value: 7257.67, timestamp, unit: 'points', marketState: 'UNKNOWN',
      sessionChange: null, sessionChangePercent: null, delivery: 'SNAPSHOT',
    };
    const wti: UpstoxQuote = { ...spx, id: 'wti', value: 80.19, unit: 'USD/bbl', delivery: 'STREAM',
      sessionChange: 1.24, sessionChangePercent: 1.55 };
    let handlers!: UpstoxHandlers;
    render(<MarketPulsePage
      upstoxService={{ ...unavailableUpstox,
        loadQuotes: async () => ({ revision: 2, connection: 'CONNECTED', freshnessMs: 90_000, quotes: [spx, wti] }),
        subscribe: (next) => { handlers = next; return () => {}; },
      }} />);
    const indices = within(await screen.findByRole('region', { name: 'Global Indices' }));
    expect(await indices.findByText('7,257.67')).toBeVisible();
    expectQuoteStatus('Global Indices', 'S&P 500', 'Snapshot');
    for (const label of ['Nasdaq 100', 'FTSE 100', 'DAX', 'Nikkei 225', 'Dow Jones', 'Hang Seng', 'Shanghai', 'KOSPI', 'CAC 40', 'S&P/ASX 200']) {
      expectQuoteStatus('Global Indices', label, 'Unavailable');
    }
    const commodities = within(screen.getByRole('region', { name: 'Commodities' }));
    const oil = commodities.getByText('Oil (WTI)').closest('li')!;
    const oilRow = within(oil);
    const price = oilRow.getByText('$80.19').parentElement;
    const change = oilRow.getByText('1.24 (1.55%)');
    expect(oilRow.getByText('USD/bbl')).toHaveClass('mp-sr-only');
    expect(price?.nextElementSibling).toBe(change);
    expectQuoteStatus('Commodities', 'Oil (WTI)', 'Live');
    expect(oil.querySelector('.mp-spark')).toBeNull();
    const first = { start: Date.parse('2026-11-24T01:08:00+05:30'), open: 80.1, high: 80.19,
      low: 80.07, close: 80.15, provisional: false, revision: 3 };
    await act(async () => handlers.wtiCandles?.({ session: '2026-11-24',
      candles: [first, { ...first, start: first.start + 60_000, open: 80.19, close: 80.18, revision: 4 }] }));
    expect(oilRow.getByText('$80.19')).toBeVisible();
    fireEvent.click(cardInfo('Commodities'));
    expect(quoteStatusDetails('Oil (WTI)')).toHaveTextContent('Session 24 Nov 2026');
  });

  it('renders TradingView candles with visible gaps and fits the completed Nifty session', async () => {
    const session = '2026-11-20';
    const start = Date.parse(`${session}T09:15:00+05:30`);
    const payload = {
      instrumentId: 'nifty-50', interval: '1m', session,
      candles: [0, 1, 3, 4].map((minute) => ({
        start: start + 60_000 * minute, open: 25100, high: 25110, low: 25098, close: 25100 + minute,
        provisional: false, revision: minute + 1,
      })),
    };
    const dailyStart = Date.parse(`${session}T00:00:00+05:30`);
    const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      if (url === '/api/v1/market/upstox/nifty-50/candles') return Response.json(payload);
      if (url === '/api/v1/market/upstox/indices/nifty-50/daily') {
        return Response.json([{ ...payload.candles[0], start: dailyStart }]);
      }
      return Response.json([]);
    });
    try {
      let handlers!: UpstoxHandlers;
      render(<MarketPulsePage upstoxService={{ ...unavailableUpstox,
        loadHistory: upstoxDataService.loadHistory,
        subscribe: (next) => { handlers = next; return () => {}; },
        loadQuotes: async () => ({ revision: 4, connection: 'CONNECTED', freshnessMs: 90_000, quotes: [{
          id: 'nifty-50', marketState: 'CLOSED', value: 25104, timestamp: start + 240_000,
          sessionChange: null, sessionChangePercent: null,
        }] }),
      }} />);
      const chart = within(await screen.findByRole('region', { name: 'Nifty 50 Intraday' }));
      const plot = await chart.findByRole('group', { name: 'Nifty 50 1-minute candlestick chart' });
      expect(chart.queryByText(/Nov 20, 2026 · One-minute candles/)).not.toBeInTheDocument();
      expect(screen.queryByRole('link', { name: /TradingView Lightweight Charts/ })).not.toBeInTheDocument();
      const values = chart.getByRole('status', { name: 'Nifty 50 candle values' });
      const points = payload.candles.map(({ start, open, high, low, close }) => ({ time: start / 1000, open, high, low, close }));
      await waitFor(() => expect(series.setData).toHaveBeenLastCalledWith([
        ...points.slice(0, 2), { time: start / 1000 + 120 }, ...points.slice(2),
      ]));
      expect(timeline.setData.mock.lastCall?.[0].slice(0, 2)).toEqual([
        { time: start / 1000 + 300 }, { time: start / 1000 + 360 },
      ]);
      fireEvent.keyDown(plot, { key: 'End' });
      expect(values).toHaveTextContent('C 25,104.00');
      fireEvent.keyDown(plot, { key: 'Home' });
      expect(values).toHaveTextContent('C 25,100.00');
      const toolbar = within(screen.getByRole('group', { name: 'Chart controls' }));
      expect(toolbar.getAllByRole('combobox')).toEqual([
        toolbar.getByRole('combobox', { name: 'Chart timeframe' }),
      ]);
      const fit = toolbar.getByRole('button', { name: 'Fit chart' });
      const layout = toolbar.getByRole('button', { name: 'Layout' });
      expect(toolbar.getAllByRole('button')).toEqual([
        toolbar.getByRole('button', { name: 'Chart instrument' }), toolbar.getByRole('button', { name: 'Orders' }), toolbar.getByRole('button', { name: 'Indicators' }), layout, fit,
        toolbar.getByRole('button', { name: 'Fullscreen chart' }),
      ]);
      expect(layout.textContent).toBe('');
      expect(fit).toBeEnabled();
      expect(fit.textContent).toBe('');
      chartElement.mockReturnValue(plot);
      priceScale.applyOptions.mockClear();
      const pointer = { pointerId: 1, pointerType: 'mouse', button: 0, buttons: 1, isPrimary: true };
      fireEvent.pointerDown(plot, { ...pointer, clientX: 50, clientY: 50 });
      fireEvent.pointerMove(plot, { ...pointer, clientX: 51, clientY: 51 });
      expect(priceScale.applyOptions).not.toHaveBeenCalled();
      fireEvent.pointerMove(plot, { ...pointer, clientX: 80, clientY: 75 });
      expect(priceScale.applyOptions).toHaveBeenCalledExactlyOnceWith({ autoScale: false });
      fireEvent.pointerUp(plot, { ...pointer, buttons: 0 });
      chartElement.mockReset();
      scale.setVisibleLogicalRange.mockClear();
      priceScale.applyOptions.mockClear();
      fireEvent.click(fit);
      expect(scale.setVisibleLogicalRange).toHaveBeenCalledExactlyOnceWith({ from: 0, to: 7 });
      expect(priceScale.applyOptions).toHaveBeenCalledExactlyOnceWith({ autoScale: true });

      const missing = { ...payload.candles[1], start: start + 120_000, close: 25102, revision: 3 };
      const visible = { from: 1, to: 3 };
      scale.getVisibleLogicalRange.mockReturnValueOnce(visible);
      await act(async () => handlers.candles({ session, candles: [missing] }));
      const { open, high, low, close } = missing;
      expect(series.setData).toHaveBeenLastCalledWith([
        ...points.slice(0, 2), { time: start / 1000 + 120, open, high, low, close }, ...points.slice(2),
      ]);
      expect(scale.setVisibleLogicalRange).toHaveBeenLastCalledWith(visible);

      fireEvent.change(charts().getByRole('combobox', { name: 'Chart timeframe' }), { target: { value: '15m' } });
      expect(await chart.findByRole('group', { name: 'Nifty 50 15-minute candlestick chart' })).toBeVisible();
      expect(chart.queryByText(/Nov 20, 2026 · 15-minute candles/)).not.toBeInTheDocument();
      scale.setVisibleLogicalRange.mockClear();
      fireEvent.click(fit);
      expect(scale.setVisibleLogicalRange).toHaveBeenCalledExactlyOnceWith({ from: 0, to: 3 });

      fireEvent.change(charts().getByRole('combobox', { name: 'Chart timeframe' }), { target: { value: '1D' } });
      const daily = within(await screen.findByRole('region', { name: 'Nifty 50 Daily' }));
      await daily.findByRole('group', { name: 'Nifty 50 daily candlestick chart' });
      expect(timeline.setData.mock.lastCall?.[0].slice(0, 2)).toEqual([
        { time: Date.parse('2026-11-23T00:00:00+05:30') / 1000 },
        { time: Date.parse('2026-11-24T00:00:00+05:30') / 1000 },
      ]);
      expect(scale.setVisibleLogicalRange).toHaveBeenLastCalledWith({ from: 0, to: 3 });
    } finally {
      fetcher.mockRestore();
    }
  });

  it('switches cursor visuals in place while preserving candle hover and the live subscription', async () => {
    const session = '2026-11-20';
    const start = Date.parse(`${session}T09:15:00+05:30`);
    const first = { start, open: 25100, high: 25110, low: 25098, close: 25102, provisional: false, revision: 1 };
    const second = { ...first, start: start + 60_000, close: 25104, revision: 2 };
    let handlers!: UpstoxHandlers;
    const subscribe = vi.fn((next: UpstoxHandlers) => { handlers = next; return () => {}; });
    render(<MarketPulsePage upstoxService={{ ...unavailableUpstox, subscribe,
      loadHistory: async () => ({ session, candles: [first, second] }),
    }} />);
    const panel = within(await screen.findByRole('region', { name: 'Nifty 50 Intraday' }));
    const plot = await panel.findByRole('group', { name: 'Nifty 50 1-minute candlestick chart' });
    const dot = plot.querySelector('.mp-nifty-cursor-dot');
    const values = panel.getByRole('status', { name: 'Nifty 50 candle values' });
    const crosshair = chart.subscribeCrosshairMove.mock.lastCall?.[0];
    const hover = (time: number, x = 40) => act(() => crosshair({
      point: { x, y: 25 }, time: time / 1000, paneIndex: 0,
      sourceEvent: { clientX: x, clientY: 25, localX: x, localY: 25 },
    }));
    const tools = drawingTools();
    const cursor = (mode: string) => tools.getByRole('button', { name: new RegExp(`Cursor: ${mode}$`) });
    const item = (mode: string) => tools.getByRole('menuitemradio', { name: mode });
    expect(tools.getAllByRole('button').map((button) => button.title)).toEqual([
      'Cursor: Cross', 'Lines', 'Fibonacci tools', 'Shapes', 'Text', 'Positions', 'Ruler', 'Magnet',
      'Hide drawings', 'Lock drawings', 'Delete selected drawing',
    ]);
    expect(tools.getByRole('button', { name: 'Fibonacci tools' })).not.toHaveAttribute('aria-disabled');
    hover(first.start);
    expect(values).toHaveTextContent('C 25,102.00');
    expect(dot).not.toBeVisible();

    expect(chart.applyOptions).toHaveBeenCalledWith(expect.objectContaining({
      rightPriceScale: { borderVisible: false },
      timeScale: { borderVisible: false },
    }));
    for (const mock of [chart.applyOptions, chart.subscribeCrosshairMove, chart.unsubscribeCrosshairMove,
      chart.remove, scale.fitContent, scale.setVisibleLogicalRange, priceScale.applyOptions, series.setData, subscribe]) mock.mockClear();
    const magnet = tools.getByRole('button', { name: 'Magnet' });
    expect(magnet).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(magnet);
    expect(magnet).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(cursor('Cross'));
    expect(tools.getByRole('menuitemcheckbox', { name: 'Magnet' })).toHaveAttribute('aria-checked', 'true');
    expect(item('Cross')).toHaveAttribute('aria-checked', 'true');
    expect(item('Cross')).toHaveFocus();
    fireEvent.keyDown(item('Cross'), { key: 'ArrowDown' });
    expect(item('Dot')).toHaveFocus();
    fireEvent.click(item('Dot'));
    expect(cursor('Dot')).toHaveFocus();
    expect(chart.applyOptions).toHaveBeenLastCalledWith({ crosshair: { mode: CrosshairMode.Hidden } });
    hover(first.start);
    expect(values).toHaveTextContent('C 25,102.00');
    expect(dot).toBeVisible();
    expect(dot).toHaveStyle({ transform: 'translate(40px, 25px) translate(-50%, -50%)' });
    hover(first.start, 401);
    expect(dot).not.toBeVisible();
    act(() => crosshair({}));
    expect(values).toHaveTextContent('C 25,104.00');

    fireEvent.keyDown(cursor('Dot'), { key: 'ArrowDown' });
    expect(item('Dot')).toHaveAttribute('aria-checked', 'true');
    fireEvent.keyDown(item('Dot'), { key: 'Escape' });
    expect(tools.queryByRole('menu')).toBeNull();
    expect(cursor('Dot')).toHaveFocus();
    fireEvent.click(cursor('Dot'));
    fireEvent.pointerDown(plot);
    expect(tools.queryByRole('menu')).toBeNull();
    fireEvent.click(cursor('Dot'));
    fireEvent.click(item('Arrow'));
    hover(first.start);
    expect(values).toHaveTextContent('C 25,102.00');
    expect(dot).not.toBeVisible();

    fireEvent.click(cursor('Arrow'));
    fireEvent.click(item('Cross'));
    hover(first.start);
    expect(values).toHaveTextContent('C 25,102.00');
    expect(chart.applyOptions).toHaveBeenLastCalledWith({ crosshair: { mode: CrosshairMode.Magnet } });
    expect(chart.applyOptions).toHaveBeenCalledTimes(2);
    for (const mock of [chart.subscribeCrosshairMove, chart.unsubscribeCrosshairMove, chart.remove, scale.fitContent,
      scale.setVisibleLogicalRange, priceScale.applyOptions, series.setData, subscribe]) expect(mock).not.toHaveBeenCalled();

    await act(async () => handlers.candles({ session, candles: [{ ...second, close: 25106, revision: 3 }] }));
    act(() => crosshair({}));
    expect(values).toHaveTextContent('C 25,106.00');
    expect(series.update).toHaveBeenLastCalledWith(expect.objectContaining({ close: 25106 }), false);

    fireEvent.click(tools.getByRole('button', { name: 'Positions' }));
    const positions = within(tools.getByRole('menu', { name: 'Positions' }));
    expect(positions.getAllByRole('menuitem')).toHaveLength(2);
    expect(positions.getByRole('menuitem', { name: 'Long Position' })).toHaveFocus();
    fireEvent.click(positions.getByRole('menuitem', { name: 'Short Position' }));
    expect(plot).toHaveAttribute('data-drawing-tool', 'short');
    fireEvent.keyDown(plot, { key: 'Escape' });
    fireEvent.click(cursor('Cross'));
    fireEvent.click(tools.getByRole('menuitem', { name: 'Positions' }));
    fireEvent.click(tools.getByRole('menuitem', { name: 'Long Position' }));
    expect(plot).toHaveAttribute('data-drawing-tool', 'long');
    fireEvent.keyDown(plot, { key: 'Escape' });
    const ruler = tools.getByRole('button', { name: 'Ruler' });
    expect(ruler).not.toHaveAttribute('aria-haspopup');
    fireEvent.click(ruler);
    expect(tools.queryByRole('menu')).toBeNull();
    expect(ruler).toHaveAttribute('data-active', 'true');
    expect(plot).toHaveAttribute('data-drawing-tool', 'ruler');
    expect(panel.getByText('Choose the first point.')).toBeVisible();
    expect(plot).toHaveFocus();
    fireEvent.click(charts().getByRole('button', { name: 'Indicators' }));
    fireEvent.keyDown(charts().getByRole('combobox', { name: 'Search indicators' }), { key: 'Escape' });
    expect(charts().queryByRole('dialog', { name: 'Indicators' })).toBeNull();
    expect(panel.getByText('Choose the first point.')).toBeVisible();
    plot.focus();
    fireEvent.keyDown(plot, { key: 'Escape' });
    expect(panel.queryByText('Choose the first point.')).toBeNull();
    expect(ruler).toHaveAttribute('data-active', 'false');
    fireEvent.click(cursor('Cross'));
    fireEvent.click(tools.getByRole('menuitem', { name: 'Ruler' }));
    expect(tools.queryByRole('menu')).toBeNull();
    expect(plot).toHaveAttribute('data-drawing-tool', 'ruler');
    fireEvent.keyDown(plot, { key: 'Escape' });

    fireEvent.click(tools.getByRole('button', { name: 'Lines' }));
    const trend = tools.getByRole('menuitem', { name: 'Trend Line' });
    expect(trend).toHaveFocus();
    const lines = within(tools.getByRole('menu', { name: 'Lines' })).getAllByRole('menuitem');
    expect(lines.map((item) => item.querySelector('span')?.textContent)).toEqual([
      'Trend Line', 'Ray', 'Info Line', 'Extended Line', 'Trend Angle',
      'Horizontal Line', 'Horizontal Ray', 'Vertical Line', 'Cross Line',
    ]);
    expect(lines.map((item) => item.getAttribute('aria-keyshortcuts'))).toEqual([
      'Alt+T', null, null, null, null, 'Alt+H', 'Alt+J', 'Alt+V', 'Alt+C',
    ]);
    fireEvent.click(trend);
    expect(panel.getByText('Choose the first point.')).toBeVisible();
    expect(plot).toHaveFocus();
    fireEvent.keyDown(plot, { key: 'Escape' });
    expect(panel.queryByText('Choose the first point.')).toBeNull();
    expect(cursor('Cross')).toBeVisible();
    for (const [key, tool] of Object.entries({ t: 'trend', h: 'horizontalLine', j: 'horizontalRay', v: 'verticalLine', c: 'crossLine' })) {
      fireEvent.keyDown(plot, { key, altKey: true });
      expect(plot).toHaveAttribute('data-drawing-tool', tool);
      fireEvent.keyDown(plot, { key: 'Escape' });
    }
    fireEvent.click(tools.getByRole('button', { name: 'Lock drawings' }));
    fireEvent.keyDown(plot, { key: 'h', altKey: true });
    expect(plot).toHaveAttribute('data-drawing-tool', 'cursor');
  });

  it('keeps Magnet on across assets and cannot snap to the previous candle while the new asset loads', async () => {
    const session = '2026-11-20';
    const start = Date.parse(`${session}T09:15:00+05:30`);
    const oldCandle = { start, open: 100, high: 155, low: 60, close: 110, provisional: false, revision: 1 };
    const newCandle = { ...oldCandle, high: 150 };
    let resolveUsd!: (history: UpstoxHistory) => void;
    const usdHistory = new Promise<UpstoxHistory>((resolve) => { resolveUsd = resolve; });
    let handlers!: UpstoxHandlers;
    render(<MarketPulsePage upstoxService={{ ...unavailableUpstox,
      loadHistory: async () => ({ session, candles: [oldCandle] }), loadUsdInrHistory: () => usdHistory,
      subscribe: (next) => { handlers = next; return () => {}; },
    }} />);
    const tap = (plot: HTMLElement) => {
      const event = { pointerId: 1, isPrimary: true, button: 0, clientX: 30, clientY: 47 };
      fireEvent.pointerDown(plot, event);
      fireEvent.pointerUp(plot, event);
    };
    const nifty = within(await screen.findByRole('region', { name: 'Nifty 50 Intraday' }));
    const oldPlot = await nifty.findByRole('group', { name: 'Nifty 50 1-minute candlestick chart' });
    fireEvent.click(drawingTools().getByRole('button', { name: 'Magnet' }));
    fireEvent.click(drawingTools().getByRole('button', { name: 'Text' }));
    fireEvent.click(within(screen.getByRole('region', { name: 'Forex' })).getByRole('button', { name: 'USD/INR' }));
    const usdPanel = screen.getByRole('region', { name: 'USD/INR Intraday' });
    const usd = within(usdPanel);
    expect(usdPanel).toHaveAttribute('aria-busy', 'true');
    expect(oldPlot).not.toBeInTheDocument();
    await act(async () => handlers.candles({ session, candles: [{ ...oldCandle, revision: 2 }] }));
    tap(oldPlot);
    tap(usdPanel.querySelector<HTMLElement>('.mp-nifty-grid')!);
    expect(usd.queryByRole('form', { name: 'Chart note' })).toBeNull();

    await act(async () => resolveUsd({ session, candles: [newCandle] }));
    const plot = await usd.findByRole('group', { name: 'USD/INR 1-minute candlestick chart' });
    expect(drawingTools().getByRole('button', { name: 'Magnet' })).toHaveAttribute('aria-pressed', 'true');
    chart.chartElement.mockReturnValue(plot);
    scale.coordinateToTime.mockReturnValue(start / 1000);
    scale.timeToCoordinate.mockReturnValue(30);
    series.priceToCoordinate.mockImplementation((price: number) => 200 - price);
    series.coordinateToPrice.mockImplementation((y: number) => 200 - y);
    try {
      fireEvent.click(drawingTools().getByRole('button', { name: 'Text' }));
      tap(plot);
      const input = usd.getByRole('textbox', { name: 'Chart note' });
      expect(input).toHaveFocus();
      fireEvent.change(input, { target: { value: 'New instrument wick' } });
      fireEvent.click(usd.getByRole('button', { name: 'Add note' }));
      const primitive: ISeriesPrimitive = series.attachPrimitive.mock.lastCall?.[0];
      const context = { beginPath: vi.fn(), arc: vi.fn(), fill: vi.fn(), save: vi.fn(), restore: vi.fn(),
        fillRect: vi.fn(), strokeRect: vi.fn(), fillText: vi.fn(), measureText: () => ({ width: 100 }) };
      primitive.paneViews?.()[0].renderer()?.draw({
        useMediaCoordinateSpace: (draw: (scope: unknown) => void) => draw({ context, mediaSize: chart.paneSize() }),
      } as Parameters<IPrimitivePaneRenderer['draw']>[0]);
      expect(context.arc).toHaveBeenCalledExactlyOnceWith(30, 50, 3, 0, Math.PI * 2);
      expect(context.fillText).toHaveBeenCalledWith('New instrument wick', expect.any(Number), expect.any(Number), 100);
      fireEvent.change(charts().getByRole('combobox', { name: 'Chart timeframe' }), { target: { value: '5m' } });
      expect(await drawingTools().findByRole('button', { name: 'Magnet' })).toHaveAttribute('aria-pressed', 'true');
    } finally {
      for (const mock of [chart.chartElement, scale.coordinateToTime, scale.timeToCoordinate,
        series.priceToCoordinate, series.coordinateToPrice]) mock.mockReset();
    }
  });

  it('keeps drawing visibility and lock independent for each chart instrument', async () => {
    const session = '2026-11-20';
    const candles = [{ start: Date.parse(`${session}T09:15:00+05:30`), open: 100, high: 102, low: 99,
      close: 101, provisional: false, revision: 1 }];
    const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => Response.json(
      String(url).endsWith('/nse-reliance/minute') ? { instrumentId: 'reliance', interval: '1m', session, candles } : [],
    ));
    try {
      render(<MarketPulsePage upstoxService={{ ...unavailableUpstox, loadHistory: async () => ({ session, candles }) }} />);
      const lock = () => drawingTools().getByRole('button', { name: 'Lock drawings' });
      const visibility = (name: 'Hide' | 'Show') => drawingTools().getByRole('button', { name: `${name} drawings` });
      const unlock = () => drawingTools().getByRole('button', { name: 'Unlock drawings' });
      const select = pickInstrument;
      await charts().findByRole('group', { name: 'Nifty 50 1-minute candlestick chart' });
      fireEvent.click(lock());
      fireEvent.click(visibility('Hide'));
      expect(visibility('Show')).toHaveAttribute('aria-pressed', 'true');
      expect(unlock()).toHaveAttribute('aria-pressed', 'true');
      expect(drawingTools().getByRole('button', { name: 'Shapes' })).toHaveAttribute('aria-disabled', 'true');
      expect(drawingTools().getByRole('button', { name: 'Positions' })).toHaveAttribute('aria-disabled', 'true');
      expect(drawingTools().getByRole('button', { name: 'Ruler' })).not.toHaveAttribute('aria-disabled');
      select('reliance');
      await charts().findByRole('group', { name: 'RELIANCE 1-minute candlestick chart' });
      expect(lock()).toHaveAttribute('aria-pressed', 'false');
      fireEvent.click(visibility('Hide'));
      select('nifty-50');
      fireEvent.click(visibility('Show'));
      expect(unlock()).toHaveAttribute('aria-pressed', 'true');
      fireEvent.change(charts().getByRole('combobox', { name: 'Chart timeframe' }), { target: { value: '5m' } });
      expect(unlock()).toHaveAttribute('aria-pressed', 'true');
      select('reliance');
      expect(await charts().findByRole('button', { name: 'Show drawings' })).toHaveAttribute('aria-pressed', 'true');
      expect(lock()).toHaveAttribute('aria-pressed', 'false');
    } finally { fetcher.mockRestore(); }
  });

  it('labels an older chart session, then switches to the newer quote session with its own baseline', async () => {
    const makeHistory = (session: string, close: number, previousClose?: number): UpstoxHistory => ({
      session, previousClose, candles: [0, 1].map((minute) => ({
        start: Date.parse(`${session}T09:15:00+05:30`) + 60_000 * minute,
        open: close, low: close - 1, high: close + 1, close, provisional: false, revision: minute + 1,
      })),
    });
    const friday = makeHistory('2026-11-20', 25800.60);
    const monday = makeHistory('2026-11-23', 25349.65, 25800.60);
    let handlers!: UpstoxHandlers;
    render(<MarketPulsePage upstoxService={{ ...unavailableUpstox,
      loadHistory: async () => friday,
      loadQuotes: async () => ({ revision: 5, connection: 'CONNECTED', freshnessMs: 90_000, quotes: [{
        id: 'nifty-50', session: '2026-11-23', marketState: 'CLOSED', value: 25349.65, previousClose: 25800.60,
        timestamp: Date.parse('2026-11-23T16:00:00+05:30'), sessionChange: -450.95, sessionChangePercent: -1.75,
      }] }),
      subscribe: (next) => { handlers = next; return () => {}; },
    }} />);
    const panel = await screen.findByRole('region', { name: 'Nifty 50 Intraday' });
    const chart = within(panel);
    expect(await chart.findByText(/Previous session · Nov 20/)).toBeVisible();
    const summary = within(panel.querySelector<HTMLElement>('.mp-chart-summary')!);
    expect(summary.getByText('25,349.65')).toBeVisible();
    expect(summary.getByText(/450\.95.*1\.75%/)).toBeVisible();
    expect(summary.getByRole('button', { name: /Market closed/ })).toBeVisible();
    expect(chart.getByText('Nov 23 minute candles unavailable.')).toBeVisible();
    const plot = chart.getByRole('group', { name: 'Nifty 50 1-minute candlestick chart' });
    expect(chart.getByRole('status', { name: 'Nifty 50 candle values' })).toHaveTextContent('C 25,800.60');
    await act(async () => {
      handlers.candles(monday);
      handlers.candles(friday);
    });
    expect(chart.queryByText(/Previous session/)).toBeNull();
    expect(chart.queryByText(/minute candles unavailable/)).toBeNull();
    expect(chart.queryByText(/Nov 23, 2026 · One-minute candles/)).not.toBeInTheDocument();
    expect(chart.getByText(/450\.95.*1\.75%/)).toBeVisible();
    expect(plot).not.toBeInTheDocument();
    expect(chart.getByRole('status', { name: 'Nifty 50 candle values' })).toHaveTextContent('C 25,349.65');
  });

  it('decodes units, freshness and delivery from the Upstox API', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({
      revision: 1, freshnessMs: 90_000, connection: 'CONNECTED',
      quotes: [{ id: 'usd-inr', provider: 'Upstox', unit: 'INR', marketState: 'UNKNOWN', delivery: 'STREAM',
        value: 93.125, timestamp: 1795408200000, freshnessMs: 180_000 },
      { id: 'gold', provider: 'Upstox', unit: 'INR/10 g', marketState: 'CLOSED', delivery: 'SNAPSHOT',
        value: 122250, timestamp: 1795544694000, freshness: 'MARKET_CLOSED', session: '2026-11-24',
        instrumentKey: 'MCX_FO|495213', contractSymbol: 'GOLD FUT 04 DEC 26', expiry: '2026-12-04',
        sparkline: [{ start: 1795458600000, close: 122300 }, { start: 1795545000000, close: 130000 }] }],
    }));
    try {
      const snapshot = await upstoxDataService.loadQuotes(new AbortController().signal);
      expect(snapshot.quotes).toMatchObject([{ id: 'usd-inr', unit: 'INR', delivery: 'STREAM',
        value: 93.125, timestamp: 1795408200000, freshnessMs: 180_000 },
      { id: 'gold', instrumentKey: 'MCX_FO|495213', contractSymbol: 'GOLD FUT 04 DEC 26', expiry: '2026-12-04',
        freshness: 'MARKET_CLOSED', sparkline: [{ timestamp: new Date(1795458600000).toISOString(), value: 122300 }] }]);
    } finally {
      fetcher.mockRestore();
    }
  });

  it('requests Upstox stock history for the selected range and decodes close prices', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json([
      { timestamp: '2026-11-23T09:15:00+05:30', value: 1489.75 },
      { timestamp: '2026-11-23T09:16:00+05:30', value: null },
    ]));
    try {
      const points = await upstoxDataService.loadStockHistory('reliance', '1W', new AbortController().signal);
      expect(fetcher).toHaveBeenCalledWith('/api/v1/market/upstox/stocks/reliance/history?range=1W', expect.any(Object));
      expect(points).toEqual([{ timestamp: '2026-11-23T03:45:00.000Z', value: 1489.75 }]);
    } finally {
      fetcher.mockRestore();
    }
  });

  it('keeps quote age independent of stream activity and rejects history for an older IST session', () => {
    const quote = { id: 'nifty-50', value: 100, timestamp: 1000, marketState: 'OPEN' as const, delivery: 'STREAM' as const,
      sessionChange: null, sessionChangePercent: null };
    const snapshot: UpstoxSnapshot = { connection: 'CONNECTED', revision: 100, freshnessMs: 90_000, quotes: [quote] };
    expect(upstoxStatus(snapshot, quote, 2000, false)).toBe('Live');
    expect(upstoxStatus(snapshot, quote, 2000, true)).toBe('Reconnecting');
    expect(upstoxStatus(snapshot, { ...quote, delivery: 'SNAPSHOT' }, 2000, true)).toBe('Snapshot');
    expect(upstoxStatus(snapshot, { ...quote, timestamp: 32_000 }, 2_000, false)).toBe('Live');
    expect(upstoxStatus(snapshot, { ...quote, timestamp: 32_001 }, 2_000, false)).toBe('Stale');
    expect(upstoxStatus({ ...snapshot, revision: 101 }, quote, 91_000, true)).toBe('Stale');
    const candle = { start: 1000, revision: 100, open: 100, high: 100, low: 100, close: 100, provisional: false };
    const current = { session: '2026-11-23', candles: [candle] };
    expect(mergeUpstoxCandles(current, { session: '2026-11-20', candles: [{ ...candle, revision: 101 }] })).toBe(current);
  });

  it('omits Market Movers and Quick Tickers', async () => {
    render(<MarketPulsePage service={{ loadSnapshot: async () => createDashboardFixture() }} />);
    await screen.findByRole('region', { name: 'Crypto' });
    expect(screen.queryByRole('region', { name: 'Market Movers' })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Quick Tickers' })).toBeNull();
  });

  it('isolates demo snapshot failures and retries the snapshot from the affected card', async () => {
    const fixture = createDashboardFixture();
    let finishRefresh!: (snapshot: DashboardSnapshot) => void;
    const loadSnapshot = vi.fn<() => Promise<DashboardSnapshot>>()
      .mockRejectedValueOnce(new Error('unavailable'))
      .mockImplementationOnce(() => new Promise((resolve) => { finishRefresh = resolve; }));
    render(<MarketPulsePage service={{ loadSnapshot }} />);
    const forex = screen.getByRole('region', { name: 'Forex' });
    const news = screen.getByRole('region', { name: 'Top News' });
    const retry = await within(forex).findByRole('button', { name: 'Retry' });
    expect(within(forex).getByText('Could not load the market snapshot.')).toBeVisible();
    expect(within(news).getByText('No market headlines available.')).toBeVisible();

    fireEvent.click(retry);
    expect(forex).toHaveAttribute('aria-busy', 'true');
    expect(news).not.toHaveAttribute('aria-busy');
    await act(async () => finishRefresh({ ...fixture, asOf: '2025-11-17T10:03:18Z' }));
    expect(within(forex).getByText('$1.1498')).toBeVisible();
    expect(forex).not.toHaveAttribute('aria-busy');
    expect(loadSnapshot).toHaveBeenCalledTimes(2);
  });

  it('loads the latest Trading news, links to publishers, and retains headlines when a refresh fails', async () => {
    const initial = [
      { id: 'latest', title: 'Markets close higher', source: 'Example Markets',
        imageUrl: 'https://example.com/photo.jpg', articleUrl: 'https://example.com/markets', publishedAt: '2025-11-17T10:00:00Z' },
      { id: 'prior', title: 'Bonds gain', articleUrl: 'javascript:void(0)', publishedAt: '2025-11-17T09:00:00Z' },
      { id: 'invalid', title: 'Missing publication time', publishedAt: null },
    ];
    const responses = [Response.json(initial), Response.json({}, { status: 503 }), Response.json([])];
    const fetchNews = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) =>
      url === '/api/market-news/latest?size=5' ? responses.shift() ?? Response.json([]) : Response.json([]));
    try {
      const service = { loadSnapshot: async () => createDashboardFixture() };
      const view = render(<MarketPulsePage service={service}
        newsService={marketNewsDataService} />);
      const card = screen.getByRole('region', { name: 'Top News' });
      const news = within(card);
      expect(card).toHaveAttribute('aria-busy', 'true');
      expect(card.querySelectorAll('.mp-news-list li')).toHaveLength(5);
      const headline = await news.findByRole('link', { name: 'Markets close higher' });
      expect(headline).toHaveAttribute('href', 'https://example.com/markets');
      const photo = card.querySelector('img')!;
      expect(photo).toHaveAttribute('src', initial[0].imageUrl);
      fireEvent.error(photo);
      expect(photo).not.toBeVisible();
      expect(news.getByText('Example Markets')).toBeVisible();
      expect(news.getByText('Nov 17 15:30 IST')).toHaveAttribute('datetime', initial[0].publishedAt);
      expect(news.getAllByRole('listitem')[0]).toContainElement(headline);
      expect(news.getAllByRole('listitem')).toHaveLength(2);
      expect(news.getByText('Bonds gain').closest('a')).toBeNull();
      expect(fetchNews).toHaveBeenCalledWith('/api/market-news/latest?size=5', { signal: expect.any(AbortSignal) });

      view.rerender(<MarketPulsePage service={service}
        newsService={{ ...marketNewsDataService }} />);
      expect(headline).toBeVisible();
      expect(card).not.toHaveAttribute('aria-busy');
      expect(await news.findByText('News refresh failed. Showing the last loaded headlines.')).toBeVisible();
      expect(headline).toBeVisible();

      fireEvent.click(news.getByRole('button', { name: 'Retry' }));
      expect(await news.findByText('No market headlines available.')).toBeVisible();
      expect(news.queryByRole('link')).toBeNull();
    } finally {
      fetchNews.mockRestore();
    }
  });

  it('refreshes USD crypto prices independently and retains the last quote when refresh fails', async () => {
    vi.useFakeTimers();
    try {
      const timestamp = Date.now();
      const btc = { value: 65_600, timestamp, change24h: 2.5 };
      const eth = { value: 1_688.07, timestamp, change24h: 5.38 };
      const usdt = { value: 0.9987, timestamp, change24h: null };
      const loadQuotes = vi.fn<CryptoDataService['loadQuotes']>()
        .mockResolvedValueOnce(new Map<string, CryptoQuote>([['BTC', btc], ['ETH', eth], ['USDT', usdt]]))
        .mockResolvedValueOnce(new Map<string, CryptoQuote>([
          ['BTC', { ...btc, value: 61_000, timestamp: timestamp - 1 }], ['USDT', usdt],
        ]))
        .mockRejectedValueOnce(new Error('Offline'))
        .mockImplementation(async () => new Map([['BTC', { ...btc, value: 67_000, timestamp: Date.now() }]]));
      render(<MarketPulsePage cryptoService={{ loadAssets: async () => ['BTC', 'ETH', 'USDT'], loadQuotes }} />);
      await act(async () => {});
      const crypto = screen.getByRole('region', { name: 'Crypto' });
      const row = (label: string) => within(within(crypto).getByText(label).closest('li')!);
      expect(loadQuotes).toHaveBeenCalledWith(['BTC', 'ETH', 'USDT'], expect.any(AbortSignal));
      expect(row('BTC/USD').getByText('$65,600.00')).toBeVisible();
      expect(row('BTC/USD').getByText('1,600.00 (2.50%)')).toHaveClass('mp-up');
      expect(row('ETH/USD').getByText('$1,688.07')).toBeVisible();
      expect(row('USDT/USD').getByText('$0.9987')).toBeVisible();
      expect(row('USDT/USD').getByLabelText('Change unavailable')).toBeVisible();
      expect(crypto.querySelector('.mp-quote-spark')).toBeNull();
      expectQuoteStatus('Crypto', 'BTC/USD', 'Snapshot');
      const info = cardInfo('Crypto');
      fireEvent.click(info);
      expect(quoteStatusDetails('BTC/USD').querySelector('time')).toHaveAttribute('datetime', new Date(timestamp).toISOString());
      fireEvent.keyDown(info, { key: 'Escape' });

      await act(async () => vi.advanceTimersByTimeAsync(60_000));
      expect(row('BTC/USD').getByText('$65,600.00')).toBeVisible();
      expectQuoteStatus('Crypto', 'ETH/USD', 'Stale');
      expectQuoteStatus('Crypto', 'USDT/USD', 'Snapshot');
      await act(async () => vi.advanceTimersByTimeAsync(60_000));
      expectQuoteStatus('Crypto', 'USDT/USD', 'Stale');
      expect(row('ETH/USD').getByText('$1,688.07')).toBeVisible();

      await act(async () => fireEvent.click(within(crypto).getByRole('button', { name: 'Retry' })));
      expect(row('BTC/USD').getByText('$67,000.00')).toBeVisible();
      expectQuoteStatus('Crypto', 'BTC/USD', 'Snapshot');
      expect(loadQuotes).toHaveBeenCalledTimes(4);
    } finally {
      vi.useRealTimers();
    }
  });
});
