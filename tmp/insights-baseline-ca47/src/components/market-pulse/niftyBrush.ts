import type { NiftyTimeframe } from '@/features/market-pulse/indicators/niftyCandles';
import type { DrawingAnchor, DrawingPoint } from './niftyTrendLines';

export interface BrushPoint extends DrawingAnchor {
  /** Horizontal distance from the time anchor, in source bars. */
  offset: number;
}

export interface BrushStroke {
  kind: 'brush';
  id: string;
  instrument: string;
  timeframe: NiftyTimeframe;
  paths: BrushPoint[][];
}

export function clipBrushSegment(a: DrawingPoint, b: DrawingPoint, { width, height }: { width: number; height: number }):
  [DrawingPoint, DrawingPoint] | undefined {
  const dx = b.x - a.x, dy = b.y - a.y;
  let start = 0, end = 1;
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
