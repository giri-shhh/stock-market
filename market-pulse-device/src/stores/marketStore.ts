import { useEffect, useState } from 'react';
import { create } from 'zustand';
import { config } from '../config';
import { initialHealth, LiveMarketDataProvider, type Diagnostics } from '../market/LiveMarketDataProvider';
import { MockMarketDataProvider } from '../market/MockMarketDataProvider';
import type { MarketConnectionStatus, MarketInstrument, Mode } from '../market/types';
import { useDeviceStore } from './deviceStore';
import { useSettingsStore } from './settingsStore';

interface MarketState {
  instruments: Record<string, MarketInstrument>;
  status: MarketConnectionStatus;
  mode: Mode;
  health: Diagnostics;
  live?: LiveMarketDataProvider;
  lastUpdated: number;
  paused: boolean;
  closed: boolean;
  generation: number;
}

export const useMarketStore = create<MarketState>(() => ({
  instruments: {}, status: 'CONNECTING', mode: config.marketMode, health: initialHealth,
  lastUpdated: 0, paused: false, closed: false, generation: 0,
}));

export function switchMode(mode: Mode) {
  useMarketStore.setState(state => ({
    ...useMarketStore.getInitialState(), live: undefined, mode, generation: state.generation + 1,
  }));
}

export function resetMarket() {
  useMarketStore.setState(state => ({ generation: state.generation + 1 }));
}

function receive(quote: MarketInstrument) {
  useMarketStore.setState(state => {
    if (state.instruments[quote.id] === quote) return state;
    const instruments = { ...state.instruments, [quote.id]: quote };
    return { instruments, lastUpdated: Math.max(...Object.values(instruments).map(row => row.lastUpdated)) };
  });
}

function createProvider(mode: Mode) {
  return mode === 'MOCK' ? new MockMarketDataProvider()
    : new LiveMarketDataProvider((status, health) => useMarketStore.setState({ status, health }));
}

export function MarketFeed() {
  const paused = useMarketStore(s => s.paused);
  const closed = useMarketStore(s => s.closed);
  const offline = useDeviceStore(s => s.offline);
  const tickMs = useSettingsStore(s => s.tickMs);
  const mode = useMarketStore(s => s.mode);
  const [provider] = useState(() => createProvider(mode));

  useEffect(() => {
    if (!(provider instanceof LiveMarketDataProvider)) return;
    useMarketStore.setState({ live: provider });
    const unsubscribe = provider.subscribe(receive);
    provider.setOffline(useDeviceStore.getState().offline);
    void provider.connect();
    return () => {
      unsubscribe();
      provider.disconnect();
    };
  }, [provider]);

  useEffect(() => {
    if (provider instanceof LiveMarketDataProvider) {
      provider.setOffline(offline);
      return;
    }
    let active = true;
    provider.setIntervalMs(tickMs);
    provider.setClosed(closed);
    useMarketStore.setState({ status: offline ? 'DISCONNECTED' : 'DEMO' });
    const unsubscribe = provider.subscribe(receive);
    provider.getSnapshot().then(quotes => {
      if (active) quotes.forEach(receive);
    });
    if (!paused && !offline && !closed) void provider.connect();
    return () => {
      active = false;
      unsubscribe();
      provider.disconnect();
    };
  }, [provider, paused, offline, closed, tickMs]);

  return null;
}
