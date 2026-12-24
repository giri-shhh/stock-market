import Decimal from 'decimal.js';
import type { CandlestickData, IChartApi, IPrimitivePaneView, ISeriesApi, ISeriesPrimitive, UTCTimestamp,
  WhitespaceData } from 'lightweight-charts';
import { niftyTimeframes, type NiftyTimeframe } from '@/features/market-pulse/indicators/niftyCandles';
import { indexIntervals } from '@/features/market-pulse/indexModel';
import { istDate } from '@/features/market-pulse/marketFormat';
import { createRulerView, rulerMeasurement } from './niftyRuler';
import type { BrushPoint, BrushStroke } from './niftyBrush';
import { axisSegments, clipSegment, drawLineReadout, isSinglePointTool, isTwoPointTool,
  type LineTool, type SinglePointLine, type TwoPointLine, type TwoPointTool } from './niftyLineTools';
import type { FutureSlot } from './niftyChartTimeline';
import { createPositionView, type PositionFrame } from './niftyPositionPlot';
import { hasArea, moveRectangleCorner, rectangleBounds, rectangleCorners, rectangleHandles,
  type Rectangle, type RectangleHandle } from './niftyRectangle';
import { editPosition, isPositionTool, placePositionPoint, positionMetrics, type Position, type PositionDirection, type PositionDraft,
  type PositionHandle, type PositionPoint } from './niftyPositions';

export type DrawingTool = 'cursor' | LineTool | 'fibonacci' | 'text' | 'ruler' | 'rectangle' | 'brush' | 'eraser' | PositionDirection;
export const isPlacementTool = (tool: DrawingTool) => tool !== 'cursor' && tool !== 'eraser';
export interface DrawingFlags { hidden: boolean; locked: boolean }
export const defaultDrawingFlags: DrawingFlags = { hidden: false, locked: false };
export const canUseDrawingTool = (tool: DrawingTool, flags: DrawingFlags) =>
  tool === 'cursor' || tool === 'ruler' || (!flags.hidden && !flags.locked);

export interface DrawingAnchor {
  time: UTCTimestamp;
  price: number;
}

export interface TrendLine {
  id: string;
  instrument: string;
  anchors: [DrawingAnchor, DrawingAnchor];
}

interface Fibonacci extends TrendLine { kind: 'fibonacci' }
interface TextNote { kind: 'text'; id: string; instrument: string; anchor: DrawingAnchor; text: string }
interface Measurement { kind: 'ruler'; id: 'ruler'; anchors: TrendLine['anchors'] }

export type ChartDrawing = TrendLine | TwoPointLine | SinglePointLine | Position | Rectangle | BrushStroke | Fibonacci | TextNote;

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' ? value as Record<string, unknown> : {};
const finite = (value: unknown) => typeof value === 'number' && Number.isFinite(value);
const validAnchor = (value: unknown) => {
  const { time, price } = record(value);
  return finite(time) && finite(price);
};

export function parseChartDrawings(value: unknown): ChartDrawing[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.filter((item): item is ChartDrawing => {
    const drawing = record(item);
    if (typeof drawing.id !== 'string' || !/^\d{1,12}$/.test(drawing.id)
      || typeof drawing.instrument !== 'string' || !drawing.instrument) return false;
    if (drawing.direction === 'long' || drawing.direction === 'short') {
      return [drawing.entry, drawing.stop, drawing.target, drawing.startTime, drawing.endTime].every(finite);
    }
    if (drawing.kind === 'text') return typeof drawing.text === 'string' && validAnchor(drawing.anchor);
    if (isSinglePointTool(drawing.kind)) return validAnchor(drawing.anchor);
    if (drawing.kind === 'brush') {
      return (niftyTimeframes as readonly unknown[]).includes(drawing.timeframe) && Array.isArray(drawing.paths)
        && drawing.paths.every((path: unknown) => Array.isArray(path) && path.length > 0
          && path.every((point: unknown) => validAnchor(point) && finite(record(point).offset)));
    }
    return (drawing.kind === undefined || isTwoPointTool(drawing.kind) || drawing.kind === 'rectangle' || drawing.kind === 'fibonacci')
      && Array.isArray(drawing.anchors) && drawing.anchors.length === 2 && drawing.anchors.every(validAnchor);
  });
}

type EditableDrawing = ChartDrawing | Measurement;
type AreaDrawing = Rectangle | Position | Measurement;
const isPosition = (drawing: EditableDrawing): drawing is Position => 'direction' in drawing;
const isRectangle = (drawing: EditableDrawing): drawing is Rectangle => 'kind' in drawing && drawing.kind === 'rectangle';
const isBrush = (drawing: EditableDrawing): drawing is BrushStroke => 'kind' in drawing && drawing.kind === 'brush';
const isFibonacci = (drawing: EditableDrawing): drawing is Fibonacci => 'kind' in drawing && drawing.kind === 'fibonacci';
const isText = (drawing: EditableDrawing): drawing is TextNote => 'kind' in drawing && drawing.kind === 'text';
const isMeasurement = (drawing: EditableDrawing): drawing is Measurement => 'kind' in drawing && drawing.kind === 'ruler';
const isAreaDrawing = (drawing: EditableDrawing): drawing is AreaDrawing =>
  isRectangle(drawing) || isPosition(drawing) || isMeasurement(drawing);

export interface DrawingStore {
  drawings: readonly ChartDrawing[];
  updateDrawings: (update: (current: ChartDrawing[]) => ChartDrawing[]) => void;
}

export interface DrawingPoint { x: number; y: number }

export function trendBarTime(time: UTCTimestamp, times: readonly UTCTimestamp[], timeframe: NiftyTimeframe) {
  let low = 0, high = times.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (times[mid] <= time) low = mid + 1;
    else high = mid;
  }
  const bar = times[low - 1];
  if (bar === time) return bar;
  if (timeframe === '1D') {
    const date = istDate.format(time * 1000);
    return [bar, times[low]].find((candidate) => candidate !== undefined && istDate.format(candidate * 1000) === date);
  }
  return bar !== undefined && time - bar < indexIntervals[timeframe] * 60 ? bar : undefined;
}

