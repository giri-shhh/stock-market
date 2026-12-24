import { useUsChart } from './usMarket';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { QuoteRowData } from '@/components/market-pulse/QuotePanel';
import { hasUsdCryptoHistory, loadUsdCryptoHistory } from './cryptoDataService';
import type { BrentDataService } from './brentDataService';
import { deltaDataService, type DeltaDataService, type DeltaProduct, useDeltaFeed } from './deltaDataService';
import { parseBars, useMarketResource, type IndexBar } from './indexDataService';
import { aggregateSession, indexIntervals } from './indexModel';
import { niftyTimeframes, usTimeframes, type NiftyCandle, type NiftyTimeframe } from './indicators/niftyCandles';
import { formatQuotePrice, formatValue, istDate, nseCashOpen } from './marketFormat';
import type { ChartPoint } from './marketTypes';
import { getSpotJson, SpotHttpError } from './spotMarketTransport';
import { optionIntervals, useNiftyOptionChart, type NiftyOption } from './niftyOptionChart';
import type { useUpstoxMarket, UpstoxRow } from './useUpstoxMarket';
import type { StockListing, useStockFeed } from './stockDataService';
import type { UsInstrument } from './usMarket';
import type { SpotCatalogMarket } from './spotMarketDataService';
import { useSpotChartFeed } from './useSpotChartFeed';
import { loadMcxHistory, mcxCandles, mcxIntervals, useMcxStream, type McxContract, type McxLive, type McxRange } from './mcxDataService';
import { formatForexPrice, forexDailyRefresh, forexHistoryKey, forexIntervals, loadForexHistory, type ForexRow } from './forexDataService';

export type ChartHistory = ReturnType<typeof useMarketResource<IndexBar[]>>;

export type OverviewInstrument = { id: string; label: string; selectorLabel?: string; unit: string; precision: number; quote?: QuoteRowData }
  & ({ kind: 'nifty'; row: UpstoxRow; daily?: ChartHistory }
    | { kind: 'equity'; row: UpstoxRow; daily?: ChartHistory; listing?: StockListing;
        stock?: { feed: ReturnType<typeof useStockFeed>; loadWarmup: () => void } }
    | { kind: 'index'; nseSession: boolean; exchange?: string | null; minute?: ChartHistory; daily?: ChartHistory }
    | { kind: 'crypto'; asset: string }
    | { kind: 'spot'; market: SpotCatalogMarket }
    | { kind: 'mcx'; contract: Pick<McxContract, 'id' | 'instrumentKey' | 'expiry' | 'symbol' | 'tickSize'>;
        live?: McxLive; stream?: boolean; initialBars?: number }
    | { kind: 'forex'; pair: ForexRow }
    | { kind: 'delta'; product: DeltaProduct; service: DeltaDataService }
    | { kind: 'nifty-option'; contract: NiftyOption }
    | { kind: 'global-snapshot'; bars?: IndexBar[]; points?: ChartPoint[]; loading: boolean; failed: boolean; retry: () => void }
    | { kind: 'treasury' | 'demo' | 'us-stock' | 'metal'; usAsset?: UsInstrument; points?: ChartPoint[]; loading?: boolean; failed?: boolean; retry?: () => void }
    | { kind: 'usd-inr' | 'wti' | 'brent' });

const standardIntervals = niftyTimeframes.filter((interval) => interval !== '1h');
const intraday = standardIntervals.filter((interval) => interval !== '1D');
const snapshotIntervals = intraday.filter(interval => interval !== '1m');
const cryptoIntervals = standardIntervals.filter((interval) => interval !== '1m');
const demoIntervals: NiftyTimeframe[] = ['15m', '30m'];
const dailyOnly: NiftyTimeframe[] = ['1D'];
const noCandles: NiftyCandle[] = [];
const noIntervals: NiftyTimeframe[] = [];

export function overviewIntervals(instrument: OverviewInstrument): readonly NiftyTimeframe[] {
  const { kind } = instrument;
  switch (kind) {
    case 'nifty-option': return optionIntervals;
    case 'global-snapshot': return snapshotIntervals;
    case 'treasury': return dailyOnly;
    case 'demo': return demoIntervals;
    case 'crypto': return cryptoIntervals;
    case 'spot': return instrument.market.candleIntervals;
    case 'mcx': return mcxIntervals;
    case 'forex': return instrument.pair.source === 'Twelve Data' ? forexIntervals : noIntervals;
    case 'usd-inr': case 'wti': case 'metal': return intraday;
    case 'equity': case 'nifty': case 'index': return niftyTimeframes;
    case 'us-stock': return usTimeframes;
    default: return standardIntervals;
  }
}

