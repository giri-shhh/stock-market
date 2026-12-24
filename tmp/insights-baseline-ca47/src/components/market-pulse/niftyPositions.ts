import type { UTCTimestamp } from 'lightweight-charts';
import type { DrawingAnchor } from './niftyTrendLines';

export const positionNames = { long: 'Long Position', short: 'Short Position' } as const;
export type PositionDirection = keyof typeof positionNames;

export interface PositionPrices {
  direction: PositionDirection;
  entry: number;
  stop: number;
  target: number;
}

export interface Position extends PositionPrices {
  id: string;
  instrument: string;
  startTime: UTCTimestamp;
  endTime: UTCTimestamp;
}

export type PositionHandle = 'entry' | 'stop' | 'target' | 'end';
export interface PositionDraft { start: DrawingAnchor; stop?: number }
export interface PositionPoint { time?: UTCTimestamp; price?: number }

export const isPositionTool = (tool: string): tool is PositionDirection => tool === 'long' || tool === 'short';
const positive = (price: number | undefined): price is number => price !== undefined && Number.isFinite(price) && price > 0;
const stopOnSide = (direction: PositionDirection, entry: number, stop: number) => direction === 'long' ? stop < entry : stop > entry;
const targetOnSide = (direction: PositionDirection, entry: number, target: number) => direction === 'long' ? target > entry : target < entry;

export function positionMetrics({ direction, entry, stop, target }: PositionPrices) {
  if (!positive(entry) || !positive(stop) || !positive(target)
    || !stopOnSide(direction, entry, stop) || !targetOnSide(direction, entry, target)) return;
  const risk = Math.abs(entry - stop);
  const reward = Math.abs(target - entry);
  const riskPercent = 100 * (risk / entry);
  const rewardPercent = 100 * (reward / entry);
  const ratio = reward / risk;
  if ([riskPercent, rewardPercent, ratio].every(Number.isFinite)) return { risk, reward, riskPercent, rewardPercent, ratio };
}

type Placement = { error: string } | { draft: PositionDraft; hint: string } | { position: Omit<Position, 'id' | 'instrument'> };

export function placePositionPoint(direction: PositionDirection, draft: PositionDraft | undefined, { time, price }: PositionPoint): Placement {
  if (!draft) {
    if (time === undefined) return { error: 'Choose an entry candle.' };
    if (!positive(price)) return { error: 'Choose a valid entry price.' };
    return { draft: { start: { time, price } }, hint: 'Choose stop price.' };
  }
  const { start: { time: startTime, price: entry }, stop } = draft;
  if (stop === undefined) {
    if (!positive(price)) return { error: 'Choose a valid stop price.' };
    if (!stopOnSide(direction, entry, price)) {
      return { error: `Choose a stop ${direction === 'long' ? 'below' : 'above'} entry for a ${direction} position.` };
    }
    return { draft: { ...draft, stop: price }, hint: 'Choose target and end candle.' };
  }
  if (!positive(price)) return { error: 'Choose a valid target price.' };
  if (!targetOnSide(direction, entry, price)) {
    return { error: `Choose a target ${direction === 'long' ? 'above' : 'below'} entry for a ${direction} position.` };
  }
  if (time === undefined || time <= startTime) return { error: 'Choose an ending candle after the entry candle.' };
  const position = { direction, startTime, endTime: time, entry, stop, target: price };
  return positionMetrics(position) ? { position } : { error: 'Choose a target with a finite reward / risk.' };
}

export function editPosition(position: Position, handle: PositionHandle, { price, time }: PositionPoint): Position | undefined {
  if (handle === 'end') {
    if (time === position.endTime) return position;
    if (time !== undefined && time > position.startTime) return { ...position, endTime: time };
    return;
  }
  if (!positive(price)) return;
  if (price === position[handle]) return position;
  const delta = price - position.entry;
  const edited = handle === 'entry' ? { ...position, entry: price, stop: position.stop + delta, target: position.target + delta }
    : { ...position, [handle]: price };
  if (positionMetrics(edited)) return edited;
}
