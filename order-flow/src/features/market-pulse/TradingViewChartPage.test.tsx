import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MarketPulseRoutes } from './MarketPulseRoutes';

vi.mock('@/components/market-pulse/NiftyCandlestickChart', () => ({
  NiftyCandlestickChart: ({ label, timeframe, candles }: {
    label: string; timeframe: string; candles: { close: number; volume?: number }[];
  }) => <output aria-label={label + ' ' + timeframe + ' plot'}>
    {candles.map(({ close, volume }) => close + '/' + (volume ?? '-')).join(',')}
  </output>,
}));

class ChartStream {
  static instances: ChartStream[] = [];
  readonly close = vi.fn();
  private handlers = new Map<string, (event: MessageEvent) => void>();
  onopen?: () => void;
  onerror?: () => void;
  constructor(readonly url: string) { ChartStream.instances.push(this); }
  addEventListener(name: string, handler: (event: MessageEvent) => void) { this.handlers.set(name, handler); }
  emit(name: string, data: unknown) { this.handlers.get(name)?.(new MessageEvent(name, { data: JSON.stringify(data) })); }
}

const endpoints = {
  minute: '/api/v1/market/upstox/nifty-50/candles',
  daily: '/api/v1/market/upstox/indices/nifty-50/daily',
  btc: '/api/v1/market/spot/I-BTC_INR/history?interval=15m&limit=350',
};
const openTime = (time: string) => Date.parse(`2026-11-30T${time}:00+05:30`);
const minute = (time: string, close: number, revision = 1) => ({
  start: openTime(time), open: 100, high: close + 1, low: 90, close, provisional: true, revision,
});
const nifty = (...candles: Array<ReturnType<typeof minute> & { volume?: number }>) =>
  ({ instrumentId: 'nifty-50', interval: '1m', session: '2026-11-30', candles });
const spotMarket = { pair: 'I-BTC_INR', asset: 'BTC', quoteCurrency: 'INR', tracked: true, history: true, primary: true };
const spotCandle = { pair: spotMarket.pair, interval: '15m', openTime: '2026-11-30T10:00:00Z',
  open: 500, high: 520, low: 480, close: 510, volume: '1250.25', completed: true };

function openChart(reply: (url: string, signal: AbortSignal) => unknown | Promise<unknown>) {
  vi.stubGlobal('fetch', vi.fn(async (url: string, { signal }: RequestInit) => Response.json(await (
    url === '/api/v1/market/spot' ? [spotMarket] : url === '/api/v1/market/upstox/indices'
      ? [{ id: 'nifty-50', label: 'Nifty 50', group: 'indian', exchange: 'NSE', sharedCandles: true, tabs: ['terminal'] }]
      : reply(url, signal!)))));
  return render(<MemoryRouter initialEntries={['/tradingview-chart']}><MarketPulseRoutes /></MemoryRouter>);
}

beforeEach(() => {
  vi.clearAllMocks();
  ChartStream.instances = [];
  vi.stubGlobal('EventSource', ChartStream);
});
afterEach(() => vi.unstubAllGlobals());

describe('TradingView Chart', () => {
  it('uses dashboard controls and updates the active bar from the shared index stream', async () => {
    const view = openChart((url) => url === endpoints.minute ? nifty(minute('09:15', 101))
      : url === endpoints.daily ? [minute('00:00', 108)] : []);
    const plot = await screen.findByLabelText('Nifty 50 5m plot');
    expect(screen.getByRole('link', { name: 'TradingView', current: 'page' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Indicators' })).toBeEnabled();
    expect(plot).toHaveTextContent('101/-');
    const stream = ChartStream.instances.find(({ url }) => url.endsWith('/upstox/stream'))!;
    act(() => stream.emit('candles', nifty(minute('09:15', 104, 2), minute('09:20', 105))));
    expect(plot).toHaveTextContent('104/-,105/-');
    fireEvent.change(screen.getByLabelText('Chart timeframe'), { target: { value: '1D' } });
    expect(await screen.findByLabelText('Nifty 50 1D plot')).toHaveTextContent('108/-');
    fireEvent.click(screen.getByRole('button', { name: 'Fullscreen chart' }));
    expect(screen.getByRole('dialog', { name: 'Chart workspace' })).toBeVisible();
    view.unmount();
    expect(stream.close).toHaveBeenCalled();
  });

  it('falls back to the primary pair when Nifty intraday and daily history are empty', async () => {
    openChart((url) => url === endpoints.minute ? nifty() : url.startsWith(endpoints.btc) ? [spotCandle] : []);
    expect(await screen.findByLabelText('BTC/INR 15m plot')).toHaveTextContent('510/1250.25');
    expect(screen.getByLabelText('Chart instrument')).toHaveValue(spotMarket.pair);
  });

  it('uses supported spot intervals and delivers volume updates to the same chart', async () => {
    openChart((url) => url.startsWith(endpoints.btc) ? [spotCandle] : url === endpoints.minute ? nifty(minute('09:15', 101)) : []);
    fireEvent.click(await screen.findByRole('button', { name: 'Chart instrument' }));
    const search = screen.getByRole('combobox', { name: 'Search instruments' });
    fireEvent.change(search, { target: { value: 'BTC/INR' } });
    await screen.findByText('BTC/INR');
    fireEvent.keyDown(search, { key: 'Enter' });
    expect(screen.queryByRole('option', { name: '5m' })).toBeNull();
    fireEvent.change(screen.getByLabelText('Chart timeframe'), { target: { value: '15m' } });
    const plot = await screen.findByLabelText('BTC/INR 15m plot');
    expect(plot).toHaveTextContent('510/1250.25');
    act(() => ChartStream.instances.at(-1)!.emit('candle', { ...spotCandle, volume: 52000 }));
    await waitFor(() => expect(plot).toHaveTextContent('510/52000'));
  });
});
