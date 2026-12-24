import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useUsChart, useUsPrices, withMinute } from './usMarket';

const bar = { start: 1_800_000_000_000, session: '2027-01-15', open: 10, high: 14, low: 9,
  close: 13, volume: 25, completed: true };
const minute = { ...bar, high: 16, low: 12, open: 13, close: 15, volume: 3, completed: false };

afterEach(() => vi.unstubAllGlobals());

it('merges the current minute without compounding provisional volume', () => {
  const bars = [bar];
  expect(withMinute(bars, minute)[0]).toMatchObject({ open: 10, high: 16, low: 9, close: 15, volume: 28 });
  expect(withMinute(bars, { ...minute, volume: 5 })[0].volume).toBe(30);
  expect(withMinute(bars, { ...minute, start: bar.start - 1 })).toBe(bars);
});

it('renders local history, updates live and replaces corrected bars in a shared chart feed', async () => {
  const close = vi.fn();
  let emit: (data: unknown) => void;
  const streams = vi.fn();
  vi.stubGlobal('EventSource', class {
    close = close;
    onmessage?: (event: { data: string }) => void;
    constructor() {
      streams();
      emit = data => this.onmessage?.({ data: JSON.stringify(data) });
    }
  });
  const read = vi.fn().mockImplementation(async () => Response.json({ candles: [bar], syncStatus: 'COMPLETED', feed: 'iex' }));
  vi.stubGlobal('fetch', read);
  const first = renderHook(() => useUsChart('AAPL', '5m'));
  const second = renderHook(() => useUsChart('AAPL', '5m'));
  await waitFor(() => expect(first.result.current?.candles).toEqual([bar]));
  expect(streams).toHaveBeenCalledTimes(1);
  act(() => emit([{ symbol: 'AAPL', candle: minute, revision: 0 }]));
  expect(first.result.current?.candles[0].volume).toBe(28);
  first.unmount();
  expect(close).not.toHaveBeenCalled();
  read.mockImplementation(async () => Response.json({ candles: [{ ...bar, volume: 34 }], syncStatus: 'COMPLETED' }));
  act(() => emit([{ symbol: 'AAPL', candle: null, revision: 1 }]));
  await waitFor(() => expect(second.result.current?.candles[0].volume).toBe(34));
  second.unmount();
  expect(close).toHaveBeenCalledTimes(1);
});

it('retains unchanged rows, rejects older trades and cancels reconnects after unmount', () => {
  vi.useFakeTimers();
  try {
    const streams: { onmessage?: (event: { data: string }) => void; onerror?: () => void }[] = [];
    vi.stubGlobal('EventSource', class {
      onmessage?: (event: { data: string }) => void;
      onerror?: () => void;
      close = vi.fn();
      constructor() { streams.push(this); }
    });
    const view = renderHook(() => useUsPrices(['AAPL','JPM'],1));
    const first = { symbol: 'AAPL', price: 20, lastTrade: '2026-12-11T15:00:00Z' };
    const second = { ...first, symbol: 'JPM' };
    const send = (rows: unknown[]) => act(() => streams.at(-1)?.onmessage?.({ data: JSON.stringify(rows) }));
    send([first,second]);
    const stable = view.result.current.prices.AAPL;
    send([first,{ ...second,price: 21 }]);
    expect(view.result.current.prices.AAPL).toBe(stable);
    send([{ ...first, lastTrade: '2026-12-11T14:50:00Z', price: 17 }]);
    expect(view.result.current.prices.AAPL.price).toBe(20);
    act(() => streams[0].onerror?.());
    expect(view.result.current.disconnected).toBe(true);
    act(() => { vi.advanceTimersByTime(1000); });
    expect(streams).toHaveLength(2);
    act(() => streams[1].onerror?.());
    act(() => { vi.advanceTimersByTime(1500); });
    expect(streams).toHaveLength(2);
    view.unmount();
    vi.advanceTimersByTime(5000);
    expect(streams).toHaveLength(2);
  } finally { vi.useRealTimers(); }
});
