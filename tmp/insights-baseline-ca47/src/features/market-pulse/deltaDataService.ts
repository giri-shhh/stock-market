import { useEffect, useState } from 'react';
import { getSpotJson, subscribeSpot } from './spotMarketTransport';

const venue = 'delta-india';
type Status = 'loading' | 'live' | 'stale' | 'empty' | 'error';
type Selection = { underlying: string } & (
  { kind: 'options'; expiry: string } | { kind: 'futures' } | { kind: 'chart'; productId: number; resolution: string }
);

export interface DeltaCatalog {
  venue: string;
  underlying: string;
  expiries: string[];
  futures: boolean;
  updatedAt: string;
  stale: boolean;
}

export interface DeltaProduct {
  id: number;
  symbol: string;
  underlying: string;
  type: 'call_options' | 'put_options' | 'perpetual_futures' | 'futures';
  expiry: string | null;
  strike: number | null;
  quoteCurrency: string | null;
  tickSize: number | null;
  contractSize: number | null;
  contractUnit: string | null;
  fundingIntervalSeconds: number | null;
  referenceIndex: string | null;
}

export interface DeltaQuote {
  productId: number;
  symbol: string;
  prices: {
    timestampMicros: number | null;
    last: number | null;
    mark: number | null;
    index: number | null;
    bid: number | null;
    ask: number | null;
    oiContracts: number | null;
    ivPercent: number | null;
    greeks: { delta: number | null; gamma: number | null; theta: number | null; vega: number | null; rho: number | null } | null;
  } | null;
  volume: { timestampMicros: number | null; contracts: number | null; underlyingUnits: number | null; unit: string | null } | null;
  funding: { timestampMicros: number | null; percent: number | null; intervalSeconds: number | null } | null;
}

export interface DeltaCandle {
  start: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number | null;
  timestampMicros: number | null;
}

type DeltaIdentity = Selection & { venue: string };
export interface DeltaSnapshot {
  selection: DeltaIdentity;
  status: Status;
  updatedAt: string | null;
  products: DeltaProduct[];
  quotes: DeltaQuote[];
  candles: DeltaCandle[];
}
interface DeltaCandleUpdate { selection: DeltaIdentity; updatedAt: string; candle: DeltaCandle }

export interface DeltaDataService {
  catalog: (underlying: string, signal: AbortSignal) => Promise<DeltaCatalog>;
  subscribe: typeof subscribeSpot;
}

const path = (underlying: string) => `/api/v1/market/delta/${encodeURIComponent(underlying)}`;

export const deltaDataService: DeltaDataService = {
  async catalog(underlying, signal) {
    const result = await getSpotJson(`${path(underlying)}/catalog`, signal) as DeltaCatalog;
    if (result?.venue !== venue || result.underlying !== underlying || !Array.isArray(result.expiries)) {
      throw new Error('Invalid Delta catalog');
    }
    return result;
  },
  subscribe: subscribeSpot,
};

export function deltaPricePrecision(tick: number | null) {
  return tick == null || tick >= 0.01 ? 2 : Math.max(2, tick.toFixed(8).replace(/0+$/, '').split('.')[1]?.length ?? 2);
}

function streamPath({ underlying, ...selection }: Selection) {
  const base = path(underlying);
  if (selection.kind === 'chart') return `${base}/futures/${selection.productId}/stream?resolution=${selection.resolution}`;
  if (selection.kind === 'options') return `${base}/options/stream?expiry=${encodeURIComponent(selection.expiry)}`;
  return `${base}/futures/stream`;
}

export function useDeltaFeed(service: DeltaDataService, selection: Selection | null) {
  const key = selection && streamPath(selection);
  const [state, setState] = useState<{ key: string; data?: DeltaSnapshot; status: Status }>();
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!key) return;
    const url = key;
    let stopped = false;
    let generation = 0;
    let disconnect = () => {};
    let reconnectTimer: ReturnType<typeof setTimeout>;
    let heartbeatTimer: ReturnType<typeof setTimeout>;
    let delay = 1000;
    const matches = (identity?: DeltaIdentity) => identity?.venue === venue && streamPath(identity) === url;
    const reconnect = () => {
      if (stopped) return;
      generation++;
      disconnect();
      clearTimeout(heartbeatTimer);
      clearTimeout(reconnectTimer);
      setState((current) => current?.key === url && current.data ? { ...current, status: 'stale' } : { key: url, status: 'error' });
      reconnectTimer = setTimeout(connect, delay);
      delay = Math.min(delay * 2, 30_000);
    };
    const heartbeat = () => {
      clearTimeout(heartbeatTimer);
      heartbeatTimer = setTimeout(reconnect, 30_000);
    };
    function connect() {
      if (stopped) return;
      const connection = ++generation;
      const active = () => !stopped && generation === connection;
      const onHeartbeat = () => { if (active()) heartbeat(); };
      heartbeat();
      disconnect = service.subscribe(url, {
        heartbeat: onHeartbeat,
        snapshot(raw) {
          const snapshot = raw as DeltaSnapshot;
          if (!active() || !matches(snapshot?.selection)) return;
          heartbeat();
          delay = 1000;
          setState((current) => {
            const previous = current?.key === url ? current.data : undefined;
            const pending = snapshot.status === 'loading' || snapshot.status === 'error';
            return { key: url, data: pending ? previous : snapshot, status: pending && previous ? 'stale' : snapshot.status };
          });
        },
        candle(raw) {
          const update = raw as DeltaCandleUpdate;
          if (!active() || !matches(update?.selection) || !update.candle) return;
          heartbeat();
          setState((current) => {
            if (current?.key !== url || !current.data) return current;
            const bars = current.data.candles;
            const prior = bars.find((bar) => bar.start === update.candle.start);
            if (prior?.timestampMicros != null && prior.timestampMicros >= (update.candle.timestampMicros ?? 0)) return current;
            const candles = [...bars.filter((bar) => bar.start !== update.candle.start), update.candle]
              .sort((left, right) => left.start - right.start).slice(-750);
            return { ...current, data: { ...current.data, updatedAt: update.updatedAt, candles } };
          });
        },
      }, () => { if (active()) reconnect(); }, onHeartbeat);
    }
    connect();
    return () => {
      stopped = true;
      disconnect();
      clearTimeout(reconnectTimer);
      clearTimeout(heartbeatTimer);
    };
  }, [service, key, attempt]);

  const current = key && state?.key === key ? state : undefined;
  return { data: current?.data, status: current?.status ?? 'loading', retry: () => setAttempt((value) => value + 1) };
}
