import { createBookFeed } from '@/features/market-pulse/orderBook';
import { OrderBookPanel } from './OrderBookPanel';
import { createOrderBookPlot } from './orderBookPlot';
import { OrderPlot } from '@/features/chart-orders/orderPlot';
import { ChartOrderOverlay } from '@/features/chart-orders/ChartOrderOverlay';
import type { OverlayProps } from '@/features/chart-orders/OrderControls';
import { memo, useCallback, useEffect, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent,
  type Ref, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { TickMarkType, CrosshairMode, LineSeries, type CandlestickData, type IChartApi, type ISeriesApi, type MouseEventParams, type UTCTimestamp, type WhitespaceData } from 'lightweight-charts';
import { subscribeTheme } from '@/lib/applyTheme';
import { isComposingKey, isShortcutTarget } from '@/lib/keyboardShortcuts';
import { clock, eventDate, formatValue, istDate } from '@/features/market-pulse/marketFormat';
import type { IndicatorInstance, PaneSizes } from '@/features/market-pulse/indicators/definitions';
import type { NiftyCandle, NiftyTimeframe } from '@/features/market-pulse/indicators/niftyCandles';
import { indexIntervals } from '@/features/market-pulse/indexModel';
import type { McxWindow } from '@/features/market-pulse/mcxDataService';
import { barTime, canonicalWindow, coveredWindow, type ChartLink, type SynchronizedChart } from '@/features/market-pulse/chartSync';
import { createTradingViewChart, createTradingViewLineChart, renderCandles } from '@/features/market-pulse/tradingViewChart';
import { NiftyDrawingTools, type CursorMode } from './NiftyDrawingTools';
import { lineShortcuts, lineTools } from './niftyLineTools';
import { createPriceActionPlot } from './priceActionPlot';
import { PriceActionLegend } from './PriceActionControls';
import type { Trend } from '@/features/market-pulse/indicators/price-action/engine';
import { IndicatorLegend } from './NiftyIndicatorControls';
import { candleTime, createIndicatorPlot, type StudyAvailability } from './niftyIndicatorPlot';
import { createPivotPlot, type PivotPlotData } from './niftyPivotPlot';
import { canUseDrawingTool, createNiftyDrawings, isPlacementTool, type DrawingAnchor, type DrawingFlags,
  type DrawingTool, type DrawingStore } from './niftyTrendLines';
import { pivotDateStart, pivotSetAt, type PivotSession } from '@/features/market-pulse/indicators/pivots';
import { futureChartSlots, readoutStart, type FutureSlot } from './niftyChartTimeline';

function chartPoints(candles: NiftyCandle[], timeframe: NiftyTimeframe, sessionGaps: boolean) {
  const points: (CandlestickData<UTCTimestamp> | WhitespaceData<UTCTimestamp>)[] = [];
  const duration = indexIntervals[timeframe] * 60_000;
  candles.forEach(({ start, open, high, low, close, session, marketSessionOpen }, index) => {
    // Keep missing candles on the time axis so data gaps stay visible.
    const previous = candles[index - 1];
    const sameSession = previous?.session === session && previous?.marketSessionOpen === marketSessionOpen;
    if (previous && timeframe !== '1D' && sameSession) {
      for (let gap = previous.start + duration; gap < start; gap += duration) {
        points.push({ time: candleTime(gap) });
      }
    } else if (previous && sessionGaps && start - previous.start > duration) {
      points.push({ time: candleTime(previous.start + duration) });
    }
    points.push({ time: candleTime(start), open, high, low, close });
  });
  return points;
}

function chartWindow(chart: IChartApi, history: number) {
  const margin = Math.max(3, Math.ceil(history * .1));
  chart.timeScale().setVisibleLogicalRange({ from: -margin, to: history - 1 + margin });
}

function fitTimeline(chart: IChartApi, history: number, future: number) {
  const scale = chart.timeScale();
  if (future) {
    const padding = Math.min(future, Math.max(3, Math.ceil(history * 0.15)));
    scale.setVisibleLogicalRange({ from: 0, to: history - 1 + padding });
  } else {
    scale.fitContent();
  }
}

interface IndicatorProps {
  instances: IndicatorInstance[];
  onChange: (instance: IndicatorInstance) => void;
  onRemove: (id: string) => void;
}

type IndicatorPlot = ReturnType<typeof createIndicatorPlot>;

const NiftyChartSurface = memo(function NiftyChartSurface({ host, dot, timeframe, trend, instances, onChange, onRemove, onBlur,
  onKeyDown, registerLegend, registerOutput, label, unavailable, pivotMessage, tool, hint, line }: IndicatorProps & {
  trend: Trend;
  host: RefObject<HTMLDivElement | null>;
  dot: RefObject<HTMLSpanElement | null>;
  timeframe: NiftyTimeframe;
  onBlur: () => void;
  onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => void;
  registerLegend: (id: string, node: HTMLDivElement | null) => void;
  registerOutput: (id: string, index: number, node: HTMLOutputElement | null) => void;
  label: string;
  unavailable: StudyAvailability;
  pivotMessage?: string;
  tool: DrawingTool;
  hint?: string;
  line: boolean;
}) {
  const instructions = useId();
  const action = !line && instances.find(item => item.visible && item.priceAction)?.priceAction;
  const messages = [...new Set(instances.flatMap(({ definitionId }) => unavailable[definitionId] ? [unavailable[definitionId]] : []))];
  return <>
    <span id={instructions} className="mp-sr-only">Use the left and right arrow keys to explore {line ? 'values' : 'candles'}.
      Press Delete or Backspace to remove a selected drawing.</span>
    <div className="mp-nifty-plot" data-lower-panes={instances.filter(({ pane }) => pane === 'lower').length}>
      <div className="mp-nifty-canvas" ref={host} tabIndex={0} role="group" data-drawing-tool={tool}
        aria-label={`${label} ${timeframe === '1D' ? 'daily' : `${indexIntervals[timeframe]}-minute`} ${line ? 'line' : 'candlestick'} chart`}
        aria-describedby={instructions}
        onBlur={onBlur} onKeyDown={onKeyDown}>
        <span className="mp-nifty-cursor-dot" aria-hidden="true" ref={dot} hidden />
      </div>
      {hint && <div className="mp-nifty-drawing-hint" role="status">{hint}</div>}
      <div className="mp-indicator-legends">
        {instances.map((instance) => <div key={instance.id}
          className={`mp-indicator-legend-position mp-indicator-legend-${instance.pane}`}
          ref={(node) => registerLegend(instance.id, node)}>
          <IndicatorLegend trend={trend} instance={instance} onChange={onChange} onRemove={() => onRemove(instance.id)}
            valueRef={(index, node) => registerOutput(instance.id, index, node)} />
        </div>)}
        {messages.length > 0 && <div className="mp-indicator-unavailable" role="status">{messages.join(' ')}</div>}
        {pivotMessage && <div className="mp-indicator-unavailable" role="status">{pivotMessage}</div>}
      </div>
      {action && action.legend && <PriceActionLegend options={action} />}
    </div>
  </>;
});

export interface NiftyChartHandle {
  fit: () => void;
  snapshotRange?: () => (() => void) | undefined;
}

const defaultPrice = (value: number) => formatValue(value, 2);

export function NiftyCandlestickChart({ zone, loadOlder, initialBars, ref, candles, warmup, timeframe, instances, onChange, onRemove, retry, label,
  unavailable, sizes, saveSizes, pivot, pivotMessage, historyStart, cursorMode, onCursorChange, magnet, onMagnetChange,
  instrument, drawings, updateDrawings, drawingFlags, onDrawingFlagsChange, toolsActive = true, sharedDrawings, drawingToolsTarget,
  line = false, formatPrice, precision = 2, minMove, chartLink, cashSessions, continuous, actionCalendar, actionTick,
  marketWindows, sessionGaps = false, orders, journalOverlay, bookQuery }: IndicatorProps & DrawingStore & {
  orders?: OverlayProps;
  bookQuery?: string;
  journalOverlay?: (chart: IChartApi, series: ISeriesApi<'Candlestick'>) => () => void;
  zone?: string; loadOlder?: () => void; initialBars?: number; ref?: Ref<NiftyChartHandle>;
  candles: NiftyCandle[]; warmup: NiftyCandle[]; timeframe: NiftyTimeframe; retry?: () => void;
  label: string; unavailable: StudyAvailability; sizes: PaneSizes; saveSizes: (sizes: PaneSizes) => void;
  pivot?: PivotPlotData; pivotMessage?: string; historyStart?: string;
  cursorMode: CursorMode; onCursorChange: (mode: CursorMode) => void;
  magnet: boolean; onMagnetChange: (enabled: boolean) => void;
  instrument: string;
  drawingFlags: DrawingFlags;
  onDrawingFlagsChange: (flags: DrawingFlags) => void;
  toolsActive?: boolean;
  sharedDrawings?: boolean;
  drawingToolsTarget?: HTMLElement | null;
  line?: boolean;
  formatPrice?: (value: number) => string;
  precision?: number;
  minMove?: number;
  chartLink?: ChartLink;
  actionTick?: number;
  continuous?: boolean;
  actionCalendar?: ReadonlyMap<string, PivotSession>;
  cashSessions?: ReadonlyMap<string, PivotSession>;
  marketWindows?: readonly McxWindow[];
  sessionGaps?: boolean;
}) {
  const host = useRef<HTMLDivElement>(null);
  const drawingActive = useRef(toolsActive);
  const dot = useRef<HTMLSpanElement>(null);
  const [orderPlot, setOrderPlot] = useState<OrderPlot>();
  const manageOrders = !!orders && !line;
  const plot = useRef<(Pick<ReturnType<typeof createTradingViewChart>, 'chart'>
    & { points: ReturnType<typeof chartPoints>; future: FutureSlot[]; timeline: ISeriesApi<'Line'>;
      book?: ReturnType<typeof createOrderBookPlot>;
      action?: ReturnType<typeof createPriceActionPlot>;
      indicators: IndicatorPlot; pivot: ReturnType<typeof createPivotPlot>;
      series: ISeriesApi<'Candlestick'> | ISeriesApi<'Line'>; render: (previous: ReturnType<typeof chartPoints>, next: ReturnType<typeof chartPoints>) => void;
      drawing: ReturnType<typeof createNiftyDrawings>; savedCrosshair: CrosshairMode; crosshair: CrosshairMode; dotVisible: boolean }) | null>(null);
  const previousHistoryStart = useRef<string>(undefined);
  const points = useMemo(() => chartPoints(candles, timeframe, sessionGaps), [candles, timeframe, sessionGaps]);
  const lastStart = candles.at(-1)?.start;
  const future = useMemo(() => futureChartSlots(lastStart, timeframe, cashSessions, sessionGaps ? marketWindows ?? [] : undefined),
    [lastStart, timeframe, cashSessions, sessionGaps, marketWindows]);
  const [selectedTime, setSelectedTime] = useState<UTCTimestamp>();
  const [{ tool, hint }, setDrawingStatus] = useState<{ tool: DrawingTool; hint?: string }>({ tool: 'cursor' });
  const [drawingSelected, setDrawingSelected] = useState(false);
  const [textAnchor, setTextAnchor] = useState<DrawingAnchor>();
  const noteInput = useRef<HTMLInputElement>(null);
  const selection = useRef<UTCTimestamp>(undefined);
  const latestCandles = useRef(candles);
  const syncSurface = useRef<{ hover: (time?: number) => void; dataChanged: (refit: boolean) => void;
    stopViewportGesture: () => void; resetViewport: () => void; dispose: () => void }>(null);
  const legendNodes = useRef(new Map<string, HTMLDivElement>());
  const outputNodes = useRef(new Map<string, Map<number, HTMLOutputElement>>());
  const readout = readoutStart(selectedTime, lastStart);
  const displayed = (readout === lastStart ? undefined : candles.find(({ start }) => candleTime(start) === selectedTime))
    ?? candles[candles.length - 1];
  const select = useCallback((time?: UTCTimestamp) => {
    selection.current = time;
    setSelectedTime(time);
    plot.current?.indicators.crosshair(time);
  }, []);

  useImperativeHandle(ref, () => ({
    snapshotRange() {
      const range = plot.current?.chart.timeScale().getVisibleLogicalRange();
      if (range) return () => plot.current?.chart.timeScale().setVisibleLogicalRange(range);
    },
    fit() {
      const current = plot.current;
      if (!current) return;
      syncSurface.current?.resetViewport();
      current.chart.priceScale('right').applyOptions({ autoScale: true });
      fitTimeline(current.chart, current.points.length, current.future.length);
    },
  }), []);

  useEffect(() => {
    const element = host.current;
    const cursorDot = dot.current;
    if (!element || !cursorDot) return;
    const surface = line ? { kind: 'line' as const, ...createTradingViewLineChart(element, timeframe === '1D') }
      : { kind: 'candles' as const, ...createTradingViewChart(element, indexIntervals[timeframe] >= 1440, true) };
    const { chart, series, applyColors } = surface;
    const manager = manageOrders && surface.kind === 'candles' ? new OrderPlot(chart, surface.series, element) : undefined;
    setOrderPlot(manager);
    // Reserve future time without adding prices to the candle, line or indicator series.
    const timeline = chart.addSeries(LineSeries, { visible: false });
    chart.applyOptions({ timeScale: { allowShiftVisibleRangeOnWhitespaceReplacement: true } });
    const render = (previous: ReturnType<typeof chartPoints>, next: ReturnType<typeof chartPoints>) => {
      if (surface.kind === 'line') {
        surface.series.setData(next.map((point) => 'close' in point
          ? { time: point.time, value: point.close } : { time: point.time }));
      } else {
        renderCandles(chart, surface.series, previous, next, true, false);
      }
    };
    const indicators = createIndicatorPlot(chart, element, saveSizes);
    const pivot = createPivotPlot(chart, series, timeframe);
    const drawing = createNiftyDrawings(chart, series, element, timeframe, instrument, updateDrawings,
      (tool, hint) => setDrawingStatus({ tool, hint }), setDrawingSelected, setTextAnchor, () => drawingActive.current);
    const crosshair = chart.options().crosshair.mode;
    const current = { chart, series, render, points: [], future: [], timeline, indicators, pivot, drawing,
      savedCrosshair: crosshair, crosshair, dotVisible: false };
    plot.current = current;
    for (const [id, node] of legendNodes.current) indicators.legend(id, node);
    for (const [id, nodes] of outputNodes.current) for (const [index, node] of nodes) indicators.output(id, index, node);
    const applyTheme = () => {
      const { color, up, down } = applyColors();
      indicators.colors(color('--mp-muted'), up, down);
      drawing.setColors({ trend: color('--mp-focus'), up, down, neutral: color('--mp-muted'), surface: color('--mp-surface') });
    };
    applyTheme();
    const unsubscribeTheme = subscribeTheme(applyTheme);
    const onCrosshair = ({ point, time, paneIndex, sourceEvent }: MouseEventParams) => {
      select(point && typeof time === 'number' ? time : undefined);
      if (sourceEvent) syncSurface.current?.hover(point && typeof time === 'number' ? time : undefined);
      if (!point) cursorDot.hidden = true;
      if (!current.dotVisible || !point || !sourceEvent || paneIndex === undefined) return;
      const { clientX, clientY, localX, localY } = sourceEvent;
      const { width, height } = chart.paneSize(paneIndex);
      // The chart clamps its event point while dragging beyond the pane.
      cursorDot.hidden = localX < 0 || localX >= width || localY < 0 || localY >= height;
      if (!cursorDot.hidden) {
        const { left, top } = element.getBoundingClientRect();
        cursorDot.style.transform = `translate(${clientX - left}px, ${clientY - top}px) translate(-50%, -50%)`;
      }
    };
    chart.subscribeCrosshairMove(onCrosshair);
    let dragStart: PointerEvent | undefined;
    const onPointerDown = (event: PointerEvent) => {
      dragStart = undefined;
      const chartElement = chart.chartElement();
      if (event.defaultPrevented || !event.isPrimary || event.button !== 0
        || !(event.target instanceof Node) || !chartElement.contains(event.target)) return;
      const { left, top } = chartElement.getBoundingClientRect();
      const { width, height } = chart.paneSize(0);
      const x = event.clientX - left - chart.priceScale('left').width();
      const y = event.clientY - top;
      if (x >= 0 && x < width && y >= 0 && y < height) dragStart = event;
    };
    const onPointerMove = (event: PointerEvent) => {
      if (!dragStart || dragStart.pointerId !== event.pointerId || !(event.buttons & 1)
        || Math.hypot(event.clientX - dragStart.clientX, event.clientY - dragStart.clientY) < 4) return;
      dragStart = undefined;
      // Lightweight Charts can only scroll the price range with auto scale disabled.
      chart.priceScale('right').applyOptions({ autoScale: false });
    };
    const endDrag = () => { dragStart = undefined; };
    element.addEventListener('pointerdown', onPointerDown);
    element.addEventListener('pointermove', onPointerMove, true);
    element.addEventListener('pointerup', endDrag);
    element.addEventListener('pointercancel', endDrag);
    return () => {
      syncSurface.current?.dispose();
      unsubscribeTheme();
      chart.unsubscribeCrosshairMove(onCrosshair);
      element.removeEventListener('pointerdown', onPointerDown);
      element.removeEventListener('pointermove', onPointerMove, true);
      element.removeEventListener('pointerup', endDrag);
      element.removeEventListener('pointercancel', endDrag);
      drawing.destroy();
      plot.current?.book?.destroy();
      plot.current?.action?.destroy();
      indicators.destroy();
      pivot.destroy();
      releaseOverlay.current?.();
      releaseOverlay.current = undefined;
      manager?.destroy();
      chart.remove();
      plot.current = null;
    };
  }, [instrument, saveSizes, select, timeframe, updateDrawings, line, manageOrders]);

  useEffect(() => {
    if (!zone || !plot.current) return;
    const timeZone = indexIntervals[timeframe] >= 1440 ? 'America/New_York' : zone;
    const date = new Intl.DateTimeFormat('en-GB', { timeZone, day: 'numeric', month: 'short', year: 'numeric' });
    const hour = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit' });
    const month = new Intl.DateTimeFormat('en-GB', { timeZone, month: 'short' });
    const day = new Intl.DateTimeFormat('en-GB', { timeZone, day: 'numeric', month: 'short' });
    plot.current.chart.applyOptions({
      timeScale: { tickMarkFormatter: (time: unknown, type: TickMarkType) => {
        if (typeof time !== 'number') return null;
        if (type === TickMarkType.Year) return String(new Date(time * 1000).getUTCFullYear());
        return (type === TickMarkType.Month ? month : type === TickMarkType.DayOfMonth ? day : hour).format(time * 1000);
      } },
      localization: { timeFormatter: (time: unknown) => typeof time === 'number'
        ? date.format(time * 1000) + (indexIntervals[timeframe] < 1440 ? ' ' + hour.format(time * 1000) : '') : '' },
    });
  }, [zone, timeframe, instrument, line, saveSizes, select, updateDrawings]);

  useEffect(() => {
    if (formatPrice) plot.current?.series.applyOptions({
      priceFormat: { type: 'custom', formatter: formatPrice, minMove: minMove ?? 10 ** -precision },
    });
  }, [formatPrice, precision, minMove, instrument, line, timeframe, saveSizes, select, updateDrawings]);

  useEffect(() => {
    const current = plot.current;
    if (!current) return;
    current.dotVisible = tool === 'cursor' && cursorMode === 'Dot';
    if (!current.dotVisible && dot.current) dot.current.hidden = true;
    // Hidden suppresses the lines, labels and series markers while hover events keep firing.
    const mode = isPlacementTool(tool) ? CrosshairMode.Normal
      : tool === 'cursor' && cursorMode === 'Cross' ? current.savedCrosshair : CrosshairMode.Hidden;
    if (current.crosshair !== mode) {
      current.crosshair = mode;
      current.chart.applyOptions({ crosshair: { mode } });
    }
  }, [cursorMode, instrument, saveSizes, timeframe, tool, updateDrawings]);

  const reviewMode = !!journalOverlay;
  useEffect(() => {
    latestCandles.current = candles;
    const current = plot.current;
    if (!current) return;
    syncSurface.current?.stopViewportGesture();
    current.render(current.points, points);
    if (current.future !== future) current.timeline.setData(future.map(({ time }) => ({ time })));
    const refit = !current.points.length || (previousHistoryStart.current !== historyStart && !current.drawing.isInteracting());
    if (refit && initialBars && points.length > initialBars + 20) {
      current.chart.timeScale().setVisibleLogicalRange({ from: points.length - initialBars, to: points.length + 12 });
    } else if (refit && reviewMode) {
      chartWindow(current.chart, points.length);
    } else if (refit) fitTimeline(current.chart, points.length, future.length);
    previousHistoryStart.current = historyStart;
    current.points = points;
    current.future = future;
    current.drawing.setPoints([...points, ...future], !line);
    syncSurface.current?.dataChanged(refit);
  }, [candles, future, historyStart, line, points, initialBars, reviewMode]);

  useEffect(() => {
    const scale = plot.current?.chart.timeScale();
    if (!scale || !loadOlder) return;
    const onRange = (range: { from: number } | null) => {
      if (range && range.from < 12 && latestCandles.current.length) loadOlder();
    };
    scale.subscribeVisibleLogicalRangeChange(onRange);
    return () => scale.unsubscribeVisibleLogicalRangeChange(onRange);
  }, [instrument, timeframe, loadOlder, line, saveSizes, select, updateDrawings]);

  useEffect(() => { plot.current?.drawing.sync(drawings); }, [drawings]);
  useEffect(() => { plot.current?.drawing.setFlags(drawingFlags); }, [drawingFlags, instrument, saveSizes, timeframe, updateDrawings]);
  useEffect(() => { plot.current?.drawing.setMagnet(magnet); }, [magnet, instrument, line, saveSizes, timeframe, updateDrawings]);
  useLayoutEffect(() => {
    drawingActive.current = toolsActive;
    if (!toolsActive) {
      plot.current?.drawing.cancel();
      setTextAnchor(undefined);
    }
  }, [toolsActive]);
  useEffect(() => { if (textAnchor) noteInput.current?.focus({ preventScroll: true }); }, [textAnchor]);
  const [trend, setTrend] = useState<Trend>('NEUTRAL');
  const action = line ? undefined : instances.find(item => item.visible && item.priceAction)?.priceAction;
  const enabled = !!action;
  useEffect(() => {
    const surface = plot.current;
    const element = host.current;
    if (!surface || !element || !enabled) return;
    const overlay = createPriceActionPlot(surface.chart, surface.series, element, {
      instrument, timeframe, tick: actionTick ?? minMove ?? 10 ** -precision, cash: actionCalendar ?? cashSessions, continuous,
    }, precision, setTrend);
    surface.action = overlay;
    return () => { overlay.destroy(); surface.action = undefined; };
  }, [enabled, instrument, timeframe, actionTick, minMove, precision, cashSessions, actionCalendar, continuous, saveSizes, select, updateDrawings, line]);
  useEffect(() => { plot.current?.action?.sync(action, warmup, candles); },
    [action, warmup, candles, instrument, timeframe, actionTick, minMove, precision, cashSessions, actionCalendar, continuous, saveSizes, select, updateDrawings, line]);

  useEffect(() => { plot.current?.pivot.sync(pivot, candles); }, [pivot, candles]);

  const bookInstance = instances.find(instance => instance.visible && instance.book);
  const book = bookInstance?.book;
  const seconds = book?.seconds;
  const from = candles[0]?.start;
  const feed = useMemo(() => seconds && from != null ? createBookFeed(bookQuery, from, seconds) : undefined,
    [bookQuery, from, seconds]);
  const toggleBook = useCallback(() => {
    if (book && bookInstance) onChange({ ...bookInstance, book: { ...book, collapsed: !book.collapsed } });
  }, [book, bookInstance, onChange]);
  useEffect(() => {
    const current = plot.current;
    if (!current || !host.current || !feed || !book || !bookQuery) return;
    const overlay = createOrderBookPlot(current.chart, current.series, host.current, feed,
      book, indexIntervals[timeframe] * 60_000, precision);
    current.book = overlay;
    return () => { overlay.destroy(); current.book = undefined; };
  }, [feed, book, bookQuery, instrument, saveSizes, select, timeframe, updateDrawings, line, manageOrders, precision]);
  useEffect(() => { plot.current?.book?.sync(candles); },
    [candles, feed, book, bookQuery, instrument, saveSizes, select, timeframe, updateDrawings, line, manageOrders, precision]);

  const releaseOverlay = useRef<(() => void) | undefined>(undefined);
  useEffect(() => {
    const current = plot.current;
    if (!current || line || !journalOverlay) return;
    releaseOverlay.current = journalOverlay(current.chart, current.series as ISeriesApi<'Candlestick'>);
    return () => {
      releaseOverlay.current?.();
      releaseOverlay.current = undefined;
    };
  }, [journalOverlay, instrument, saveSizes, select, timeframe, updateDrawings, line]);

  useEffect(() => { plot.current?.indicators.sync(instances, warmup, candles, unavailable, sizes); },
    [instances, warmup, candles, unavailable, sizes]);

  useEffect(() => {
    const current = plot.current;
    const element = host.current;
    if (!chartLink || !current || !element) return;
    const { id, controller } = chartLink;
    const { chart, series } = current;
    const scale = chart.timeScale();
    const daily = timeframe === '1D';
    let byChartTime = new Map<number, NiftyCandle>();
    let byBarTime = new Map<number | string, NiftyCandle>();
    let applied: ReturnType<typeof coveredWindow>;
    let gestureUntil = 0;
    let touchInertia = false;
    let linked = false;
    let first: number | undefined, last: number | undefined;

    const stopViewportGesture = () => { gestureUntil = 0; touchInertia = false; };
    const adapter: SynchronizedChart = {
      crosshair(time) {
        const candle = time === undefined ? undefined : byBarTime.get(time);
        const target = candle && candleTime(candle.start);
        const visible = target === undefined ? null : scale.getVisibleRange();
        // The library snaps off-screen synthetic positions to the chart edge.
        if (candle && target !== undefined && visible && typeof visible.from === 'number' && typeof visible.to === 'number'
          && target >= visible.from && target <= visible.to) {
          chart.setCrosshairPosition(candle.close, target, series);
          select(target);
          linked = true;
        } else if (linked) {
          chart.clearCrosshairPosition();
          select();
          linked = false;
        }
      },
      dateRange(range) {
        const next = coveredWindow(latestCandles.current, daily, range);
        if (!next || (next.from === applied?.from && next.to === applied?.to)) return;
        stopViewportGesture();
        applied = next;
        scale.setVisibleRange(next);
      },
      resetViewport() {
        stopViewportGesture();
        applied = undefined;
      },
    };
    const dataChanged = (refit: boolean) => {
      const bars = latestCandles.current;
      byChartTime = new Map(bars.map((candle) => [candleTime(candle.start), candle]));
      byBarTime = new Map(bars.map((candle) => [barTime(candle.start, daily), candle]));
      if (refit || first !== bars[0]?.start || last !== bars.at(-1)?.start) {
        first = bars[0]?.start;
        last = bars.at(-1)?.start;
        applied = undefined;
      }
      controller.dataChanged(id);
    };
    const unregister = controller.register(id, adapter);
    // Range notifications arrive during a chart draw. Only a recent viewport gesture
    // can publish one; data renders and linked writes disarm it before changing the scale.
    const beginGesture = (event: Event) => {
      if (event instanceof PointerEvent && event.type === 'pointermove' && !event.buttons && event.pointerType !== 'touch') return;
      touchInertia = event.type === 'touchend';
      gestureUntil = performance.now() + 100;
    };
    const gestureEvents = ['pointermove', 'wheel', 'touchmove', 'touchend', 'dblclick'] as const;
    for (const event of gestureEvents) element.addEventListener(event, beginGesture, { capture: true, passive: true });
    const onRange = (range: Parameters<typeof canonicalWindow>[0] | null) => {
      if (!range || performance.now() > gestureUntil) return;
      if (touchInertia) gestureUntil = performance.now() + 100;
      applied = undefined;
      controller.range(id, adapter, canonicalWindow(range, daily));
    };
    const leave = () => controller.leave(id, adapter);
    element.addEventListener('pointerleave', leave);
    scale.subscribeVisibleTimeRangeChange(onRange);
    let disposed = false;
    const dispose = () => {
      if (disposed) return;
      disposed = true;
      scale.unsubscribeVisibleTimeRangeChange(onRange);
      element.removeEventListener('pointerleave', leave);
      for (const event of gestureEvents) element.removeEventListener(event, beginGesture, true);
      unregister();
      syncSurface.current = null;
    };
    syncSurface.current = {
      hover(time) {
        linked = false;
        const candle = time === undefined ? undefined : byChartTime.get(time);
        controller.cursor(id, adapter, candle && barTime(candle.start, daily));
      },
      dataChanged,
      stopViewportGesture,
      resetViewport: adapter.resetViewport,
      dispose,
    };
    dataChanged(true);
    return dispose;
  }, [chartLink, instrument, line, saveSizes, select, timeframe, updateDrawings]);

  const clearCrosshair = useCallback(() => {
    if (dot.current) dot.current.hidden = true;
    select();
    plot.current?.chart.clearCrosshairPosition();
  }, [select]);
  const onKeyDown = useCallback((event: KeyboardEvent<HTMLDivElement>) => {
    if (event.target !== host.current) return;
    const drawing = plot.current?.drawing;
    if ((event.key === 'Delete' || event.key === 'Backspace') && drawing?.deleteSelected()) {
      event.preventDefault();
      return;
    }
    const candles = latestCandles.current;
    const last = candles.length - 1;
    const selectedIndex = candles.findIndex(({ start }) => candleTime(start) === selection.current);
    const index = selectedIndex < 0 ? last : selectedIndex;
    const keys: Record<string, number> = {
      ArrowLeft: Math.max(0, index - 1), ArrowRight: Math.min(last, index + 1), Home: 0, End: last,
    };
    if (event.key === 'Escape') {
      if (drawing?.cancel()) { event.preventDefault(); event.stopPropagation(); }
      clearCrosshair();
    }
    else if (Object.hasOwn(keys, event.key)) {
      event.preventDefault();
      const candle = candles[keys[event.key]];
      const time = candleTime(candle.start);
      select(time);
      const current = plot.current;
      current?.chart.setCrosshairPosition(candle.close, time, current.series);
    }
  }, [clearCrosshair, select]);
  const registerLegend = useCallback((id: string, node: HTMLDivElement | null) => {
    if (node) legendNodes.current.set(id, node);
    else legendNodes.current.delete(id);
    plot.current?.indicators.legend(id, node);
  }, []);
  const registerOutput = useCallback((id: string, index: number, node: HTMLOutputElement | null) => {
    const nodes = outputNodes.current.get(id) ?? new Map<number, HTMLOutputElement>();
    if (node) nodes.set(index, node);
    else nodes.delete(index);
    if (nodes.size) outputNodes.current.set(id, nodes);
    else outputNodes.current.delete(id);
    plot.current?.indicators.output(id, index, node);
  }, []);
  const closeNote = () => {
    setTextAnchor(undefined);
    host.current?.focus({ preventScroll: true });
  };
  const activateTool = (next: DrawingTool) => {
    plot.current?.drawing.activate(next);
    closeNote();
  };

  const previousSession = displayed.session && displayed.session !== candles.at(-1)?.session;
  const drawingTools = toolsActive && <NiftyDrawingTools controls={{
    mode: cursorMode, tool, flags: drawingFlags, selected: drawingSelected, magnet,
    onDelete: () => { plot.current?.drawing.deleteSelected(); },
    onMagnetChange: (enabled) => {
      plot.current?.drawing.setMagnet(enabled);
      onMagnetChange(enabled);
    },
    onFlagsChange: (next) => {
      plot.current?.drawing.setFlags(next);
      if (next.hidden || next.locked) setTextAnchor(undefined);
      onDrawingFlagsChange(next);
    },
    onChange: (mode) => {
      setTextAnchor(undefined);
      plot.current?.drawing.activate('cursor');
      onCursorChange(mode);
    },
    onTool: activateTool,
  }} />;
  return <>
    <div className="mp-nifty-ohlc" role="status" aria-label={`${label} ${line ? 'observation' : 'candle'} values`}>
      <time dateTime={new Date(displayed.start).toISOString()}>{zone && indexIntervals[timeframe] < 1440
        ? new Date(displayed.start).toLocaleTimeString('en-GB', { timeZone: zone, hour: '2-digit', minute: '2-digit', timeZoneName: 'short' })
        : indexIntervals[timeframe] >= 1440 ? eventDate.format(displayed.start)
        : `${previousSession ? eventDate.format(displayed.start) + ' · ' : ''}${clock.format(displayed.start)} IST`}</time>
      {line ? <span>{(formatPrice ?? defaultPrice)(displayed.close)}</span>
        : (['open', 'high', 'low', 'close'] as const).map((field) =>
          <span key={field}><abbr title={field}>{field[0].toUpperCase()}</abbr> {(formatPrice ?? defaultPrice)(displayed[field])}</span>)}
      {displayed.provisional && <span>Provisional</span>}
    </div>
    <div className="mp-nifty-body" data-local-tools={toolsActive && !sharedDrawings} onKeyDown={(event) => {
      if (toolsActive && event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.repeat
        && !event.defaultPrevented && !isComposingKey(event.nativeEvent)
        && (event.target === host.current || (event.target instanceof Element && event.target.closest('.mp-nifty-tools')))) {
        const next = lineTools.find((tool) => lineShortcuts[tool] === event.key.toUpperCase());
        if (next && canUseDrawingTool(next, drawingFlags)) {
          event.preventDefault();
          activateTool(next);
          return;
        }
      }
      if (event.key !== 'Escape' || event.target === host.current || isShortcutTarget(event.target)) return;
      if (plot.current?.drawing.cancel()) { event.preventDefault(); event.stopPropagation(); }
    }}>
      {sharedDrawings ? drawingToolsTarget && createPortal(drawingTools, drawingToolsTarget) : drawingTools}
      <NiftyChartSurface trend={trend} host={host} dot={dot} timeframe={timeframe} label={label} unavailable={unavailable} line={line}
        instances={instances} onChange={onChange} onRemove={onRemove}
        onBlur={clearCrosshair} onKeyDown={onKeyDown} registerLegend={registerLegend} registerOutput={registerOutput}
        pivotMessage={pivot && pivotStatus(pivot, displayed, pivotMessage)} tool={tool} hint={hint} />
      {feed && book && <OrderBookPanel feed={feed} collapsed={book.collapsed} toggle={toggleBook} precision={precision} />}
      {orderPlot && orders && <ChartOrderOverlay {...orders} plot={orderPlot} candles={candles}
        duration={indexIntervals[timeframe] * 60_000} />}
      {textAnchor && <form className="mp-nifty-note-editor" aria-label="Chart note"
        onSubmit={(event) => {
          event.preventDefault();
          const text = noteInput.current?.value.trim();
          if (!text) return;
          plot.current?.drawing.addText(textAnchor, text);
          closeNote();
        }} onKeyDown={(event) => {
          if (event.key !== 'Escape') return;
          event.stopPropagation();
          closeNote();
        }}>
        <label>Chart note<input ref={noteInput} required maxLength={160} /></label>
        <div>
          <button className="mp-nifty-control" type="button" onClick={closeNote}>Cancel</button>
          <button className="mp-nifty-control" type="submit">Add note</button>
        </div>
      </form>}
    </div>
    {retry && <div className="mp-nifty-chart-footer">
      <span className="mp-sr-only" role="status">Candle refresh failed.</span>
      <button type="button" onClick={retry} aria-label="Retry candle refresh">Retry</button>
    </div>}
  </>;
}

function pivotStatus(pivot: PivotPlotData, { start, session }: NiftyCandle, message?: string) {
  const date = pivot.providerSession && session ? session
    : pivot.utc ? new Date(start).toISOString().slice(0, 10) : istDate.format(start);
  const set = pivotSetAt(pivot.sets, date);
  if (set?.values) return;
  if (message) return message;
  if (!set && pivot.sets.length) return;
  return set?.source ? `Completed pivot candle unavailable for ${eventDate.format(pivotDateStart(set.source))}.`
    : 'No completed predecessor for this pivot period.';
}
