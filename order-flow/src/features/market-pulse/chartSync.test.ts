import type { UTCTimestamp } from 'lightweight-charts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { barTime, canonicalWindow, coveredWindow, createChartSync, type DateWindow } from './chartSync';
import type { NiftyCandle } from './indicators/niftyCandles';

const adapter = () => ({ crosshair: vi.fn(), dateRange: vi.fn(), resetViewport: vi.fn() });
const range = { from: 10, to: 30 };

describe('workspace chart links', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('coalesces moves, keeps the latest source and clears linked cursors on exit or disable', () => {
    const sync = createChartSync();
    const primary = adapter(), second = adapter(), third = adapter();
    sync.configure('three', true, false);
    sync.register('primary', primary);
    sync.register('second', second);
    sync.register('third', third);

    sync.cursor('primary', primary, 5);
    sync.cursor('primary', primary, 10);
    vi.advanceTimersToNextFrame();
    expect(primary.crosshair).not.toHaveBeenCalled();
    expect(second.crosshair.mock.calls).toEqual([[10]]);

    sync.cursor('second', second, 15);
    sync.leave('primary', primary);
    vi.advanceTimersToNextFrame();
    expect(primary.crosshair.mock.calls).toEqual([[15]]);
    expect(third.crosshair.mock.calls).toEqual([[10], [15]]);

    sync.leave('second', second);
    vi.advanceTimersToNextFrame();
    expect(primary.crosshair).toHaveBeenLastCalledWith();
    sync.cursor('primary', primary, 20);
    sync.configure('three', false, false);
    vi.advanceTimersToNextFrame();
    expect(second.crosshair.mock.calls).toEqual([[10]]);
  });

  it('replays the original window to newly ready targets and invalidates pending work on changes', () => {
    const sync = createChartSync();
    const primary = adapter(), second = adapter(), third = adapter();
    sync.configure('three', false, true);
    const unregister = sync.register('primary', primary);
    sync.register('second', second);
    let candles: NiftyCandle[] = [];
    const applyToThird = vi.fn();
    const delayed = { ...third, dateRange(window: DateWindow) {
      const available = coveredWindow(candles, false, window);
      if (available) applyToThird(available);
    } };
    sync.register('third', delayed);
    sync.range('primary', primary, { from: 1, to: 2 });
    sync.range('primary', primary, { from: 10_000, to: 30_000 });
    vi.advanceTimersToNextFrame();
    expect(second.dateRange.mock.calls).toEqual([[{ from: 10_000, to: 30_000 }]]);
    expect(applyToThird).not.toHaveBeenCalled();

    candles = [candle(20_000), candle(25_000)];
    sync.dataChanged('third');
    vi.advanceTimersToNextFrame();
    expect(applyToThird.mock.calls).toEqual([[{ from: 20, to: 25 }]]);
    expect(primary.dateRange).not.toHaveBeenCalled();

    sync.range('primary', primary, range);
    unregister();
    vi.advanceTimersToNextFrame();
    expect(second.dateRange).toHaveBeenCalledTimes(1);
    sync.range('second', second, range);
    sync.configure('side', false, true);
    sync.dataChanged('third');
    vi.advanceTimersToNextFrame();
    expect(applyToThird).toHaveBeenCalledTimes(1);
  });
});

const candle = (start: number): NiftyCandle => ({ start, open: 1, high: 1, low: 1, close: 1, completed: true });

it('keeps daily session identities separate and finds covered bars across intraday and daily windows', () => {
  const open = Date.parse('2026-12-07T09:15:00+05:30');
  const noon = Date.parse('2026-12-07T12:00:00+05:30');
  const out = Date.parse('2026-12-08T09:15:00+05:30');
  expect(barTime(open, false)).toBe(open);
  expect(barTime(open, true)).toBe(barTime(noon, true));
  const daily = canonicalWindow({ from: '2026-12-07', to: { year: 2026, month: 12, day: 7 } }, true);
  expect(coveredWindow([candle(open), candle(noon), candle(out)], false, daily))
    .toEqual({ from: open / 1000, to: noon / 1000 });
  const intraday = canonicalWindow({ from: noon / 1000 as UTCTimestamp, to: noon / 1000 as UTCTimestamp }, false);
  expect(coveredWindow([candle(open), candle(out)], true, intraday)).toEqual({ from: open / 1000, to: open / 1000 });
  expect(coveredWindow([candle(open), candle(out)], false, intraday)).toBeUndefined();
});
