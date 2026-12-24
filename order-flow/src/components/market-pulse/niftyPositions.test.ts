import type { UTCTimestamp } from 'lightweight-charts';
import { describe, expect, it } from 'vitest';
import { editPosition, placePositionPoint, positionMetrics, type Position, type PositionDirection } from './niftyPositions';

const start = 120 as UTCTimestamp;
const end = 240 as UTCTimestamp;

describe('Nifty position metrics', () => {
  it.each([
    ['long', 25_550, 25_700], ['short', 25_650, 25_500],
  ] as const)('computes positive risk and reward for a %s position', (direction, stop, target) => {
    const metrics = positionMetrics({ direction, entry: 25_600, stop, target })!;
    expect(metrics).toEqual({ risk: 50, reward: 100, riskPercent: 0.1953125, rewardPercent: 0.390625, ratio: 2 });
    expect(metrics.riskPercent.toFixed(2)).toBe('0.20');
    expect(metrics.rewardPercent.toFixed(2)).toBe('0.39');
  });

  it.each([
    { direction: 'long', entry: 100, stop: 100, target: 120 },
    { direction: 'long', entry: 100, stop: 90, target: 80 },
    { direction: 'short', entry: 100, stop: 90, target: 80 },
    { direction: 'short', entry: 100, stop: 120, target: 110 },
    { direction: 'long', entry: 0, stop: -10, target: 10 },
    { direction: 'short', entry: 100, stop: Infinity, target: NaN },
  ] as const)('rejects invalid prices and ordering for $direction $entry/$stop/$target', (prices) => {
    expect(positionMetrics(prices)).toBeUndefined();
  });

  it.each([
    ['long', 95, 110, 'below', 'above'], ['short', 105, 90, 'above', 'below'],
  ] as const)('validates each %s placement step and only needs a vertical stop coordinate', (direction, stop, target, stopSide, targetSide) => {
    expect(placePositionPoint(direction, undefined, { price: 100 })).toEqual({ error: 'Choose an entry candle.' });
    const draft = { start: { time: start, price: 100 } };
    expect(placePositionPoint(direction, undefined, draft.start)).toEqual({ draft, hint: 'Choose stop price.' });
    expect(placePositionPoint(direction, draft, { price: target })).toEqual({
      error: `Choose a stop ${stopSide} entry for a ${direction} position.`,
    });
    const withStop = { ...draft, stop };
    expect(placePositionPoint(direction, draft, { price: stop })).toEqual({ draft: withStop, hint: 'Choose target and end candle.' });
    expect(placePositionPoint(direction, withStop, { time: end, price: stop })).toEqual({
      error: `Choose a target ${targetSide} entry for a ${direction} position.`,
    });
    expect(placePositionPoint(direction, withStop, { time: start, price: target })).toEqual({
      error: 'Choose an ending candle after the entry candle.',
    });
    expect(placePositionPoint(direction, withStop, { time: end, price: target })).toEqual({
      position: { direction, entry: 100, stop, target, startTime: start, endTime: end },
    });
  });

  it.each(['long', 'short'] as const)('keeps a %s position valid during handle edits', (direction: PositionDirection) => {
    const sign = direction === 'long' ? 1 : -1;
    const position: Position = { id: '1', instrument: 'nifty-50', direction, entry: 100, stop: 100 - 5 * sign,
      target: 100 + 10 * sign, startTime: start, endTime: end };
    const movedEnd = editPosition(position, 'end', { time: 360 as UTCTimestamp })!;
    expect(movedEnd).toEqual({ ...position, endTime: 360 });
    expect(positionMetrics(movedEnd)).toEqual(positionMetrics(position));
    expect(editPosition(position, 'end', { time: start })).toBeUndefined();
    expect(editPosition(position, 'stop', { price: 100 + sign })).toBeUndefined();
    expect(editPosition(position, 'target', { price: 100 })).toBeUndefined();
    const widerStop = editPosition(position, 'stop', { price: 100 - 10 * sign })!;
    expect(widerStop.target).toBe(position.target);
    expect(positionMetrics(widerStop)?.ratio).toBe(1);
    expect(editPosition(position, 'entry', { price: 110 })).toEqual({
      ...position, entry: 110, stop: position.stop + 10, target: position.target + 10,
    });
  });
});
