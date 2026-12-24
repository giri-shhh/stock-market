// @vitest-environment jsdom
import { StrictMode } from 'react';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { config } from '../config';
import * as transport from './DeviceMarketStreamClient';
import { api, SessionRequired } from './DeviceMarketApiClient';
import { MarketFeed, useMarketStore } from '../stores/marketStore';
import { MarketPanel } from './MarketPanel';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  useMarketStore.setState(useMarketStore.getInitialState(), true);
});

it('uses one subscription in StrictMode and clears its timer on unmount', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('matchMedia', () => ({ matches: true }));
  useMarketStore.setState({ mode: 'MOCK' });
  const { unmount } = render(<StrictMode><MarketFeed /><MarketPanel /></StrictMode>);
  await act(async () => {});
  expect(screen.getAllByRole('listitem')).toHaveLength(4);
  const listener = vi.fn();
  const unsubscribe = useMarketStore.subscribe(listener);
  act(() => { vi.advanceTimersByTime(config.tickMs); });
  expect(listener).toHaveBeenCalledTimes(4);
  unsubscribe();
  unmount();
  expect(vi.getTimerCount()).toBe(0);
});

it('reserves four rows without demo prices when live mode starts offline', async () => {
  useMarketStore.setState({ mode: 'LIVE' });
  vi.stubGlobal('navigator', { onLine: false });
  render(<><MarketFeed /><MarketPanel /></>);
  await act(async () => {});
  expect(screen.queryByText('DEMO')).toBeNull();
  expect(screen.getAllByRole('listitem')).toHaveLength(4);
  expect(screen.getByRole('status').textContent).toBe('OFFLINE');
});

it('opens only one live stream in StrictMode and disposes the request and timers', async () => {
  vi.useFakeTimers();
  useMarketStore.setState({ mode: 'LIVE' });
  const stream = vi.spyOn(transport, 'stream').mockImplementation(() => new Promise(() => {}));
  vi.spyOn(api, 'snapshot').mockImplementation(() => new Promise(() => {}));
  const view = render(<StrictMode><MarketFeed /></StrictMode>);
  await act(async () => {});
  expect(stream).toHaveBeenCalledTimes(1);
  const signal = stream.mock.calls[0]![0];
  expect(signal.aborted).toBe(false);
  view.unmount();
  expect(signal.aborted).toBe(true);
  expect(vi.getTimerCount()).toBe(0);
});

it('pauses retries on session expiry until the owner unlocks', async () => {
  vi.useFakeTimers();
  useMarketStore.setState({ mode: 'LIVE' });
  const stream = vi.spyOn(transport, 'stream').mockRejectedValue(new SessionRequired());
  vi.spyOn(api, 'snapshot').mockRejectedValue(new SessionRequired());
  render(<><MarketFeed /><MarketPanel /></>);
  await act(async () => { await vi.advanceTimersByTimeAsync(120000); });
  expect(screen.getByLabelText('Market Pulse PIN')).toBeTruthy();
  expect(stream).toHaveBeenCalledTimes(1);
});
