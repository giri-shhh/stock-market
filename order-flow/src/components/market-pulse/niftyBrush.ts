import type { NiftyTimeframe } from '@/features/market-pulse/indicators/niftyCandles';
import type { DrawingAnchor } from './niftyTrendLines';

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
