import { useOrderControls } from '@/features/chart-orders/OrderControls';
import { Dropdown } from '@/components/common/Dropdown';
import { iexNotice } from '@/features/market-pulse/usMarket';
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type SetStateAction } from 'react';
import { createPortal } from 'react-dom';
import { ChartBar, FrameCorners } from '@phosphor-icons/react';
import { clock, eventDate, formatQuotePrice, formatValue, istDate, nseCashClose, quoteTime, sessionDateLabel } from '@/features/market-pulse/marketFormat';
import { quoteTimestamp } from '@/features/market-pulse/quoteFreshness';
import type { UpstoxCandle, UpstoxHistory } from '@/features/market-pulse/upstoxDataService';
import type { UpstoxRow } from '@/features/market-pulse/useUpstoxMarket';
import { createIndicator, niftyIntradayPreset,
  type IndicatorInstance, type PaneSizes } from '@/features/market-pulse/indicators/definitions';
import { completeVolumeSession, niftySessionCandles, niftyTimeframes, niftyWarmupCandles,
  type NiftyCandle, type NiftyTimeframe } from '@/features/market-pulse/indicators/niftyCandles';
import { parseBars, useMarketResource, useUpstoxResource } from '@/features/market-pulse/indexDataService';
import { indexIntervals } from '@/features/market-pulse/indexModel';
import { usePivotHistory } from '@/features/market-pulse/indicators/pivotDataService';
import { createPivotCalculator, dailyPivotPeriods, resolvePivotTimeframe, type PivotSession, type PivotSet } from '@/features/market-pulse/indicators/pivots';
import { forexDailyRefresh, forexHistoryKey, loadForexHistory } from '@/features/market-pulse/forexDataService';
import { spotPivotPeriods, useSpotPivotHistory } from '@/features/market-pulse/indicators/spotPivots';
import { regularEquityCandles, useStockFeed, type StockListing } from '@/features/market-pulse/stockDataService';
import type { BrentDataService } from '@/features/market-pulse/brentDataService';
import { loadMcxChartHistory, useEarlierIndexCandles, useOverviewSeries, type ChartHistory, type OverviewInstrument } from '@/features/market-pulse/overviewChartData';
import { mcxPivotPeriods } from '@/features/market-pulse/mcxDataService';
import type { ChartLink } from '@/features/market-pulse/chartSync';
import type { useUpstoxMarket } from '@/features/market-pulse/useUpstoxMarket';
import { NiftyCandlestickChart, type NiftyChartHandle } from './NiftyCandlestickChart';
import { NiftyDrawingTools, type CursorMode } from './NiftyDrawingTools';
import { IndicatorPicker } from './NiftyIndicatorControls';
import type { StudyAvailability } from './niftyIndicatorPlot';
import type { DrawingFlags, DrawingStore } from './niftyTrendLines';
import { Panel, PanelFeedback } from './Panel';
import { QuoteFreshness } from './QuoteFreshness';
import { ChangeIndicator } from './QuotePanel';
import { Skeleton } from './Skeleton';
import { UpstoxQuoteTime } from './UpstoxQuoteRow';

interface ChartProps {
  row: UpstoxRow;
  history: UpstoxHistory;
  historyLoaded: boolean;
  historyFailed: boolean;
  retry: () => void;
  loadWarmup: (session: string) => void;
  instrumentControl?: ReactNode;
  layoutControls?: (fitControl: ReactNode) => ReactNode;
  sharedControls?: boolean;
  toolsActive?: boolean;
  chartControlsTarget?: HTMLElement | null;
  timeframeTarget?: HTMLElement | null;
  fitControlTarget?: HTMLElement | null;
  drawingToolsTarget?: HTMLElement | null;
  sharedDrawings?: boolean;
  listingId?: string;
  suppliedDaily?: ChartHistory;
  recovering?: boolean;
  timeframe: NiftyTimeframe;
  onTimeframe: (timeframe: NiftyTimeframe) => void;
  series?: ReturnType<typeof useOverviewSeries>;
  chartLink?: ChartLink;
  reportIntervals?: (intervals: readonly NiftyTimeframe[] | undefined) => void;
  intervalNotice?: string;
}

const noBars: UpstoxCandle[] = [];
const noHistory: UpstoxHistory = { session: null, candles: noBars };
const noop = () => {};
const noWarmup: NiftyCandle[] = [];
const noPivotSets: PivotSet[] = [];
const formatStockPrice = (value: number) => formatQuotePrice(value, 2, 'INR');

