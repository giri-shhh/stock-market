import { act, renderHook, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { mergeOptionBars, useNiftyOptionChart, type NiftyOption } from './niftyOptionChart';
import { istDate, nseCashOpen } from './marketFormat';

it('merges a live trade received during history loading and prefers subsequently confirmed bars', () => {
  const history = [
    { start: 120_000, open: 10, high: 14, low: 7, close: 11, volume: 42 },
    { start: 60_000, open: 9, high: 10, low: 8, close: 10 },
  ];
  const live = new Map([
    [180_000, { start: 180_000, open: 17, high: 17, low: 17, close: 17, observed: 190_000 }],
    [120_000, { start: 120_000, open: 12, high: 16, low: 12, close: 16, observed: 170_000 }],
  ]);
  const merged = mergeOptionBars(history, live, 160_000, 200_000);
  expect(merged.map(({ start }) => start)).toEqual([60_000, 120_000, 180_000]);
  expect(merged[1]).toMatchObject({ open: 10, high: 16, low: 7, close: 16, volume: 42 });
  expect(mergeOptionBars(history, live, 175_000, 200_000)[1]).toEqual(history[0]);
});

it('shares option requests and the expiry stream, ignores old results, and keeps the last consumer connected', async () => {
  const today = istDate.format(Date.now());
  const start = nseCashOpen(today);
  const expiry = '2035-12-11';
  const call: NiftyOption = { key: 'NSE_FO|101', expiry, strike: 26000, side: 'call', provider: 'upstox' };
  const put: NiftyOption = { ...call, key: 'NSE_FO|102', side: 'put' };
  const connections: EventTarget[] = [];
  const close = vi.fn();
  class ChainStream extends EventTarget {
    constructor() { super(); connections.push(this); }
    close = close;
  }
  let finishCall!: (response: Response) => void;
  const makeHistory = (close: number) => Response.json({ status: 'AVAILABLE',
    candles: [{ start, open: close, high: close, low: close, close }] });
  const fetch = vi.fn((path: string) => path.includes('NSE_FO%7C101')
    ? new Promise<Response>((resolve) => { finishCall = resolve; }) : Promise.resolve(makeHistory(20)));
  vi.stubGlobal('fetch', fetch);
  vi.stubGlobal('EventSource', ChainStream);
  try {
    const left = renderHook(({ option }) => useNiftyOptionChart(option, '15m', start + 120_000),
      { initialProps: { option: call } });
    const right = renderHook(() => useNiftyOptionChart(call, '5m', start + 120_000));
    expect(connections).toHaveLength(1);
    expect(fetch).toHaveBeenCalledTimes(1);
    left.rerender({ option: put });
    await waitFor(() => expect(left.result.current.candles[0]?.close).toBe(20));
    const update = (key: string, ltp: number) => connections[0].dispatchEvent(new MessageEvent('chain-prices', {
      data: JSON.stringify({ expiry, status: 'STREAMING', prices: [{ key, ltp, timestamp: start + 60_000 }] }),
    }));
    await act(async () => {
      update(call.key, 99);
      finishCall(makeHistory(10));
    });
    expect(left.result.current.candles[0].close).toBe(20);
    expect(right.result.current.candles[0].close).toBe(99);
    left.unmount();
    expect(close).not.toHaveBeenCalled();
    right.unmount();
    expect(close).toHaveBeenCalledTimes(1);
  } finally {
    vi.unstubAllGlobals();
  }
});
