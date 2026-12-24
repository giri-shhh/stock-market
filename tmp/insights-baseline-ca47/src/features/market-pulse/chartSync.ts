import type { IRange, Time, UTCTimestamp } from 'lightweight-charts';
import { istDate } from './marketFormat';
import type { NiftyCandle } from './indicators/niftyCandles';
import type { ChartSlotId } from './chartWorkspace';

export type BarTime = number | string;
export type DateWindow = IRange<number>;

export interface SynchronizedChart {
  crosshair(time?: BarTime): void;
  dateRange(range: DateWindow): void;
  resetViewport(): void;
}

const dayMs = 86_400_000;

function sessionStart(date: string) {
  return Date.parse(`${date}T00:00:00+05:30`);
}

function sessionDate(time: Time) {
  if (typeof time === 'number') return istDate.format(time * 1000);
  if (typeof time === 'string') return time;
  return `${time.year}-${String(time.month).padStart(2, '0')}-${String(time.day).padStart(2, '0')}`;
}

export function barTime(epochMs: number, daily: boolean): BarTime {
  return daily ? istDate.format(epochMs) : epochMs;
}

export function canonicalWindow(range: IRange<Time>, daily: boolean): DateWindow {
  const from = daily || typeof range.from !== 'number' ? sessionStart(sessionDate(range.from)) : range.from * 1000;
  const to = daily || typeof range.to !== 'number' ? sessionStart(sessionDate(range.to)) + dayMs - 1 : range.to * 1000;
  return { from, to };
}

export function coveredWindow(candles: NiftyCandle[], daily: boolean, range: DateWindow): IRange<UTCTimestamp> | undefined {
  // Compare daily bars by their session date and intraday bars by their actual start time.
  const from = daily ? sessionStart(istDate.format(range.from)) : range.from;
  const to = daily ? sessionStart(istDate.format(range.to)) : range.to;
  const time = (index: number) => daily ? sessionStart(istDate.format(candles[index].start)) : candles[index].start;
  function bound(value: number, inclusive: boolean) {
    let low = 0;
    let high = candles.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      const start = time(mid);
      if (start < value || (inclusive && start === value)) low = mid + 1;
      else high = mid;
    }
    return low;
  }
  const first = bound(from, false);
  const last = bound(to, true) - 1;
  if (first > last) return;
  return { from: Math.floor(candles[first].start / 1000) as UTCTimestamp,
    to: Math.floor(candles[last].start / 1000) as UTCTimestamp };
}

export function createChartSync() {
  const charts = new Map<ChartSlotId, SynchronizedChart>();
  const linked = new Set<SynchronizedChart>();
  let scope = '';
  let crosshairEnabled = false, dateRangeEnabled = false;
  let frame: number | undefined;
  type Update<T> = { id: ChartSlotId; source: SynchronizedChart; value: T };
  let cursor: Update<BarTime | undefined> | undefined;
  let hoverSource: SynchronizedChart | undefined;
  let pendingRange: Update<DateWindow> | undefined;
  let requested: Update<DateWindow> | undefined;
  const replay = new Set<ChartSlotId>();

  const valid = (update: Update<unknown>) => charts.get(update.id) === update.source;

  function clearCursors() {
    for (const chart of linked) chart.crosshair();
    linked.clear();
  }

  function schedule() {
    if (frame !== undefined) return;
    frame = requestAnimationFrame(() => {
      frame = undefined;
      if (cursor && valid(cursor)) {
        const { source, value } = cursor;
        linked.delete(source);
        if (value === undefined) clearCursors();
        else for (const chart of charts.values()) {
          if (chart === source) continue;
          chart.crosshair(value);
          linked.add(chart);
        }
      }
      cursor = undefined;
      if (pendingRange && valid(pendingRange)) {
        requested = pendingRange;
        for (const id of charts.keys()) replay.add(id);
      }
      pendingRange = undefined;
      if (requested) for (const id of replay) {
        if (id !== requested.id) charts.get(id)?.dateRange(requested.value);
      }
      replay.clear();
    });
  }

  function configure(nextScope: string, crosshair: boolean, dateRange: boolean) {
    if (scope !== nextScope || !crosshair) {
      cursor = undefined;
      hoverSource = undefined;
      clearCursors();
    }
    if (scope !== nextScope || !dateRange) {
      pendingRange = requested = undefined;
      replay.clear();
    }
    if (scope !== nextScope || dateRange !== dateRangeEnabled) {
      for (const chart of charts.values()) chart.resetViewport();
    }
    if (frame !== undefined && !cursor && !pendingRange && !replay.size) {
      cancelAnimationFrame(frame);
      frame = undefined;
    }
    scope = nextScope;
    crosshairEnabled = crosshair;
    dateRangeEnabled = dateRange;
  }

  return {
    configure,
    register(id: ChartSlotId, chart: SynchronizedChart) {
      charts.set(id, chart);
      return () => {
        if (charts.get(id) !== chart) return;
        charts.delete(id);
        linked.delete(chart);
        if (hoverSource === chart) {
          cursor = hoverSource = undefined;
          clearCursors();
        }
        replay.delete(id);
      };
    },
    cursor(id: ChartSlotId, source: SynchronizedChart, value?: BarTime) {
      if (!crosshairEnabled || charts.get(id) !== source) return;
      hoverSource = source;
      cursor = { id, source, value };
      schedule();
    },
    leave(id: ChartSlotId, source: SynchronizedChart) {
      // Leaving a previous source must not cancel a newer chart's hover.
      if (hoverSource !== source || charts.get(id) !== source) return;
      hoverSource = undefined;
      cursor = { id, source, value: undefined };
      schedule();
    },
    range(id: ChartSlotId, source: SynchronizedChart, value: DateWindow) {
      if (!dateRangeEnabled || charts.get(id) !== source || !Number.isFinite(value.from)
        || !Number.isFinite(value.to) || value.from > value.to) return;
      pendingRange = { id, source, value };
      schedule();
    },
    dataChanged(id: ChartSlotId) {
      if (!requested || id === requested.id) return;
      replay.add(id);
      schedule();
    },
  };
}

export type ChartSyncController = ReturnType<typeof createChartSync>;
export interface ChartLink {
  id: ChartSlotId;
  controller: ChartSyncController;
}