type DrawingProps = DrawingStore & { cursorMode: CursorMode; onCursorChange: (mode: CursorMode) => void;
  magnet: boolean; onMagnetChange: (enabled: boolean) => void;
  drawingFlags: DrawingFlags; onDrawingFlagsChange: (flags: DrawingFlags) => void };

export interface ChartStudies {
  instances: IndicatorInstance[];
  setInstances: (next: SetStateAction<IndicatorInstance[]>) => void;
  sizes: PaneSizes;
  setSizes: (next: SetStateAction<PaneSizes>) => void;
}

type ChartControls = Pick<ChartProps, 'instrumentControl' | 'layoutControls' | 'sharedControls' | 'toolsActive'
  | 'chartControlsTarget' | 'timeframeTarget' | 'fitControlTarget' | 'drawingToolsTarget' | 'sharedDrawings' | 'timeframe' | 'onTimeframe' | 'chartLink'
  | 'reportIntervals' | 'intervalNotice'>;

export function OverviewInstrumentChart({ instrument, now, market, brent, ...chartProps }: DrawingProps & ChartStudies & ChartControls & {
  instrument: OverviewInstrument;
  market?: ReturnType<typeof useUpstoxMarket>; brent?: BrentDataService; now: number;
}) {
  const { id } = instrument;
  const series = useOverviewSeries(instrument, chartProps.timeframe, brent, market, now);
  const feed = instrument.kind === 'usd-inr' ? market?.usdInrChart : market?.niftyChart;
  if (instrument.kind === 'equity' && instrument.stock) {
    const { feed, loadWarmup } = instrument.stock;
    return <NiftyChartPanel row={instrument.row} listingId={id} suppliedDaily={instrument.daily}
      history={feed.history} historyLoaded={!feed.chartPending} historyFailed={feed.historyFailed}
      retry={feed.retryHistory} loadWarmup={loadWarmup} recovering={feed.recovering || feed.chartPending} {...chartProps} />;
  }
  return instrument.kind === 'equity' ? <OverviewEquityChart key={id} row={instrument.row} listing={instrument.listing} now={now} {...chartProps} />
    : <NiftyChartPanel row={instrument.kind === 'nifty' ? instrument.row : { id, label: instrument.label, group: 'global', status: 'Unavailable' }}
      history={feed?.history ?? noHistory} historyLoaded={feed?.historyLoaded ?? false}
      historyFailed={feed?.historyFailed ?? false} loadWarmup={feed?.loadWarmup ?? noop} retry={feed?.retryHistory ?? noop}
      suppliedDaily={instrument.kind === 'nifty' ? instrument.daily : undefined}
      series={instrument.kind === 'nifty' ? undefined : series} {...chartProps} />;
}

function OverviewEquityChart({ row, listing: supplied, now, timeframe, ...chartProps }: DrawingProps & ChartStudies & ChartControls & {
  row: UpstoxRow; listing?: StockListing; now: number;
}) {
  const [warmup, setWarmup] = useState(false);
  const listing: StockListing = supplied ?? { id: `nse-${row.id}`, quoteId: row.id, symbol: row.label,
    name: null, exchange: 'NSE', status: 'SUPPORTED', derivatives: false };
  const feed = useStockFeed(listing, now, true, timeframe !== '1D', false, warmup);
  const requestWarmup = useCallback(() => setWarmup(true), []);
  return <NiftyChartPanel row={feed.quote ? { ...row, quote: feed.quote, status: feed.status } : row}
    history={feed.history} historyLoaded={!feed.chartPending} historyFailed={feed.historyFailed}
    retry={feed.retryHistory} loadWarmup={requestWarmup} listingId={listing.id}
    timeframe={timeframe} recovering={feed.recovering || feed.chartPending} {...chartProps} />;
}

type IntradayPoint = Pick<UpstoxCandle, 'start' | 'close'> & { provisional?: boolean };

function valueScale(candles: IntradayPoint[]) {
  const values = candles.map(({ close }) => close);
  const high = Math.max(...values);
  const low = Math.min(...values);
  const roughStep = (high - low || Math.max(Math.abs(high) * 0.01, 1)) / 3;
  const magnitude = 10 ** Math.floor(Math.log10(roughStep));
  const step = ([1, 2, 2.5, 5, 10].find((multiple) => multiple >= roughStep / magnitude) ?? 10) * magnitude;
  const min = Math.floor(low / step) * step;
  const max = Math.max(Math.ceil(high / step) * step, min + step);
  const ticks = Array.from({ length: Math.round((max - min) / step) + 1 }, (_, index) => max - index * step);
  return { ticks, min, max };
}

