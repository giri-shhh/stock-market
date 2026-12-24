import { formatSigned } from '@/features/market-pulse/marketFormat';
import type { DrawingAnchor, DrawingPoint, TrendLine } from './niftyTrendLines';

const twoPointTools = ['trend', 'ray', 'infoLine', 'extendedLine', 'trendAngle'] as const;
const singlePointTools = ['horizontalLine', 'horizontalRay', 'verticalLine', 'crossLine'] as const;
export const lineTools = [...twoPointTools, ...singlePointTools] as const;
export type TwoPointTool = typeof twoPointTools[number];
type SinglePointTool = typeof singlePointTools[number];
export type LineTool = typeof lineTools[number];
export const isTwoPointTool = (value: unknown): value is TwoPointTool => twoPointTools.some((tool) => tool === value);
export const isSinglePointTool = (value: unknown): value is SinglePointTool => singlePointTools.some((tool) => tool === value);
export const lineShortcuts: Partial<Record<LineTool, string>> = {
  trend: 'T', horizontalLine: 'H', horizontalRay: 'J', verticalLine: 'V', crossLine: 'C',
};

export interface SinglePointLine {
  id: string;
  instrument: string;
  kind: SinglePointTool;
  anchor: DrawingAnchor;
}
export interface TwoPointLine extends TrendLine { kind: Exclude<TwoPointTool, 'trend'> }

type Pane = { width: number; height: number };
type Segment = [DrawingPoint, DrawingPoint];

export function axisSegments(kind: SinglePointTool, { x, y }: DrawingPoint, { width, height }: Pane): Segment[] {
  const lines: Segment[] = [];
  if (kind !== 'verticalLine') lines.push([{ x: kind === 'horizontalRay' ? x : 0, y }, { x: width, y }]);
  if (kind === 'verticalLine' || kind === 'crossLine') lines.push([{ x, y: 0 }, { x, y: height }]);
  return lines;
}

// Clip a + t(b - a) to the pane. Rays and extended lines have no upper bound on t.
export function clipSegment(a: DrawingPoint, b: DrawingPoint, { width, height }: Pane,
  extent: 'segment' | 'ray' | 'extendedLine' = 'segment'): Segment | undefined {
  const dx = b.x - a.x, dy = b.y - a.y;
  if (!dx && !dy && extent !== 'segment') return;
  let start = extent === 'extendedLine' ? -Infinity : 0, end = extent === 'segment' ? 1 : Infinity;
  for (const [delta, room] of [[-dx, a.x], [dx, width - a.x], [-dy, a.y], [dy, height - a.y]]) {
    if (!delta) {
      if (room < 0) return;
      continue;
    }
    const fraction = room / delta;
    if (delta < 0) start = Math.max(start, fraction);
    else end = Math.min(end, fraction);
    if (start > end) return;
  }
  return [{ x: a.x + dx * start, y: a.y + dy * start }, { x: a.x + dx * end, y: a.y + dy * end }];
}

function duration(seconds: number) {
  const days = Math.floor(seconds / 86400), hours = Math.floor(seconds / 3600) % 24, minutes = Math.floor(seconds / 60) % 60;
  return [days && `${days}d`, hours && `${hours}h`, minutes && `${minutes}m`].filter(Boolean).join(' ') || '0m';
}

export function drawLineReadout(context: CanvasRenderingContext2D, pane: Pane, points: Segment,
  colors: { surface: string; trend: string }, info?: { anchors: TrendLine['anchors']; bars: number; tick: number; precision: number }) {
  const [a, b] = points;
  const visible = clipSegment(a, b, pane);
  if (!visible || (a.x === b.x && a.y === b.y)) return;
  const angle = Math.atan2(a.y - b.y, b.x - a.x);
  const rows = [`${(angle * 180 / Math.PI).toFixed(2)}°`];
  context.save();
  if (info) {
    const { anchors: [first, second], bars, tick, precision } = info;
    const change = second.price - first.price;
    const percent = first.price ? `${formatSigned(100 * change / first.price)}%` : '—';
    const ticks = Math.round(change / tick).toLocaleString('en-US');
    const elapsed = duration(Math.abs(second.time - first.time));
    const distance = Math.round(Math.hypot(b.x - a.x, b.y - a.y));
    rows.unshift(`${formatSigned(change, precision)} (${percent}) · ${ticks} ticks`,
      `${bars} ${bars === 1 ? 'bar' : 'bars'} (${elapsed}) · ${distance} px`);
  } else {
    const radius = Math.min(24, Math.hypot(b.x - a.x, b.y - a.y) / 2);
    context.beginPath();
    context.moveTo(a.x, a.y);
    context.lineTo(a.x + radius + 6, a.y);
    context.moveTo(a.x + radius, a.y);
    context.arc(a.x, a.y, radius, 0, -angle, angle > 0);
    context.stroke();
  }
  context.font = '600 12px sans-serif';
  const width = Math.min(pane.width, Math.max(...rows.map((row) => context.measureText(row).width)) + 16);
  const height = rows.length * 17 + 8;
  const centerX = (visible[0].x + visible[1].x) / 2, centerY = (visible[0].y + visible[1].y) / 2;
  // Clear the sloping line across the full width of the label, or place it beside steep lines.
  const dx = Math.abs(b.x - a.x), dy = Math.abs(b.y - a.y);
  let left = centerX - width / 2, top = centerY - height / 2;
  if (dx >= dy) {
    const gap = 8 + width / 2 * dy / dx;
    top = centerY >= height + gap ? centerY - height - gap : centerY + gap;
  } else {
    const gap = 8 + height / 2 * dx / dy;
    left = centerX + width + gap <= pane.width ? centerX + gap : centerX - width - gap;
  }
  left = Math.max(0, Math.min(pane.width - width, left));
  top = Math.max(0, Math.min(pane.height - height, top));
  context.beginPath();
  context.roundRect(left, top, width, height, 5);
  context.fillStyle = colors.surface;
  context.fill();
  context.strokeStyle = context.fillStyle = colors.trend;
  context.lineWidth = 1;
  context.globalAlpha = 0.55;
  context.stroke();
  context.globalAlpha = 1;
  if (width > 16) rows.forEach((row, i) => context.fillText(row, left + 8, top + 17 + i * 17, width - 16));
  context.restore();
}