function distanceToSegment(point: DrawingPoint, [first, second]: [DrawingPoint, DrawingPoint]) {
  const dx = second.x - first.x, dy = second.y - first.y;
  const lengthSquared = dx * dx + dy * dy;
  const fraction = lengthSquared ? Math.max(0, Math.min(1, ((point.x - first.x) * dx + (point.y - first.y) * dy) / lengthSquared)) : 0;
  return Math.hypot(point.x - first.x - fraction * dx, point.y - first.y - fraction * dy);
}

function areaDistance({ x, y }: DrawingPoint, { left, right, top, bottom }: ReturnType<typeof rectangleBounds>) {
  return Math.hypot(Math.max(left - x, x - right, 0), Math.max(top - y, y - bottom, 0));
}

const sameAnchor = (a: DrawingAnchor, b: DrawingAnchor) => a.time === b.time && a.price === b.price;
const snapDistance = 8;
const snapPriority = ['high', 'low', 'open', 'close'] as const;
const fibonacciLevels = [0, 23.6, 38.2, 50, 61.8, 78.6, 100];
const positionHandleNames = ['entry', 'stop', 'target', 'end'] as const;
type DrawingHandle = 0 | 1 | PositionHandle | RectangleHandle;
const isRectangleHandle = (handle: DrawingHandle): handle is RectangleHandle => rectangleHandles.some((id) => id === handle);
let nextId = 0;