export function IntradayChart({ candles, change, label, compact = false }: {
  candles: IntradayPoint[]; change: number | null; label: string; compact?: boolean;
}) {
  const gradient = useId();
  const instructions = useId();
  const [activeIndex, setActiveIndex] = useState<number | null>(null);
  const { min, max, ticks } = valueScale(candles);
  const start = candles[0].start;
  const duration = candles[candles.length - 1].start - start;
  const coordinates = candles.map((candle) => ({
    x: duration > 0 ? (candle.start - start) / duration : 0.5,
    y: (max - candle.close) / (max - min),
  }));
  const segments: (typeof coordinates)[] = [];
  coordinates.forEach((point, index) => {
    if (index === 0 || candles[index].start - candles[index - 1].start > 60_000) segments.push([]);
    segments[segments.length - 1].push(point);
  });
  const last = coordinates[coordinates.length - 1];
  const active = activeIndex === null ? null : candles[activeIndex];
  const position = activeIndex === null ? null : coordinates[activeIndex];
  const tickCount = duration > 0 ? compact ? 4 : 6 : 1;
  const tickPosition = (index: number) => tickCount === 1 ? 0.5 : index / (tickCount - 1);

  return (
    <div className={`mp-chart${compact ? ' mp-chart--compact' : ''}`}
      data-direction={change === null || change === 0 ? 'neutral' : change > 0 ? 'up' : 'down'}>
      <div className="mp-chart-y" aria-hidden="true">
        {ticks.map((tick, index) => <span key={tick} style={{ top: `${100 * index / (ticks.length - 1)}%` }}>
          {formatValue(tick, 0)}
        </span>)}
      </div>
      <div className="mp-chart-plot" tabIndex={0} role="group" aria-label={`${label} chart, 1D`}
        aria-describedby={instructions}
        onFocus={() => setActiveIndex((index) => index ?? candles.length - 1)}
        onBlur={() => setActiveIndex(null)}
        onPointerLeave={() => setActiveIndex(null)}
        onPointerMove={(event) => {
          const bounds = event.currentTarget.getBoundingClientRect();
          const fraction = (event.clientX - bounds.left) / bounds.width;
          const nearest = coordinates.reduce((best, point, index) =>
            Math.abs(point.x - fraction) < Math.abs(coordinates[best].x - fraction) ? index : best, 0);
          setActiveIndex(nearest);
        }}
        onKeyDown={(event) => {
          const index = Math.min(activeIndex ?? candles.length - 1, candles.length - 1);
          const keys: Record<string, number> = {
            ArrowLeft: Math.max(0, index - 1), ArrowRight: Math.min(candles.length - 1, index + 1),
            Home: 0, End: candles.length - 1,
          };
          if (Object.hasOwn(keys, event.key)) {
            event.preventDefault();
            setActiveIndex(keys[event.key]);
          } else if (event.key === 'Escape') {
            setActiveIndex(null);
          }
        }}>
        <span id={instructions} className="mp-sr-only">Use the left and right arrow keys to explore values.</span>
        <svg viewBox="0 0 1000 160" preserveAspectRatio="none" aria-hidden="true">
          <defs>
            <linearGradient id={gradient} x2="0" y2="1">
              <stop stopColor="var(--mp-chart-color)" stopOpacity=".35" />
              <stop offset="100%" stopColor="var(--mp-chart-color)" stopOpacity=".025" />
            </linearGradient>
          </defs>
          {ticks.map((tick, index) => {
            const y = 160 * index / (ticks.length - 1);
            return <line key={tick} className="mp-chart-grid" x1="0" x2="1000" y1={y} y2={y} />;
          })}
          {Array.from({ length: tickCount }, (_, index) => {
            const x = 1000 * tickPosition(index);
            return <line key={index} className="mp-chart-grid" x1={x} x2={x} y1="0" y2="160" />;
          })}
          {segments.map((segment) => {
            const firstX = segment[0].x * 1000;
            if (segment.length === 1) {
              return <ellipse key={firstX} className="mp-chart-point" cx={firstX} cy={segment[0].y * 160} rx="4" ry="2" />;
            }
            const endX = segment[segment.length - 1].x * 1000;
            const line = segment.map(({ x, y }) => `${x * 1000},${y * 160}`).join(' ');
            return <g key={firstX}>
              <polygon points={`${firstX},160 ${line} ${endX},160`} fill={`url(#${gradient})`} />
              <polyline className="mp-chart-line" points={line} />
            </g>;
          })}
        </svg>
        <span className="mp-chart-marker" style={{ left: `${last.x * 100}%`, top: `${last.y * 100}%` }} />
        {active && position && (
          <>
            <span className="mp-chart-cursor" style={{ left: `${position.x * 100}%` }} />
            <div className={`mp-chart-tooltip${position.x > 0.5 ? ' mp-chart-tooltip-left' : ''}`}
              style={{ left: `${position.x * 100}%` }} role="status">
              <time dateTime={new Date(active.start).toISOString()}>{clock.format(active.start)} IST</time>
              <strong>{formatValue(active.close, 2)} pts</strong>
              {active.provisional && <span>Provisional</span>}
            </div>
          </>
        )}
      </div>
      <div className="mp-chart-x" aria-hidden="true">
        {Array.from({ length: tickCount }, (_, index) => {
          const fraction = tickPosition(index);
          return <span key={index} style={{ left: `${fraction * 100}%` }}>
            {clock.format(start + duration * fraction)}
          </span>;
        })}
      </div>
    </div>
  );
}