function lineCandles(points: ChartPoint[] | undefined, interval: NiftyTimeframe): NiftyCandle[] {
  const buckets = new Map<number, { time: number; value: number }>();
  const width = indexIntervals[interval] * 60_000;
  for (const { timestamp, value } of points ?? []) {
    const time = Date.parse(timestamp);
    if (!Number.isFinite(time) || !Number.isFinite(value)) continue;
    const bucket = Math.floor(time / width) * width;
    if (time >= (buckets.get(bucket)?.time ?? -Infinity)) buckets.set(bucket, { time, value });
  }
  // Close-based indicators share the chart's data pipeline. Range and volume studies are disabled for this series.
  return [...buckets].sort(([left], [right]) => left - right).map(([start, { value }]) => ({
    start, close: value, open: value, high: value, low: value, volume: null, completed: true, session: istDate.format(start),
  }));
}

function candleSeries(bars: IndexBar[] | undefined, interval: NiftyTimeframe, nseSession: boolean, asOf = Infinity): NiftyCandle[] {
  if (!bars?.length) return noCandles;
  const session = istDate.format(bars[0].start);
  const width = indexIntervals[interval] * 60_000;
  const ordered = interval === '1m' || interval === '1D' ? bars : aggregateSession(bars, interval,
    nseSession ? nseCashOpen(session) : Math.floor(bars[0].start / width) * width);
  return ordered.map((bar) => {
    const provisional = bar.provisional || bar.start + width > asOf;
    return { ...bar, session: istDate.format(bar.start), provisional, completed: !provisional };
  });
}

export function useEarlierIndexCandles(id: string | undefined, first: number | undefined, interval: NiftyTimeframe, nseSession: boolean) {
  const daily = interval === '1D';
  const before = id && first ? istDate.format(first) : undefined;
  const source = useMemo(() => before && id ? {
    path: `/api/v1/market/upstox/indices/${encodeURIComponent(id)}/${daily ? 'daily' : 'minute'}`, before,
  } : undefined, [id, before, daily]);
  const [history, setHistory] = useState<{ source: typeof source; bars: IndexBar[]; failed: boolean }>();
  const request = useRef<() => void>(undefined);
  const loadOlder = useCallback(() => request.current?.(), []);
  useEffect(() => {
    if (!source) return;
    const controller = new AbortController();
    let cursor = source.before;
    let bars: IndexBar[] = [];
    let busy = false;
    let exhausted = false;
    request.current = async () => {
      if (busy || exhausted) return;
      busy = true;
      try {
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(35_000)]);
        const page = parseBars(await getSpotJson(`${source.path}?before=${cursor}`, signal));
        signal.throwIfAborted();
        const earlier = page.filter(bar => istDate.format(bar.start) < cursor);
        if (!earlier.length) exhausted = true;
        else {
          cursor = istDate.format(earlier[0].start);
          bars = [...earlier, ...bars];
        }
        setHistory({ source, bars, failed: false });
      } catch {
        if (!controller.signal.aborted) setHistory({ source, bars, failed: true });
      } finally {
        busy = false;
      }
    };
    // Minute snapshots contain only the latest session. Daily snapshots already cover a year.
    if (!daily) request.current();
    return () => { controller.abort(); request.current = undefined; };
  }, [source, daily]);
  const current = history?.source === source ? history : undefined;
  const candles = useMemo(() => candleSeries(current?.bars, interval, nseSession), [current?.bars, interval, nseSession]);
  return { candles, failed: current?.failed, loadOlder: source ? loadOlder : undefined };
}

function formatChartPrice(value: number, unit: string, precision: number) {
  if (unit === 'points') return `${formatValue(value, precision)} pts`;
  if (unit === 'bps') return `${formatValue(value, precision)} bps`;
  const price = formatQuotePrice(value, precision, unit);
  const quantity = unit.split('/')[1];
  return quantity ? `${price}/${quantity}` : price;
}

export function loadMcxChartHistory(key: string, signal: AbortSignal) {
  const separator = key.lastIndexOf(':');
  return loadMcxHistory(key.slice(0, separator), key.slice(separator + 1) as McxRange, signal);
}