export function createNiftyDrawings(chart: IChartApi, series: ISeriesApi<'Candlestick'> | ISeriesApi<'Line'>, host: HTMLDivElement,
  timeframe: NiftyTimeframe, instrument: string, updateDrawings: DrawingStore['updateDrawings'],
  onTool: (tool: DrawingTool, hint?: string) => void, onSelectionChange?: (selected: boolean) => void,
  onTextAnchor?: (anchor: DrawingAnchor) => void, isActive = () => true) {
  const scale = chart.timeScale();
  const leftScale = chart.priceScale('left');
  let drawings: readonly ChartDrawing[] = [];
  let times: readonly UTCTimestamp[] = [];
  let anchorTimes: readonly UTCTimestamp[] = [];
  let anchorIndices = new Map<UTCTimestamp, number>();
  let candles = new Map<UTCTimestamp, CandlestickData<UTCTimestamp>>();
  let tool: DrawingTool = 'cursor';
  let first: DrawingAnchor | undefined;
  let hover: DrawingPoint | undefined;
  let measurement: Measurement | undefined;
  let positionDraft: PositionDraft | undefined;
  let selected: EditableDrawing | undefined;
  let magnet = false;
  let flags = defaultDrawingFlags;
  const editableDrawings = () => !flags.hidden && !flags.locked;
  const visibleDrawings = () => flags.hidden ? [] : drawings;
  const selectDrawing = (next?: EditableDrawing) => {
    const changed = Boolean(selected) !== Boolean(next);
    selected = next;
    if (changed) onSelectionChange?.(Boolean(next));
  };
  let colors = { trend: '', up: '', down: '', neutral: '', surface: '' };
  let repaint: (() => void) | undefined;
  let attached = false;
  let tap: { id: number; x: number; y: number } | undefined;
  let brush: { pointerId: number; paths: BrushPoint[][]; start: DrawingPoint; last?: DrawingPoint; moved: boolean } | undefined;
  let brushFrame: number | undefined;
  let drag: { id: number; original: EditableDrawing; current: EditableDrawing; handle: DrawingHandle | 'move';
    start: DrawingPoint; center: DrawingPoint; moved: boolean; snapPoint?: DrawingPoint; preview?: Rectangle } | undefined;
  const textBounds = new Map<string, { left: number; top: number; width: number; height: number }>();
  const handleLayer = document.createElement('div');
  handleLayer.className = 'mp-trend-handles';
  handleLayer.setAttribute('aria-hidden', 'true');
  handleLayer.hidden = true;
  const brushSurface = document.createElement('div');
  brushSurface.className = 'mp-brush-surface';
  brushSurface.hidden = true;
  handleLayer.append(brushSurface);
  const handles = ([0, 1, ...positionHandleNames, ...rectangleHandles] as const).map((id) => {
    const element = document.createElement('span');
    element.className = typeof id === 'number' ? 'mp-trend-handle' : isRectangleHandle(id) ? 'mp-rectangle-handle' : 'mp-position-handle';
    element.dataset.handle = String(id);
    element.hidden = true;
    handleLayer.append(element);
    return { id, element };
  });
  host.append(handleLayer);

  const finite = (value: number | null) => value !== null && Number.isFinite(value) ? value : undefined;
  const xForTime = (time: UTCTimestamp, available: readonly UTCTimestamp[]) => {
    const bar = trendBarTime(time, available, timeframe);
    return bar === undefined ? undefined : finite(scale.timeToCoordinate(bar));
  };
  const project = ({ time, price }: DrawingAnchor, available = times): DrawingPoint | undefined => {
    const x = xForTime(time, available), y = finite(series.priceToCoordinate(price));
    if (x !== undefined && y !== undefined) return { x, y };
  };
  const segment = (anchors: TrendLine['anchors'], available = times): [DrawingPoint, DrawingPoint] | undefined => {
    const first = project(anchors[0], available), second = project(anchors[1], available);
    if (first && second) return [first, second];
  };
  const axisPoint = ({ kind, anchor }: Pick<SinglePointLine, 'kind' | 'anchor'>, pane: { width: number; height: number }) => {
    let x = xForTime(anchor.time, times), y = finite(series.priceToCoordinate(anchor.price));
    // Keep the handle reachable when the irrelevant coordinate scrolls out of view.
    if (kind === 'horizontalLine' && (x === undefined || x < 0 || x >= pane.width)) x = pane.width / 2;
    if (kind === 'verticalLine' && (y === undefined || y < 0 || y >= pane.height)) y = pane.height / 2;
    if (x !== undefined && y !== undefined) return { x, y };
  };
  const lineSegment = (kind: TwoPointTool, points: [DrawingPoint, DrawingPoint],
    pane: { width: number; height: number }) =>
    kind === 'ray' || kind === 'extendedLine' ? clipSegment(...points, pane, kind) : points;
  const retracements = function* ([a, b]: TrendLine['anchors']) {
    const left = xForTime(a.time, times), right = xForTime(b.time, times);
    if (left === undefined || right === undefined) return;
    for (const percent of fibonacciLevels) {
      const price = percent === 100 ? a.price : b.price + (percent / 100) * (a.price - b.price);
      const y = finite(series.priceToCoordinate(price));
      if (y !== undefined) yield { points: [{ x: left, y }, { x: right, y }] as [DrawingPoint, DrawingPoint], percent };
    }
  };
  const rectanglePoints = (anchors: Rectangle['anchors']) => {
    const points = segment(anchors, anchorTimes);
    if (points && points[0].x === points[1].x && anchors[0].time !== anchors[1].time) {
      // Both times can fall inside one candle on a coarser timeframe.
      const half = Math.max(3, scale.options().barSpacing / 2) * Math.sign(anchors[1].time - anchors[0].time);
      points[0].x -= half;
      points[1].x += half;
    }
    return points;
  };
  const frameFor = ({ direction, startTime, endTime, entry, stop, target }: {
    direction: PositionDirection; startTime: UTCTimestamp; endTime?: UTCTimestamp; entry: number; stop?: number; target?: number;
  }): PositionFrame | undefined => {
    const x = xForTime(startTime, anchorTimes);
    const end = endTime === undefined ? undefined : xForTime(endTime, anchorTimes);
    const level = (price?: number) => {
      const y = price === undefined ? undefined : finite(series.priceToCoordinate(price));
      return price === undefined || y === undefined ? undefined : { price, y };
    };
    const entryLevel = level(entry);
    if (x === undefined || !entryLevel || (endTime !== undefined && end === undefined)) return;
    // A position may start and end within the same candle after changing timeframes.
    const halfWidth = end === x ? Math.max(3, scale.options().barSpacing / 2) : 0;
    return { direction, left: x - halfWidth, right: end === undefined ? x + 40 : end + halfWidth,
      entry: entryLevel, stop: level(stop), target: level(target) };
  };
  const currentDrawing = (drawing: EditableDrawing) => drag?.original.id === drawing.id ? drag.preview ?? drag.current : drawing;
  const activeDrawing = () => tool === 'cursor' && selected && (editableDrawings() || isMeasurement(selected)) ? selected : undefined;
  const handlePoint = (drawing: EditableDrawing, id: DrawingHandle): DrawingPoint | undefined => {
    if (isBrush(drawing)) return;
    if (isText(drawing)) return id === 0 ? project(drawing.anchor) : undefined;
    if ('anchor' in drawing) return id === 0 ? axisPoint(drawing, chart.paneSize(0)) : undefined;
    if (isRectangle(drawing)) {
      if (!isRectangleHandle(id)) return;
      const points = rectanglePoints(drawing.anchors);
      const [time, price] = rectangleCorners[id];
      return points && { x: points[time].x, y: points[price].y };
    }
    if (!isPosition(drawing)) return typeof id === 'number'
      ? project(drawing.anchors[id], isMeasurement(drawing) ? anchorTimes : times) : undefined;
    if (typeof id === 'number' || isRectangleHandle(id)) return;
    const frame = frameFor(drawing);
    if (!frame) return;
    const level = id === 'end' ? frame.entry : frame[id];
    const x = id === 'end' ? frame.right : id === 'entry' ? frame.left : (frame.left + frame.right) / 2;
    if (level) return { x, y: level.y };
  };
  const inside = ({ x, y }: DrawingPoint, { width, height }: { width: number; height: number }) =>
    x >= 0 && x < width && y >= 0 && y < height;
  const brushSegments = function* (paths: BrushPoint[][], source: NiftyTimeframe, pane: { width: number; height: number }) {
    const spacing = scale.options().barSpacing;
    const interval = indexIntervals[timeframe] * 60;
    for (const path of paths) {
      let previous: DrawingPoint | undefined;
      for (const { time, price, offset } of path) {
        const bar = trendBarTime(time, times, timeframe);
        const x = bar === undefined ? null : scale.timeToCoordinate(bar);
        const y = series.priceToCoordinate(price);
        const point = bar !== undefined && x !== null && y !== null
          ? { x: x + spacing * ((time - bar + offset * indexIntervals[source] * 60) / interval), y } : undefined;
        if (previous && point) {
          const segment = clipSegment(previous, point, pane);
          if (segment) yield segment;
        }
        previous = point;
      }
    }
  };
  const view: IPrimitivePaneView = {
    renderer: () => ({
      draw(target) {
        target.useMediaCoordinateSpace(({ context, mediaSize }) => {
          const stroke = ([start, end]: [DrawingPoint, DrawingPoint]) => {
            context.beginPath();
            context.moveTo(start.x, start.y);
            context.lineTo(end.x, end.y);
            context.stroke();
          };
          const marker = (point: DrawingPoint) => {
            if (!inside(point, mediaSize)) return;
            context.beginPath();
            context.arc(point.x, point.y, 3, 0, Math.PI * 2);
            context.fill();
          };
          context.strokeStyle = colors.trend;
          context.fillStyle = colors.trend;
          context.lineWidth = 1.5;
          const drawBrush = (paths: BrushPoint[][], source: NiftyTimeframe, active = false) => {
            context.save();
            context.lineCap = context.lineJoin = 'round';
            context.lineWidth = active ? 2.5 : 1.5;
            context.beginPath();
            let previous: DrawingPoint | undefined;
            for (const [a, b] of brushSegments(paths, source, mediaSize)) {
              if (previous?.x !== a.x || previous.y !== a.y) context.moveTo(a.x, a.y);
              context.lineTo(b.x, b.y);
              previous = b;
            }
            context.stroke();
            context.restore();
          };
          const rectangle = (anchors: Rectangle['anchors']) => {
            const points = rectanglePoints(anchors);
            if (!points) return;
            const { left, right, top, bottom } = rectangleBounds(points);
            context.save();
            context.globalAlpha = 0.09;
            context.fillRect(left, top, right - left, bottom - top);
            context.restore();
          };
          const fibonacci = (anchors: TrendLine['anchors']) => {
            context.save();
            context.font = '11px sans-serif';
            for (const { points, percent } of retracements(anchors)) {
              stroke(points);
              context.fillText(`${percent}%`, Math.min(points[0].x, points[1].x) + 3, points[0].y - 3);
            }
            context.restore();
          };
          const axis = (line: Pick<SinglePointLine, 'kind' | 'anchor'>) => {
            const point = axisPoint(line, mediaSize);
            if (point) axisSegments(line.kind, point, mediaSize).forEach(stroke);
          };
          const drawLine = (kind: TwoPointTool, anchors: TrendLine['anchors']) => {
            const points = segment(anchors);
            if (!points) return;
            const edge = lineSegment(kind, points, mediaSize);
            if (edge) stroke(edge);
            if (kind === 'trendAngle') drawLineReadout(context, mediaSize, points, colors);
            if (kind === 'infoLine') {
              const format = series.options().priceFormat;
              const tick = format.minMove || 0.01;
              const precision = 'precision' in format ? format.precision : new Decimal(tick).decimalPlaces();
              const bars = Math.round(Math.abs(points[1].x - points[0].x) / scale.options().barSpacing);
              drawLineReadout(context, mediaSize, points, colors, { anchors, bars, tick, precision });
            }
          };
          textBounds.clear();
          for (const drawing of visibleDrawings()) {
            const line = currentDrawing(drawing);
            if (isPosition(line) || isMeasurement(line)) continue;
            if (isBrush(line)) { drawBrush(line.paths, line.timeframe, selected?.id === line.id); continue; }
            if (isRectangle(line)) { rectangle(line.anchors); continue; }
            if (isFibonacci(line)) { fibonacci(line.anchors); continue; }
            if (isText(line)) {
              const point = project(line.anchor);
              if (!point || !inside(point, mediaSize)) continue;
              context.save();
              context.font = '12px sans-serif';
              const width = Math.min(context.measureText(line.text).width + 12, mediaSize.width);
              const height = 22;
              const left = Math.max(0, Math.min(point.x + 5, mediaSize.width - width));
              const top = Math.max(0, Math.min(point.y - height, mediaSize.height - height));
              textBounds.set(line.id, { left, top, width, height });
              context.fillStyle = colors.surface;
              context.fillRect(left, top, width, height);
              context.strokeRect(left, top, width, height);
              context.fillStyle = colors.trend;
              if (width > 12) context.fillText(line.text, left + 6, top + 15, width - 12);
              marker(point);
              context.restore();
              continue;
            }
            if ('anchor' in line) axis(line);
            else drawLine('kind' in line ? line.kind : 'trend', line.anchors);
          }
          const preview = (first || isSinglePointTool(tool)) && hover && anchorAt(hover, resolveSnap(hover));
          const start = first && project(first);
          const end = preview && project(preview);
          if (isTwoPointTool(tool) && first && preview) drawLine(tool, [first, preview]);
          if (isSinglePointTool(tool) && preview) axis({ kind: tool, anchor: preview });
          if (tool === 'fibonacci' && first && preview) fibonacci([first, preview]);
          if (tool === 'rectangle' && first && preview) rectangle([first, preview]);
          if (start) marker(start);
          if (end) marker(end);
          if (brush) drawBrush(brush.paths, timeframe);

          const active = activeDrawing();
          const editable = active && currentDrawing(active);
          handleLayer.hidden = !editable && tool !== 'brush';
          brushSurface.hidden = tool !== 'brush';
          if (handleLayer.hidden) return;
          handleLayer.style.left = `${leftScale.width()}px`;
          handleLayer.style.width = `${mediaSize.width}px`;
          handleLayer.style.height = `${mediaSize.height}px`;
          handles.forEach(({ id, element }) => {
            const point = editable && handlePoint(editable, id);
            element.hidden = !point || !inside(point, mediaSize);
            if (point && !element.hidden) {
              element.style.transform = `translate(${point.x}px, ${point.y}px) translate(-50%, -50%)`;
            }
          });
        });
      },
    }),
  };
  const ruler = createRulerView(host, () => leftScale.width(), () => {
    const preview = tool === 'ruler' && first && hover && anchorAt(hover, resolveSnap(hover));
    const saved = measurement && currentDrawing(measurement);
    const anchors = preview && first ? [first, preview] as TrendLine['anchors'] : saved && isMeasurement(saved) ? saved.anchors : undefined;
    if (!anchors) return;
    const format = series.options().priceFormat;
    const readout = rulerMeasurement(anchors, anchorIndices, 'precision' in format ? format.precision : 2);
    const points = readout && segment(anchors, anchorTimes);
    if (readout && points) return { ...readout, points, complete: !preview && !drag };
  }, (direction) => colors[direction]);
  const positionView = createPositionView(host, () => leftScale.width(), () => {
    const positions = visibleDrawings().flatMap((drawing) => {
      if (!isPosition(drawing) || drawing.id === selected?.id) return [];
      const frame = frameFor(drawing);
      return frame ? [frame] : [];
    });
    const editable = selected && currentDrawing(selected);
    if (editable && isPosition(editable)) return { positions, active: frameFor(editable) };
    if (!isPositionTool(tool)) return { positions };
    const step = hover && placePositionPoint(tool, positionDraft, positionPoint(hover));
    if (step && 'position' in step) return { positions, active: frameFor(step.position) };
    const draft = step && 'draft' in step ? step.draft : positionDraft;
    return { positions, active: draft && frameFor({ direction: tool, startTime: draft.start.time, entry: draft.start.price, stop: draft.stop }) };
  }, () => colors, (price) => series.priceFormatter().format(price));
  const snapView: IPrimitivePaneView = {
    zOrder: () => 'top',
    renderer: () => ({
      draw(target) {
        const pointer = drag ? drag.snapPoint : hover;
        const anchor = pointer && resolveSnap(pointer);
        const point = anchor && project(anchor);
        if (!point) return;
        target.useMediaCoordinateSpace(({ context, mediaSize }) => {
          if (!inside(point, mediaSize)) return;
          context.beginPath();
          context.arc(point.x, point.y, 5, 0, Math.PI * 2);
          context.fillStyle = colors.surface;
          context.fill();
          context.lineWidth = 2;
          context.strokeStyle = colors.trend;
          context.stroke();
        });
      },
    }),
  };
  const views = [view, positionView.view, ruler.view, snapView];
  const primitive: ISeriesPrimitive = {
    attached: ({ requestUpdate }) => { repaint = requestUpdate; },
    detached: () => { repaint = undefined; },
    paneViews: () => views,
  };
  const refresh = () => {
    if (!attached) {
      if (!drawings.length && !isPlacementTool(tool)) return;
      series.attachPrimitive(primitive);
      attached = true;
    }
    repaint?.();
  };

  const pointerPoint = (event: PointerEvent): DrawingPoint => {
    const { left, top } = chart.chartElement().getBoundingClientRect();
    return { x: event.clientX - left - leftScale.width(), y: event.clientY - top };
  };
  const panePoint = (event: PointerEvent) => {
    const point = pointerPoint(event);
    if (inside(point, chart.paneSize(0))) return point;
  };
  const anchorTimeAt = (x: number) => {
    if (x < 0 || x >= chart.paneSize(0).width) return;
    const time = scale.coordinateToTime(x);
    if (typeof time === 'number' && anchorIndices.has(time)) return time;
  };
  const resolveSnap = (point: DrawingPoint): DrawingAnchor | undefined => {
    if (!magnet || !inside(point, chart.paneSize(0))) return;
    const time = anchorTimeAt(point.x);
    const candle = time === undefined ? undefined : candles.get(time);
    if (!candle) return;
    let nearest: DrawingAnchor | undefined;
    let best = Infinity;
    for (const field of snapPriority) {
      const price = candle[field];
      const y = finite(series.priceToCoordinate(price));
      if (y === undefined) continue;
      const distance = Math.abs(point.y - y);
      if (distance <= snapDistance && distance < best) {
        nearest = { time: candle.time, price };
        best = distance;
      }
    }
    return nearest;
  };
  const priceAt = (y: number) => y >= 0 && y < chart.paneSize(0).height ? finite(series.coordinateToPrice(y)) : undefined;
  const sampleBrush = (event: PointerEvent, final = false) => {
    if (!brush) return;
    const point = panePoint(event);
    if (!point || !times.length) { brush.last = undefined; return; }
    const price = priceAt(point.y);
    const nearest = scale.coordinateToTime(point.x);
    const time = typeof nearest === 'number' ? nearest :
      (point.x < (scale.timeToCoordinate(times[0]) ?? 0) ? times[0] : times.at(-1));
    const center = time === undefined ? null : scale.timeToCoordinate(time);
    if (price === undefined || time === undefined || center === null) { brush.last = undefined; return; }
    const last = brush.last;
    const distance = last ? Math.hypot(last.x - point.x, last.y - point.y) : Infinity;
    if (distance < (final ? Number.EPSILON : 0.35)) return;
    if (!last) brush.paths.push([]);
    brush.paths.at(-1)?.push({ time, price, offset: (point.x - center) / scale.options().barSpacing });
    brush.last = point;
    brush.moved ||= Math.hypot(brush.start.x - point.x, brush.start.y - point.y) >= 4;
    brushFrame ??= requestAnimationFrame(() => { brushFrame = undefined; refresh(); });
  };
  const clearBrush = () => {
    const pointerId = brush?.pointerId;
    brush = undefined;
    if (brushFrame !== undefined) cancelAnimationFrame(brushFrame);
    brushFrame = undefined;
    if (pointerId !== undefined && host.hasPointerCapture(pointerId)) host.releasePointerCapture(pointerId);
  };
  const positionPoint = (point: DrawingPoint): PositionPoint => {
    const snap = resolveSnap(point);
    const price = snap?.price ?? priceAt(point.y);
    if (positionDraft && positionDraft.stop === undefined) return { price };
    return { time: snap?.time ?? anchorTimeAt(point.x), price };
  };
  const anchorAt = (point: DrawingPoint, snap?: DrawingAnchor, original?: DrawingAnchor): DrawingAnchor | undefined => {
    if (snap) return snap;
    if (!inside(point, chart.paneSize(0))) return;
    const time = scale.coordinateToTime(point.x);
    const price = series.coordinateToPrice(point.y);
    if (typeof time !== 'number' || !Number.isFinite(time) || price === null || !Number.isFinite(price)) return;
    if ((tool === 'ruler' || tool === 'rectangle') && !anchorIndices.has(time)) return;
    return { time: original && trendBarTime(original.time, times, timeframe) === time ? original.time : time, price };
  };
  const finishDrag = (commit: boolean) => {
    const current = drag;
    if (!current) return;
    drag = undefined;
    delete handleLayer.dataset.dragging;
    if (host.hasPointerCapture?.(current.id)) host.releasePointerCapture(current.id);
    if (commit && current.current !== current.original) {
      const updated = current.current;
      if (isMeasurement(updated)) {
        measurement = updated;
        selectDrawing(updated);
      } else if (editableDrawings()) {
        selectDrawing(updated);
        updateDrawings((drawings) => drawings.map((drawing) => drawing.id === updated.id ? updated : drawing));
      }
    }
    refresh();
  };
  const activate = (next: DrawingTool) => {
    if (!canUseDrawingTool(next, flags)) return;
    clearBrush();
    finishDrag(false);
    tool = next;
    tap = first = hover = undefined;
    selectDrawing();
    positionDraft = undefined;
    handleLayer.hidden = true;
    onTool(next, isPositionTool(next) ? 'Choose entry and start candle.' : next === 'rectangle' ? 'Choose the first corner.'
      : next === 'brush' ? 'Drag to draw.' : next === 'text' ? 'Choose a note anchor.'
      : next === 'verticalLine' ? 'Choose a time.' : next === 'horizontalLine' ? 'Choose a price.'
      : isSinglePointTool(next) ? 'Choose a point.'
      : isPlacementTool(next) ? 'Choose the first point.' : undefined);
    refresh();
  };
  const erase = (drawing: ChartDrawing) => {
    if (!editableDrawings()) return;
    finishDrag(false);
    selectDrawing();
    handleLayer.hidden = true;
    updateDrawings((drawings) => drawings.filter(({ id }) => id !== drawing.id));
    refresh();
  };
  const positionDistance = (point: DrawingPoint, drawing: Position) => {
    const frame = frameFor(drawing);
    if (!frame) return Infinity;
    const { left, right, entry, stop, target } = frame;
    const levels = [entry.y, stop?.y ?? entry.y, target?.y ?? entry.y];
    const min = Math.min(...levels), max = Math.max(...levels);
    return areaDistance(point, { left, right, top: min, bottom: max });
  };
  const click = (point: DrawingPoint, touch: boolean) => {
    if (!canUseDrawingTool(tool, flags)) return;
    if (isPositionTool(tool)) {
      const step = placePositionPoint(tool, positionDraft, positionPoint(point));
      if ('position' in step) {
        const position: Position = { id: String(++nextId), instrument, ...step.position };
        updateDrawings((drawings) => [...drawings, position]);
        activate('cursor');
        selectDrawing(position);
      } else if ('draft' in step) {
        positionDraft = step.draft;
        onTool(tool, step.hint);
      } else {
        onTool(tool, step.error);
      }
      refresh();
      return;
    }
    if (isSinglePointTool(tool)) {
      const anchor = anchorAt(point, resolveSnap(point));
      if (!anchor) return;
      const line: SinglePointLine = { id: String(++nextId), instrument, kind: tool, anchor };
      updateDrawings((drawings) => [...drawings, line]);
      activate('cursor');
      return;
    }
    if (isTwoPointTool(tool) || tool === 'fibonacci' || tool === 'text' || tool === 'ruler' || tool === 'rectangle') {
      const anchor = anchorAt(point, resolveSnap(point));
      if (!anchor) return;
      if (tool === 'text') {
        activate('cursor');
        onTextAnchor?.(anchor);
        return;
      }
      if (!first) {
        if (tool === 'ruler') measurement = undefined;
        first = anchor;
        onTool(tool, tool === 'rectangle' ? 'Choose the opposite corner' : 'Choose the second point.');
        refresh();
        return;
      }
      if (tool === 'ruler') {
        measurement = { kind: 'ruler', id: 'ruler', anchors: [first, anchor] };
        activate('cursor');
        selectDrawing(measurement);
        refresh();
        return;
      }
      if (tool === 'rectangle') {
        const anchors: Rectangle['anchors'] = [first, anchor];
        if (!hasArea(anchors)) return;
        const drawing: Rectangle = { kind: 'rectangle', id: String(++nextId), instrument, anchors };
        updateDrawings((drawings) => [...drawings, drawing]);
        activate('cursor');
        return;
      }
      const a = project(first), b = project(anchor);
      if (sameAnchor(first, anchor) || (a && b && Math.hypot(a.x - b.x, a.y - b.y) < 4)) return;
      const line: TrendLine = { id: String(++nextId), instrument, anchors: [first, anchor] };
      const drawing: ChartDrawing = tool === 'trend' ? line : { ...line, kind: tool };
      updateDrawings((drawings) => [...drawings, drawing]);
      activate('cursor');
      return;
    }

    const nearest = hitDrawing(point, touch);
    if (tool === 'eraser') {
      if (nearest && !isMeasurement(nearest)) erase(nearest);
    } else {
      selectDrawing(nearest);
      if (!nearest) handleLayer.hidden = true;
      refresh();
    }
  };
  const hitDrawing = (point: DrawingPoint, touch: boolean) => {
    let nearest: EditableDrawing | undefined;
    let best = touch ? 13 : 7;
    let nearestArea: AreaDrawing | undefined;
    let bestArea = best;
    const visible = visibleDrawings();
    const candidates = measurement && tool === 'cursor' ? [...visible, measurement] : visible;
    for (const drawing of candidates) {
      let distance: number;
      if (isAreaDrawing(drawing)) {
        if (isPosition(drawing)) distance = positionDistance(point, drawing);
        else {
          const points = isRectangle(drawing) ? rectanglePoints(drawing.anchors) : segment(drawing.anchors, anchorTimes);
          distance = points ? areaDistance(point, rectangleBounds(points)) : Infinity;
        }
        if (distance <= bestArea) { nearestArea = drawing; bestArea = distance; }
        continue;
      }
      if (isBrush(drawing)) {
        distance = Infinity;
        for (const edge of brushSegments(drawing.paths, drawing.timeframe, chart.paneSize(0))) {
          distance = Math.min(distance, distanceToSegment(point, edge));
        }
      }
      else if (isFibonacci(drawing)) {
        distance = Math.min(...Array.from(retracements(drawing.anchors), ({ points }) => distanceToSegment(point, points)));
      } else if (isText(drawing)) {
        const anchor = project(drawing.anchor);
        const bounds = textBounds.get(drawing.id);
        distance = bounds && inside({ x: point.x - bounds.left, y: point.y - bounds.top }, bounds) ? 0
          : anchor ? Math.hypot(point.x - anchor.x, point.y - anchor.y) : Infinity;
      } else if ('anchor' in drawing) {
        const pane = chart.paneSize(0);
        const center = axisPoint(drawing, pane);
        distance = center ? Math.min(...axisSegments(drawing.kind, center, pane).map((edge) => distanceToSegment(point, edge))) : Infinity;
      } else {
        const points = segment(drawing.anchors);
        const edge = points && lineSegment('kind' in drawing ? drawing.kind : 'trend', points, chart.paneSize(0));
        distance = edge ? distanceToSegment(point, edge) : Infinity;
      }
      if (distance <= best) { nearest = drawing; best = distance; }
    }
    return nearest && best <= bestArea ? nearest : nearestArea;
  };
  const startDrag = (event: PointerEvent, drawing: EditableDrawing, handle: DrawingHandle | 'move',
    start: DrawingPoint, center = start) => {
    event.preventDefault();
    host.focus({ preventScroll: true });
    host.setPointerCapture(event.pointerId);
    drag = { id: event.pointerId, original: drawing, current: drawing, handle, start, center, moved: false };
    handleLayer.dataset.dragging = 'true';
  };
  const onDown = (event: PointerEvent) => {
    tap = undefined;
    if (!isActive() || drag || brush || !canUseDrawingTool(tool, flags) || !event.isPrimary || event.button !== 0) return;
    const point = panePoint(event);
    if (!point) return;
    if (tool === 'brush') {
      event.preventDefault();
      host.focus({ preventScroll: true });
      host.setPointerCapture(event.pointerId);
      brush = { pointerId: event.pointerId, paths: [], start: point, moved: false };
      sampleBrush(event);
      return;
    }
    const active = activeDrawing();
    if (active && handles.some(({ element }) => element === event.target)) {
      let closest: { id: DrawingHandle; center: DrawingPoint } | undefined;
      let best = Infinity;
      for (const { id } of handles) {
        const center = handlePoint(active, id);
        if (!center || !inside(center, chart.paneSize(0))) continue;
        const distance = Math.hypot(center.x - point.x, center.y - point.y);
        if (distance < best) { best = distance; closest = { id, center }; }
      }
      if (closest) startDrag(event, active, closest.id, point, closest.center);
      return;
    }
    const hit = tool === 'cursor' ? hitDrawing(point, event.pointerType === 'touch') : undefined;
    if (hit && isAreaDrawing(hit) && (editableDrawings() || isMeasurement(hit))) {
      selectDrawing(hit);
      startDrag(event, hit, 'move', point);
      refresh();
      return;
    }
    tap = { id: event.pointerId, x: event.clientX, y: event.clientY };
    if (event.pointerType === 'touch' && isPlacementTool(tool) && magnet) {
      hover = point;
      refresh();
    }
  };
  const editDrawing = (drawing: EditableDrawing, handle: DrawingHandle, point: DrawingPoint, snap?: DrawingAnchor) => {
    if (isBrush(drawing)) return;
    if (isRectangle(drawing)) {
      if (!isRectangleHandle(handle)) return;
      if (snap) return moveRectangleCorner(drawing, handle, snap);
      const [timeIndex, priceIndex] = rectangleCorners[handle];
      const original = drawing.anchors[timeIndex].time;
      const center = handlePoint(drawing, handle);
      const time = center && Math.abs(point.x - center.x) < 1e-7 ? original : anchorTimeAt(point.x);
      const price = priceAt(point.y);
      if (time === undefined || price === undefined) return;
      const oppositePrice = drawing.anchors[1 - priceIndex].price;
      const oppositeY = series.priceToCoordinate(oppositePrice);
      const next = { time: trendBarTime(original, anchorTimes, timeframe) === time ? original : time,
        price: oppositeY !== null && Math.abs(point.y - oppositeY) < 1e-7 ? oppositePrice : price };
      if (next.time === original && next.price === drawing.anchors[priceIndex].price) return drawing;
      return moveRectangleCorner(drawing, handle, next);
    }
    if (isPosition(drawing)) {
      if (typeof handle === 'number' || isRectangleHandle(handle)) return;
      if (handle !== 'end') return editPosition(drawing, handle, { price: snap?.price ?? priceAt(point.y) });
      const original = trendBarTime(drawing.endTime, anchorTimes, timeframe);
      const time = anchorTimeAt(point.x);
      return editPosition(drawing, handle, { time: time === original ? drawing.endTime : time });
    }
    if (typeof handle !== 'number') return;
    if ('anchor' in drawing) {
      const anchor = anchorAt(point, snap, drawing.anchor);
      return anchor && (sameAnchor(anchor, drawing.anchor) ? drawing : { ...drawing, anchor });
    }
    const anchor = anchorAt(point, snap, drawing.anchors[handle]);
    if (!anchor || (isMeasurement(drawing) ? !anchorIndices.has(anchor.time) : sameAnchor(anchor, drawing.anchors[1 - handle]))) return;
    if (sameAnchor(anchor, drawing.anchors[handle])) return drawing;
    const anchors = [...drawing.anchors] as TrendLine['anchors'];
    anchors[handle] = anchor;
    return { ...drawing, anchors };
  };
  const moveArea = (drawing: AreaDrawing, dx: number, startY: number, y: number): AreaDrawing | undefined => {
    const position = isPosition(drawing);
    const first = position ? drawing.startTime : drawing.anchors[0].time;
    const second = position ? drawing.endTime : drawing.anchors[1].time;
    const firstBar = trendBarTime(first, anchorTimes, timeframe);
    const secondBar = trendBarTime(second, anchorTimes, timeframe);
    const a = firstBar === undefined ? undefined : anchorIndices.get(firstBar);
    const b = secondBar === undefined ? undefined : anchorIndices.get(secondBar);
    const startPrice = finite(series.coordinateToPrice(startY));
    const price = finite(series.coordinateToPrice(y));
    if (a === undefined || b === undefined || startPrice === undefined || price === undefined) return;
    const bars = Math.sign(dx) * Math.round(Math.abs(dx) / scale.options().barSpacing);
    const shift = Math.max(-Math.min(a, b), Math.min(bars, anchorTimes.length - 1 - Math.max(a, b)));
    const delta = price - startPrice;
    if (!shift && !delta) return drawing;
    let firstTime = shift ? anchorTimes[a + shift] : first;
    let secondTime = shift ? anchorTimes[b + shift] : second;
    if (shift && a === b) {
      const timeDelta = firstTime - anchorTimes[a];
      firstTime = (first + timeDelta) as UTCTimestamp;
      secondTime = (second + timeDelta) as UTCTimestamp;
    }
    if (position) {
      const moved = { ...drawing, startTime: firstTime, endTime: secondTime,
        entry: drawing.entry + delta, stop: drawing.stop + delta, target: drawing.target + delta };
      if (moved.startTime < moved.endTime && positionMetrics(moved)) return moved;
      return;
    }
    const anchors: TrendLine['anchors'] = [
      { time: firstTime, price: drawing.anchors[0].price + delta },
      { time: secondTime, price: drawing.anchors[1].price + delta },
    ];
    return { ...drawing, anchors };
  };
  const updateDrag = (point: DrawingPoint) => {
    if (!drag) return;
    const { original, handle, start, center } = drag;
    const dx = point.x - start.x, dy = point.y - start.y;
    if (!drag.moved && Math.hypot(dx, dy) < 2) return;
    drag.moved = true;
    if (handle === 'move') {
      if (isAreaDrawing(original)) {
        const updated = moveArea(original, dx, start.y, point.y);
        if (updated && (!isRectangle(updated) || hasArea(updated.anchors))) drag.current = updated;
      }
      return;
    }
    drag.snapPoint = handle === 'end' ? undefined : point;
    const snap = drag.snapPoint && resolveSnap(drag.snapPoint);
    const updated = editDrawing(original, handle, { x: center.x + dx, y: center.y + dy }, snap);
    if (updated) {
      drag.preview = undefined;
      if (isRectangle(updated) && !hasArea(updated.anchors)) drag.preview = updated;
      else drag.current = updated;
    }
  };
  const moveDrag = (event: PointerEvent) => {
    if (!drag || drag.id !== event.pointerId || (!isMeasurement(drag.original) && !editableDrawings())) return;
    updateDrag(pointerPoint(event));
    refresh();
  };
  const onMove = (event: PointerEvent) => {
    if (brush) {
      if (brush.pointerId === event.pointerId) {
        for (const sample of event.getCoalescedEvents?.() ?? []) sampleBrush(sample);
        sampleBrush(event);
      }
      return;
    }
    if (drag) { moveDrag(event); return; }
    if (tap?.id === event.pointerId && Math.hypot(event.clientX - tap.x, event.clientY - tap.y) >= 5) tap = undefined;
    if (!isPlacementTool(tool) || tool === 'brush') return;
    const tracking = event.pointerType === 'touch' ? magnet && tap?.id === event.pointerId : event.buttons === 0;
    hover = tracking ? panePoint(event) : undefined;
    if (magnet || first || isPositionTool(tool) || isSinglePointTool(tool)) refresh();
  };
  const onUp = (event: PointerEvent) => {
    if (brush?.pointerId === event.pointerId) {
      sampleBrush(event, true);
      const { paths, moved } = brush;
      const endedInside = Boolean(panePoint(event));
      if (endedInside && editableDrawings() && moved && paths.some((path) => path.length > 1)) {
        const drawing: BrushStroke = { id: String(++nextId), instrument, kind: 'brush', timeframe, paths };
        updateDrawings((drawings) => [...drawings, drawing]);
        activate('cursor');
      } else if (!endedInside) activate('cursor');
      else { clearBrush(); refresh(); }
      return;
    }
    if (drag?.id === event.pointerId) { moveDrag(event); finishDrag(true); return; }
    if (tap?.id !== event.pointerId) return;
    const moved = Math.hypot(event.clientX - tap.x, event.clientY - tap.y) >= 5;
    tap = undefined;
    const point = panePoint(event);
    clearHover();
    if (!point || moved) return;
    host.focus({ preventScroll: true });
    click(point, event.pointerType === 'touch');
  };
  const onCancel = (event: PointerEvent) => {
    if (brush?.pointerId === event.pointerId) activate('cursor');
    if (tap?.id === event.pointerId) tap = undefined;
    if (drag?.id === event.pointerId) finishDrag(false);
    clearHover();
  };
  const clearHover = () => {
    if (!hover && !drag?.snapPoint) return;
    hover = undefined;
    if (drag) drag.snapPoint = undefined;
    refresh();
  };
  const onLeave = () => {
    if (brush) brush.last = undefined;
    tap = undefined;
    clearHover();
  };
  const listeners = [
    ['pointerdown', onDown], ['pointermove', onMove], ['pointerup', onUp], ['pointercancel', onCancel],
    ['lostpointercapture', onCancel], ['pointerleave', onLeave],
  ] as const;
  listeners.forEach(([name, listener]) => host.addEventListener(name, listener));
  const onTouchStart = (event: TouchEvent) => {
    if (!drag) return;
    event.preventDefault();
    event.stopPropagation();
  };
  host.addEventListener('touchstart', onTouchStart, { capture: true, passive: false });

  return {
    activate,
    setMagnet(enabled: boolean) {
      if (magnet === enabled) return;
      magnet = enabled;
      refresh();
    },
    addText(anchor: DrawingAnchor, text: string) {
      const content = text.trim();
      if (!editableDrawings() || !content) return;
      const note: TextNote = { id: String(++nextId), instrument, kind: 'text', anchor, text: content };
      updateDrawings((drawings) => [...drawings, note]);
    },
    setFlags(next: DrawingFlags) {
      if (flags.hidden === next.hidden && flags.locked === next.locked) return;
      if (!canUseDrawingTool(tool, next)) activate('cursor');
      else finishDrag(false);
      flags = next;
      if (flags.hidden) { tap = undefined; selectDrawing(); }
      if (!editableDrawings()) handleLayer.hidden = true;
      refresh();
    },
    isInteracting: () => tool !== 'cursor' || selected !== undefined || measurement !== undefined,
    cancel() {
      tap = undefined;
      if (tool === 'cursor' && !selected && !measurement) return false;
      if (drag) finishDrag(false);
      else {
        measurement = undefined;
        activate('cursor');
      }
      return true;
    },
    deleteSelected() {
      if (!selected || tool !== 'cursor' || !editableDrawings()) return false;
      if (isMeasurement(selected)) {
        finishDrag(false);
        measurement = undefined;
        selectDrawing();
        refresh();
      } else erase(selected);
      return true;
    },
    sync(next: readonly ChartDrawing[]) {
      for (const { id } of next) nextId = Math.max(nextId, Number(id) || 0);
      drawings = next.filter((drawing) => drawing.instrument === instrument);
      if (selected && !isMeasurement(selected)) selectDrawing(drawings.find(({ id }) => id === selected?.id));
      refresh();
    },
    setPoints(points: readonly (CandlestickData<UTCTimestamp> | WhitespaceData<UTCTimestamp> | FutureSlot)[], hasOhlc = true) {
      times = points.map(({ time }) => time);
      const observations = points.filter((point) => 'open' in point);
      candles = new Map(hasOhlc ? observations.map((candle) => [candle.time, candle]) : []);
      anchorTimes = points.filter((point) => 'open' in point || 'projected' in point).map(({ time }) => time);
      anchorIndices = new Map(anchorTimes.map((time, index) => [time, index]));
      if ((tool === 'ruler' || tool === 'rectangle') && first && !anchorIndices.has(first.time)) {
        first = hover = undefined;
        onTool(tool, tool === 'rectangle' ? 'Choose the first corner.' : 'Choose the first point.');
      }
      if (isPositionTool(tool) && positionDraft && !anchorIndices.has(positionDraft.start.time)) {
        positionDraft = hover = undefined;
        onTool(tool, 'Choose entry and start candle.');
      }
      if (magnet && drag?.snapPoint && inside(drag.snapPoint, chart.paneSize(0))) updateDrag(drag.snapPoint);
      refresh();
    },
    setColors(next: typeof colors) { colors = next; refresh(); },
    destroy() {
      listeners.forEach(([name, listener]) => host.removeEventListener(name, listener));
      host.removeEventListener('touchstart', onTouchStart, true);
      finishDrag(false);
      clearBrush();
      handleLayer.remove();
      ruler.destroy();
      positionView.destroy();
      if (attached) series.detachPrimitive(primitive);
    },
  };
}