function NiftyChartPanel({ row, history, historyLoaded, historyFailed, retry, loadWarmup, instrumentControl,
  layoutControls, sharedControls, toolsActive, chartControlsTarget, timeframeTarget, fitControlTarget, drawingToolsTarget, sharedDrawings,
  listingId, recovering, suppliedDaily, timeframe: preferred, onTimeframe, series,
  instances, setInstances, sizes, setSizes, chartLink, reportIntervals, intervalNotice, ...drawings }: ChartProps & DrawingProps & ChartStudies) {
  const chart = useRef<NiftyChartHandle>(null);
  const timeframe = series?.timeframe ?? preferred;
  const intervals = series?.intervals ?? niftyTimeframes;
  useLayoutEffect(() => {
    reportIntervals?.(intervals);
    return () => reportIntervals?.(undefined);
  }, [intervals, reportIntervals]);
  const generic = Boolean(series);
  const us = series?.us;
  const spot = Boolean(series?.spotPair);
  const mcx = series?.mcx;
  const forex = series?.forex;
  const forexSpot = forex?.source === 'Twelve Data';
  const canPivot = !generic || series?.pivots || series?.spotDaily || Boolean(mcx) || forexSpot;
  const saveSizes = useCallback((next: PaneSizes) => setSizes((previous) => ({ ...previous, ...next })), [setSizes]);
  const { session, candles: minutes, warmupCandles } = history;
  const traded = listingId !== undefined;
  const daily = timeframe === '1D';
  const fetchedDaily = useUpstoxResource(daily && !series && !suppliedDaily ? (listingId ? `/stocks/${listingId}/daily` : '/indices/nifty-50/daily') : null,
    parseBars);
  const dailyHistory = suppliedDaily ?? fetchedDaily;
  const pivot = instances.find((instance) => instance.pivot);
  const needsCalendar = !!pivot || instances.some(instance => instance.visible && instance.priceAction && (!generic || series?.pivots));
  const pivotCount = pivot?.period;
  const dailyLast = dailyHistory.value?.at(-1);
  const lastBar = series?.candles.at(-1) ?? (daily ? dailyLast : undefined);
  const pivotSession = lastBar ? istDate.format(lastBar.start) : generic ? null : session;
  const resolution = resolvePivotTimeframe(pivot?.pivot?.timeframe ?? 'Auto', indexIntervals[timeframe]);
  const pivotHistory = usePivotHistory(listingId ?? row.id, !spot && !mcx && !forex && needsCalendar && canPivot ? pivotSession : null, resolution);
  const spotPivots = useSpotPivotHistory(series?.spotDaily ? series.spotPair : undefined, resolution, pivotCount);
  const mcxPivots = useMarketResource(mcx && !mcx.daily && pivot ? `${mcx.id}:daily` : null, loadMcxChartHistory, 300_000);
  const mcxDaily = mcx?.daily ? mcx.history : mcxPivots.value;
  const fxPivots = useMarketResource(forex && !daily && pivot ? forexHistoryKey(forex, '1D') : null,
    loadForexHistory, forexDailyRefresh);
  const fxDaily = forexSpot && daily ? series?.candles : fxPivots.value;
  const pivotEnd = series?.candles.at(-1)?.session;
  const periods = useMemo(() => {
    if (mcxDaily && pivotEnd) return mcxPivotPeriods(mcxDaily, pivotEnd, resolution);
    if (fxDaily && pivotEnd) return dailyPivotPeriods(fxDaily, pivotEnd, resolution);
    if (spotPivots.value && pivotEnd) return spotPivotPeriods(spotPivots.value, Date.parse(`${pivotEnd}T00:00:00Z`), resolution);
    return pivotHistory.value?.periods;
  }, [mcxDaily, fxDaily, spotPivots.value, pivotEnd, resolution, pivotHistory.value?.periods]);
  const [calculatePivots] = useState(createPivotCalculator);
  const sets = useMemo(() => periods && pivotCount ? calculatePivots(periods, pivotCount) : noPivotSets,
    [calculatePivots, periods, pivotCount]);
  const calendarKey = useMemo(() => JSON.stringify(pivotHistory.value?.sessions ?? []), [pivotHistory.value?.sessions]);
  const calendar = useMemo(() => new Map((JSON.parse(calendarKey) as PivotSession[]).map((day) => [day.date, day])), [calendarKey]);
  const mcxSessions = mcx?.history?.sessions;
  const marketWindows = useMemo(() => mcxSessions ? Object.values(mcxSessions).flat().sort((a, b) => a.start - b.start) : undefined,
    [mcxSessions]);
  const bounds = session ? calendar.get(session) : undefined;
  const raw = useMemo(() => generic ? noBars : bounds ? minutes.filter(({ start }) => start >= bounds.open && start < bounds.close)
    : !traded ? minutes : session ? regularEquityCandles(minutes, session) : noBars, [bounds, minutes, session, traded, generic]);
  const candles = useMemo((): NiftyCandle[] => series?.candles ?? (daily ? (dailyHistory.value ?? []).map((bar) => ({
    ...bar, completed: !bar.provisional, volume: traded ? bar.volume : null,
  })) : session ? niftySessionCandles(raw, session, timeframe, traded, bounds) : []),
  [daily, dailyHistory.value, raw, session, timeframe, traded, bounds, series?.candles]);
  const warmup = useMemo(() => !generic && !daily && warmupCandles
    ? niftyWarmupCandles(warmupCandles, timeframe, traded, calendar) : noWarmup,
  [calendar, daily, warmupCandles, timeframe, traded, generic]);
  const indexId = series?.indexId ?? (!generic && !traded && daily ? row.id : undefined);
  const archive = useEarlierIndexCandles(indexId, candles[0]?.start, timeframe, Boolean(series?.pivots));
  const earlier = indexId ? archive.candles : warmup;
  const visibleCandles = useMemo(() => earlier.length ? [...earlier, ...candles] : candles, [candles, earlier]);
  const needsWarmup = !series && !daily && warmupCandles === undefined;
  useEffect(() => { if (session && needsWarmup) loadWarmup(session); }, [session, needsWarmup, loadWarmup]);
  const updateIndicator = useCallback((updated: IndicatorInstance) => {
    setInstances((current) => current.map((instance) => instance.id === updated.id ? updated : instance));
  }, [setInstances]);
  const removeIndicator = useCallback((id: string) => {
    setInstances((current) => current.filter((instance) => instance.id !== id));
  }, [setInstances]);
  const { quote } = row;
  const quoteSession = quote?.session ?? (quote?.timestamp != null ? istDate.format(quote.timestamp) : null);
  const last = series || daily ? candles.at(-1) : raw.at(-1);
  const chartSession = (series || daily) && last ? istDate.format(last.start) : session;
  const previous = Boolean(!daily && chartSession && quoteSession && chartSession < quoteSession);
  const baseline = daily ? candles.at(-2)?.close : history.previousClose ?? (quoteSession === session ? quote?.previousClose : null);
  const chartChange = last && baseline && baseline > 0 ? last.close - baseline : null;
  const chartPercent = chartChange !== null && baseline ? chartChange / baseline * 100 : null;
  const previousObservation = series?.candles.at(-2)?.close;
  const observationChange = last && previousObservation !== undefined ? last.close - previousObservation : undefined;
  const price = series?.formatPrice ?? (traded ? formatStockPrice : undefined);
  const showChart = chartSession && last && candles.length > 0;
  const quoteDate = quoteSession ? eventDate.format(new Date(`${quoteSession}T00:00:00+05:30`)) : null;
  const loading = !showChart && (series ? series.loading : daily ? dailyHistory.loading : !historyLoaded);
  const failed = series ? series.failed : daily ? dailyHistory.failed : historyFailed;
  const retryCandles = series ? series.retry : daily ? dailyHistory.retry : retry;
  const through = session && quoteSession === session && quote?.timestamp != null
    ? Math.min(bounds?.close ?? nseCashClose(session), Math.floor(quote.timestamp / 60_000) * 60_000) - 60_000 : undefined;
  const complete = traded && !daily && !recovering && !historyFailed && !!session
    && !(quote?.marketState === 'OPEN' && quoteSession && quoteSession > session) && completeVolumeSession(raw, session, through, bounds);
  const hasVolume = (traded || series) && candles.some(({ volume }) => volume != null);
  const line = series?.line;
  const unavailable = useMemo((): StudyAvailability => {
    const noVolume = 'Traded volume unavailable for NIFTY 50 spot.';
    if (generic) return {
      volume: hasVolume ? undefined : 'Traded volume unavailable.',
      vwap: daily || !hasVolume ? 'Session VWAP requires intraday traded volume.' : undefined,
      atr: line ? 'Average True Range requires OHLC candles.' : undefined,
      PRICE_ACTION_STRATEGY: line ? 'Price Action Strategy requires OHLC candles.' : undefined,
      supertrend: line ? 'Supertrend requires OHLC candles.' : undefined,
      pivots: canPivot ? undefined : 'Completed pivot candles unavailable for this instrument.',
    };
    return {
      volume: !traded ? noVolume : !hasVolume ? 'Traded volume unavailable.' : undefined,
      vwap: daily ? 'Session VWAP is available on intraday timeframes.' : !traded ? noVolume
        : !complete ? 'Session VWAP incomplete. Waiting for the session’s candle and volume data.' : undefined,
    };
  }, [daily, traded, hasVolume, complete, generic, line, canPivot]);
  const pivotPlot = useMemo(() => canPivot && pivot?.visible && pivot.pivot ? {
    sets, settings: pivot.pivot, color: pivot.color, calendar, utc: spot, providerSession: forexSpot, precision: forex?.precision,
  } : undefined, [canPivot, pivot, sets, calendar, spot, forexSpot, forex?.precision]);
  const pivotResource = mcx ? mcxPivots : spot ? spotPivots : forex ? fxPivots : pivotHistory;
  const pivotMessage = pivotResource.loading ? 'Loading completed pivot candles…' : pivotResource.failed
    ? 'Completed pivot candles could not be loaded.' : undefined;
  const asOf = quoteTimestamp(series?.quote?.freshness.timestamp);
  const quoteIso = asOf === null ? null : new Date(asOf).toISOString();
  const observation = series?.quote?.freshness.observationDate;
  const timeframeControl = (
    <Dropdown className="mp-nifty-control" aria-label="Chart timeframe" value={intervals.length ? timeframe : ''} disabled={!intervals.length}
      onChange={(event) => onTimeframe(event.target.value as NiftyTimeframe)}>
      {!intervals.length && <option value="">—</option>}
      {intervals.map((interval) => <option key={interval}>{interval}</option>)}
    </Dropdown>
  );
  const option = series?.option;
  const bookQuery = listingId ? new URLSearchParams({ stock: listingId })
    : option?.contract ? new URLSearchParams({ index: 'nifty-50', contract: option.contract.key, expiry: option.contract.expiry })
    : mcx ? new URLSearchParams({ contract: mcx.key, expiry: mcx.expiry }) : undefined;
  const orders = useOrderControls(chartLink?.id ?? 'primary', {
    key: option?.contract?.key ?? mcx?.key ?? (traded ? quote?.instrumentKey : undefined),
    expiry: option?.contract?.expiry ?? mcx?.expiry, contract: option?.contract,
    underlying: row.id === 'nifty-50' ? 'NIFTY' : undefined,
  }, traded ? quote?.value ?? undefined : last?.close, option ? !option.streaming || !option.lastTrade || Date.now() - option.lastTrade > 90000
    : !traded && !mcx || Date.now() - (quote?.timestamp ?? asOf ?? 0) > 90000);
  const indicatorControl = (<>
    {!line && orders.controls}
    <IndicatorPicker instances={instances} disabled={Boolean(forex && !showChart)} unavailable={forex ? unavailable : line ? { PRICE_ACTION_STRATEGY: unavailable.PRICE_ACTION_STRATEGY } : undefined}
      onPreset={spot || mcx || forex ? undefined : () => { onTimeframe('15m'); setInstances(niftyIntradayPreset()); }}
      onAdd={(definition) => {
        const instance = createIndicator(definition, instances);
        setInstances((current) => current.filter(({ definitionId }) => definitionId === definition.id).length < (definition.maxInstances ?? 1)
          ? [...current, instance] : current);
      }} />
  </>);
  const fitControl = <button className="mp-nifty-control mp-nifty-fit" type="button" aria-label="Fit chart" title="Fit chart"
    disabled={!showChart} onClick={() => chart.current?.fit()}>
    <FrameCorners size={16} aria-hidden="true" />
  </button>;
  return (
    <Panel title={spot || mcx || forex ? row.label : `${row.label} ${series?.option || (us && indexIntervals[timeframe] > 1440) ? `· ${timeframe}` : daily ? 'Daily' : 'Intraday'}`}
      icon={<ChartBar weight="fill" />} className="mp-nifty" busy={loading}
      accessory={!sharedControls && <div className="mp-nifty-controls">
        {instrumentControl}{timeframeControl}{indicatorControl}{layoutControls ? layoutControls(fitControl) : fitControl}
      </div>}>
      {timeframeTarget && createPortal(timeframeControl, timeframeTarget)}
      {chartControlsTarget && createPortal(indicatorControl, chartControlsTarget)}
      {fitControlTarget && createPortal(fitControl, fitControlTarget)}
      {!showChart && drawingToolsTarget && createPortal(<NiftyDrawingTools />, drawingToolsTarget)}
      <div className="mp-chart-summary">
        {us && <>
          <span className="mp-fx-feed" title={us.feed === 'iex' ? iexNotice : undefined}>
            {us.disconnected ? 'DISCONNECTED' : us.adjusted ? 'SPLIT' : us.quote?.source ?? 'REST'} · {us.feed?.toUpperCase()}
          </span>
          {us.status && us.status !== 'COMPLETED' && <small>{us.status}</small>}
          {us.quote && us.quote.source !== 'MARKET CLOSED' && <small>{us.quote.session.replaceAll('_', ' ')}</small>}
          {indexIntervals[timeframe] < 1440 && <label><input type="checkbox" checked={us.extended}
            onChange={e => us.setExtended(e.target.checked)} /> Extended hours</label>}
          <Dropdown className="mp-nifty-control" aria-label="US chart time zone" value={us.zone}
            onChange={e => us.setZone(e.target.value as typeof us.zone)}>
            <option value="Asia/Kolkata">IST</option><option value="America/New_York">ET</option><option value="UTC">UTC</option>
          </Dropdown>
          <label><input type="checkbox" checked={us.adjusted} onChange={e => us.setAdjusted(e.target.checked)} /> Split adjusted</label>
        </>}
        {us?.quote?.price != null && series ? <>
          <strong>{series.formatPrice(us.quote.price)}</strong>
          <ChangeIndicator percent={us.quote.percent} />
          {us.quote.lastTrade && <time dateTime={us.quote.lastTrade}>{new Date(us.quote.lastTrade).toLocaleString('en-GB', { timeZone: us.zone, timeZoneName: 'short' })}</time>}
        </> : series?.quote?.value && series.quote.value !== '—' ? <>
          <strong>{series.quote.value}{series.unit.includes('/') ? `/${series.unit.split('/')[1]}` : ''}</strong>
          {series.quote.change}<QuoteFreshness {...series.quote.freshness} />
          {observation ? <time dateTime={observation}>{sessionDateLabel(observation)}</time>
            : quoteIso && <time dateTime={quoteIso}>{quoteTime(quoteIso)}</time>}
        </> : series && last ? <>
          <strong>{series.formatPrice(last.close)}</strong>
          {!mcx && observationChange !== undefined && (series.unit === 'percent' || series.unit === 'bps'
            ? <ChangeIndicator basisPoints={series.unit === 'percent' ? observationChange * 100 : observationChange} period="Observation" />
            : <ChangeIndicator percent={previousObservation ? observationChange / previousObservation * 100 : null}
              amount={observationChange} precision={series.precision} period="Observation" />)}
          <time dateTime={new Date(last.start).toISOString()}>{daily ? eventDate.format(last.start) : `${clock.format(last.start)} IST`}</time>
        </> : quote?.value != null ? <>
          <strong>{price ? price(quote.value) : formatValue(quote.value, 2)}</strong>
          <ChangeIndicator percent={quote.sessionChangePercent} amount={quote.sessionChange ?? undefined} precision={2} />
          <UpstoxQuoteTime row={row} />
        </> : showChart ? <>
            <strong>{price ? price(last.close) : formatValue(last.close, 2)}</strong>
            {chartChange !== null && <ChangeIndicator percent={chartPercent} amount={chartChange} precision={2} />}
            <UpstoxQuoteTime row={row} />
        </> : loading && <>
          <Skeleton width="8rem" height="1.2rem" /><Skeleton width="3.4rem" /><Skeleton width="1.8rem" />
        </>}
        {mcx && <span className="mp-commodity-expiry">Expiry <time dateTime={mcx.expiry}>{sessionDateLabel(mcx.expiry)}</time></span>}
        {forex && <span className="mp-fx-feed">{forexSpot ? 'Spot FX' : 'Reference rate'}</span>}
      </div>
      <div className="mp-nifty-context">
        {mcx?.partial && showChart && <p className="mp-chart-session" role="status">Latest MCX candles are delayed.</p>}
        {intervalNotice && <p className="mp-chart-session" role="status">{intervalNotice}</p>}
        {archive.failed && <PanelFeedback retry={archive.loadOlder}>Could not load earlier candles.</PanelFeedback>}
        {series?.option?.liveMessage && <p className="mp-chart-session" role="status">{series.option.liveMessage}</p>}
        {showChart && series?.option?.historyMessage && <p className="mp-chart-session" role="status">{series.option.historyMessage}</p>}
        {showChart && series?.option?.failed && <p className="mp-chart-session" role="status">Upstox option history could not be refreshed.</p>}
        {series?.staleAt && <PanelFeedback retry={retryCandles}>
          Stale Delta India data · Updated <time dateTime={series.staleAt}>{quoteTime(series.staleAt)}</time>
        </PanelFeedback>}
        {showChart && previous && <>
          <p className="mp-chart-session">{quoteDate} minute candles unavailable.</p>
          <p className="mp-chart-session">Previous session · {eventDate.format(last.start)}</p>
        </>}
      </div>
      {showChart ? <NiftyCandlestickChart bookQuery={bookQuery?.toString()} orders={orders.overlay} zone={us?.zone} loadOlder={us?.loadOlder ?? archive.loadOlder} ref={chart} key={`${series?.identity ?? row.id}:${forex || spot ? 'spot' : daily ? 'daily' : chartSession}:${timeframe}`} candles={visibleCandles}
        warmup={noWarmup} pivot={pivotPlot} pivotMessage={pivotMessage}
        historyStart={mcx ? mcx.history?.candles[0] && istDate.format(mcx.history.candles[0].start)
          : daily ? undefined : earlier.at(-1)?.session}
        initialBars={us ? 160 : !daily && earlier.length ? (timeframe === '1m' ? 550 : 200) : mcx?.initialBars}
        timeframe={timeframe} label={row.label} unavailable={unavailable} sizes={sizes} saveSizes={saveSizes}
        instances={instances} onChange={updateIndicator} onRemove={removeIndicator} instrument={listingId ?? series?.identity ?? row.id} {...drawings}
        toolsActive={toolsActive} sharedDrawings={sharedDrawings} drawingToolsTarget={drawingToolsTarget}
        line={line} formatPrice={price} precision={series?.precision} minMove={mcx?.minMove}
        actionTick={series?.actionTick} continuous={series?.continuous} actionCalendar={series?.pivots || series?.option ? calendar : undefined}
        marketWindows={marketWindows} sessionGaps={Boolean(mcx || forex)}
        chartLink={chartLink} cashSessions={generic ? undefined : calendar} retry={failed ? retryCandles : undefined} /> : <>
        <div className="mp-nifty-ohlc" aria-hidden="true">
          {loading && Array.from({ length: 5 }, (_, index) => <Skeleton key={index} width="min(5ch, 13%)" />)}
        </div>
        {loading ? <div className="mp-nifty-canvas mp-nifty-grid" aria-hidden="true" /> :
          <div className="mp-nifty-canvas">
            <PanelFeedback retry={failed ? retryCandles : undefined}>
              {failed ? `Could not load chart history for ${row.label}.` : forex && !forexSpot
                ? 'Spot candles unavailable for this reference rate.' : series?.option?.historyMessage
                ?? (series?.option ? 'No Upstox candles in the requested window.' : `Chart history unavailable for ${row.label}.`)}
            </PanelFeedback>
          </div>}
      </>}
    </Panel>
  );
}