export function useOverviewSeries(instrument: OverviewInstrument, preferred: NiftyTimeframe, brent: BrentDataService | undefined,
  market: ReturnType<typeof useUpstoxMarket> | undefined, now: number) {
  const { id, kind, unit, precision } = instrument;
  const asset = kind === 'crypto' ? instrument.asset : undefined;
  const intervals = overviewIntervals(instrument);
  const requested = intervals.includes(preferred) ? preferred : intervals[0] ?? preferred;
  const us = useUsChart(kind === 'us-stock' ? instrument.label : undefined, requested);
  const forex = kind === 'forex' ? instrument.pair : undefined;
  const forexHistory = useMarketResource(forex ? forexHistoryKey(forex, requested) : null, loadForexHistory,
    requested === '1D' ? forexDailyRefresh : 60_000);
  const spot = useSpotChartFeed(kind === 'spot' && intervals.length ? instrument.market.pair : undefined, requested,
    kind === 'spot' && instrument.market.history);
  const option = useNiftyOptionChart(kind === 'nifty-option' ? instrument.contract : undefined, requested, now);
  const delta = useDeltaFeed(kind === 'delta' ? instrument.service : deltaDataService, kind === 'delta' ? {
    kind: 'chart', underlying: instrument.product.underlying, productId: instrument.product.id,
    resolution: requested.toLowerCase(),
  } : null);
  const deltaBars = delta.data?.candles;
  const mcx = kind === 'mcx' ? instrument : undefined;
  // Dashboard metal IDs stay stable across rolls. Data and chart state belong to the specific expiry.
  const mcxId = mcx?.contract.id;
  const mcxRange = requested === '1D' ? 'daily' : 'minute';
  const mcxHistory = useMarketResource(mcxId ? `${mcxId}:${mcxRange}` : null, loadMcxChartHistory, 60_000);
  const stream = useMcxStream(mcx?.stream ? mcxId : undefined);
  const mcxLive = (mcx?.live ?? stream)?.[mcxRange];
  const mcxBars = useMemo(() => mcxId ? mcxCandles(mcxHistory.value, mcxLive, requested) : noCandles,
    [mcxId, mcxHistory.value, mcxLive, requested]);
  const supplied = kind === 'index' ? requested === '1D' ? instrument.daily : instrument.minute : undefined;
  const key = (kind === 'index' && !supplied) || kind === 'brent' || (asset && hasUsdCryptoHistory(asset)) ? `${id}:${requested}` : null;
  const nseSession = kind === 'index' && instrument.nseSession;
  const load = useCallback(async (_key: string, signal: AbortSignal) => {
    if (asset) return { candles: lineCandles(await loadUsdCryptoHistory(asset, requested === '1D', signal), requested) };
    if (kind === 'brent' && brent) {
      const interval = requested === '1D' ? '1d' : niftyTimeframes.find(t => t === requested);
      if (!interval || interval === '1D') throw new Error('Unsupported Brent interval');
      const result = await brent.loadHistory(interval, interval === '1d' ? '1Y' : '5D', signal);
      const candles = result.candles.map(({ timestamp, complete, ...bar }) => ({
        ...bar, start: Date.parse(timestamp), session: istDate.format(Date.parse(timestamp)),
        completed: complete, provisional: !complete,
      })).sort((left, right) => left.start - right.start);
      return { candles, pending: result.pending };
    }
    const path = `/api/v1/market/upstox/indices/${encodeURIComponent(id)}`;
    const read = async (interval: NiftyTimeframe) => {
      try {
        return candleSeries(parseBars(await getSpotJson(`${path}/${interval === '1D' ? 'daily' : 'minute'}`, signal)),
          interval, nseSession);
      } catch (error) {
        if (error instanceof SpotHttpError && error.status === 404) return noCandles;
        throw error;
      }
    };
    const candles = await read(requested);
    if (candles.length || requested === '1D') return { candles };
    const daily = await read('1D');
    return { candles: daily, dailyOnly: daily.length > 0 };
  }, [asset, brent, id, kind, nseSession, requested]);
  const resource = useMarketResource(key, load, requested === '1D' ? 300_000 : kind === 'index' ? 45_000 : 60_000);
  const local = kind === 'global-snapshot' || kind === 'metal' || kind === 'treasury' || kind === 'demo' ? instrument : undefined;
  const legacy = kind === 'us-stock' && instrument.points !== undefined && us && !us.candles.length
    && (us.failed || us.status === 'STALE') ? instrument : undefined;
  const snapshotBars = kind === 'global-snapshot' && instrument.bars?.length ? instrument.bars : undefined;
  const line = Boolean(legacy || (local && !snapshotBars) || kind === 'crypto');
  const usdInr = market?.usdInrChart;
  const shared = kind === 'wti' ? market?.wtiHistory : kind === 'usd-inr' ? usdInr?.history : undefined;
  const points = legacy?.points ?? local?.points;
  const suppliedBars = supplied?.value;
  const candles = useMemo(() => {
    if (snapshotBars) return candleSeries(snapshotBars, requested, false, Date.now());
    if (suppliedBars) return candleSeries(suppliedBars, requested, nseSession);
    if (deltaBars) return deltaBars.map(({ timestampMicros: _timestampMicros, ...bar }, index) => {
      const completed = index < deltaBars.length - 1 || bar.start + indexIntervals[requested] * 60_000 <= Date.now();
      return { ...bar, session: istDate.format(bar.start), completed, provisional: !completed };
    });
    if (shared) return candleSeries(shared.candles, requested, false);
    return points ? lineCandles(points, requested) : resource.value?.candles ?? noCandles;
  }, [suppliedBars, snapshotBars, nseSession, deltaBars, points, requested, resource.value, shared]);
  const formatPrice = useCallback((value: number) => kind === 'forex' ? formatForexPrice(value, precision, unit)
    : formatChartPrice(value, unit, precision), [kind, unit, precision]);
  return {
    us: legacy ? undefined : us, candles: legacy ? candles : us ? us.candles : kind === 'spot' ? spot.candles : kind === 'nifty-option' ? option.candles : mcx ? mcxBars
      : forex ? forexHistory.value ?? noCandles : candles,
    actionTick: kind === 'delta' ? instrument.product.tickSize ?? undefined : undefined,
    continuous: kind === 'spot' || kind === 'delta',
    line, formatPrice, precision, pivots: nseSession, indexId: kind === 'index' ? id : undefined,
    forex, identity: forex ? `${forex.source}:${forex.instrumentId}` : mcxId ?? id,
    spotPair: kind === 'spot' ? instrument.market.pair : undefined,
    spotDaily: kind === 'spot' && intervals.includes('1D'),
    option: kind === 'nifty-option' ? option : undefined,
    mcx: mcx ? { id: mcx.contract.id, key: mcx.contract.instrumentKey, expiry: mcx.contract.expiry,
      minMove: mcx.contract.tickSize ?? undefined, initialBars: mcxRange === 'minute' ? mcx.initialBars : undefined,
      history: mcxHistory.value, daily: mcxRange === 'daily', partial: mcxHistory.value?.partial } : undefined,
    quote: instrument.quote, unit, timeframe: resource.value?.dailyOnly ? '1D' as const : requested,
    staleAt: kind === 'delta' && delta.status === 'stale' ? delta.data?.updatedAt : undefined,
    intervals: resource.value?.dailyOnly ? dailyOnly : intervals,
    loading: legacy ? false : us ? us.loading : supplied ? supplied.loading : forex ? forexHistory.loading : mcx ? mcxHistory.loading : kind === 'spot' ? spot.loading : kind === 'nifty-option' ? option.loading : kind === 'delta' ? delta.status === 'loading'
      : kind === 'wti' ? !market?.wtiLoaded : kind === 'usd-inr' ? !usdInr?.historyLoaded
      : local ? Boolean(local.loading) : resource.loading || Boolean(resource.value?.pending && !candles.length),
    failed: legacy ? false : us ? us.failed : supplied ? supplied.failed : forex ? forexHistory.failed : mcx ? mcxHistory.failed : kind === 'spot' ? spot.failed : kind === 'nifty-option' ? option.failed : kind === 'delta' ? delta.status === 'error'
      : kind === 'wti' ? market?.wtiFailed : kind === 'usd-inr' ? usdInr?.historyFailed
      : local ? Boolean(local.failed) : resource.failed,
    retry: us ? us.retry : supplied ? supplied.retry : forex ? forexHistory.retry : mcx ? mcxHistory.retry : kind === 'spot' ? spot.retry : kind === 'nifty-option' ? option.retry : kind === 'delta' ? delta.retry
      : kind === 'wti' ? market?.retryWti ?? resource.retry : kind === 'usd-inr' ? usdInr?.retryHistory ?? resource.retry : local?.retry ?? resource.retry,
  };
}
