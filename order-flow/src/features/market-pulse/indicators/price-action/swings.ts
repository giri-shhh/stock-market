import type { NiftyCandle } from '../niftyCandles';
import type { Options } from './settings';

export type SwingType = 'HH' | 'HL' | 'LH' | 'LL' | 'EQH' | 'EQL';
export interface Swing {
  id: string;
  high: boolean;
  index: number;
  time: number;
  confirmedAt: number;
  price: number;
  previous?: number;
  type?: SwingType;
}

export function pivot(bars: readonly NiftyCandle[], index: number, high: boolean, s: Options, tick: number) {
  if (index < s.left) return false;
  const field = high ? 'high' : 'low';
  const sign = high ? 1 : -1;
  // The first extreme owns a plateau, including near-ties within the configured ticks.
  const epsilon = tick * (s.ticks + 1e-8);
  for (let i = index - s.left; i <= Math.min(index + s.right, bars.length - 1); i++) {
    const delta = sign * (bars[i][field] - bars[index][field]);
    if (i < index ? delta >= -epsilon : delta > epsilon) return false;
  }
  return true;
}

export function confirmSwing(bars: readonly NiftyCandle[], high: boolean, s: Options, tick: number,
  atr: number, confirmedAt: number, last?: Swing, previous?: Swing, opposite?: Swing): Swing | undefined {
  const index = bars.length - 1 - s.right;
  if (last && index - last.index < s.separation || !pivot(bars, index, high, s, tick)) return;
  const { start: time, low, high: top } = bars[index];
  const price = high ? top : low;
  let anchor = opposite?.price;
  if (anchor === undefined) {
    anchor = high ? low : top;
    for (let i = index - s.left; i < bars.length; i++) {
      anchor = high ? Math.min(anchor, bars[i].low) : Math.max(anchor, bars[i].high);
    }
  }
  if ((high ? price - anchor : anchor - price) < atr * s.distance) return;
  const equal = previous && Math.abs(previous.price - price) <= tick * (s.ticks + 1e-8);
  return { id: (high ? 'H' : 'L') + time, high, price, index, time, confirmedAt, previous: previous?.price,
    type: !previous ? undefined : high ? equal ? 'EQH' : price > previous.price ? 'HH' : 'LH'
      : equal ? 'EQL' : price > previous.price ? 'HL' : 'LL' };
}
