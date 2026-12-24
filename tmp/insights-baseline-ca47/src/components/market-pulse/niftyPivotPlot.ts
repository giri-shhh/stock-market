import type { IChartApi, IPrimitivePaneView, ISeriesApi, ISeriesPrimitive, Logical } from 'lightweight-charts';
import { formatValue, istDate } from '@/features/market-pulse/marketFormat';
import { indexIntervals } from '@/features/market-pulse/indexModel';
import type { NiftyCandle, NiftyTimeframe } from '@/features/market-pulse/indicators/niftyCandles';
import { pivotDateStart, type PivotSession, type PivotSet, type PivotSettings } from '@/features/market-pulse/indicators/pivots';
import { candleTime } from './niftyIndicatorPlot';

export interface PivotPlotData {
  sets: PivotSet[];
  settings: PivotSettings;
  color: string;
  calendar: ReadonlyMap<string, PivotSession>;
  utc?: boolean;
  providerSession?: boolean;
  precision?: number;
}

function firstAt(candles: readonly NiftyCandle[], before: (bar: NiftyCandle) => boolean) {
  let first = 0, last = candles.length;
  while (first < last) {
    const middle = (first + last) >>> 1;
    if (before(candles[middle])) first = middle + 1;
    else last = middle;
  }
  return first;
}

export function createPivotPlot(chart: IChartApi, series: ISeriesApi<'Candlestick'> | ISeriesApi<'Line'>, timeframe: NiftyTimeframe) {
  let data: PivotPlotData | undefined;
  let candles: readonly NiftyCandle[] = [];
  let repaint: (() => void) | undefined;
  let attached = false;
  const duration = indexIntervals[timeframe] * 60_000;
  const scale = chart.timeScale();
  const view: IPrimitivePaneView = {
    zOrder: () => 'bottom',
    renderer: () => ({
      draw(target) {
        const input = data;
        if (!input || !candles.length) return;
        target.useMediaCoordinateSpace(({ context, mediaSize }) => {
          const { sets, settings, color, calendar, utc, providerSession, precision = 2 } = input;
          const periodStart = utc ? (date: string) => Date.parse(`${date}T00:00:00Z`) : pivotDateStart;
          const indexAt = (date: string) => {
            const time = periodStart(date);
            return firstAt(candles, (bar) => providerSession && bar.session ? bar.session < date : bar.start < time);
          };
          const unit = scale.logicalToCoordinate(1 as Logical), zero = scale.logicalToCoordinate(0 as Logical);
          const spacing = unit !== null && zero !== null ? Math.abs(unit - zero) : scale.options().barSpacing;
          context.strokeStyle = color;
          context.fillStyle = color;
          context.lineWidth = settings.width;
          context.font = '11px Segoe UI, sans-serif';
          context.textAlign = 'left';
          context.textBaseline = 'bottom';

          for (const set of sets) {
            if (!set.values) continue;
            const first = indexAt(set.date);
            const after = indexAt(set.next);
            if (first === after) continue;
            const start = scale.timeToCoordinate(candleTime(candles[first].start));
            const end = scale.timeToCoordinate(candleTime(candles[after - 1].start));
            if (start === null || end === null) continue;

            const last = candles[after - 1];
            const session = calendar.get(last.session ?? istDate.format(last.start));
            // Extend only within the active session. The projected endpoint never adds a chart time point.
            const bars = after === candles.length && timeframe !== '1D' && session
              ? Math.max(1, Math.ceil((session.close - last.start) / duration)) : 1;
            const left = start - spacing / 2 + 0.5;
            const right = end + spacing * (bars - 0.5) - 0.5;
            if (left >= mediaSize.width || right <= 0 || right <= left) continue;
            const labels = new Set<number>();
            for (const level of settings.levels) {
              const price = set.values[level];
              const y = series.priceToCoordinate(price);
              if (y === null || y < 0 || y >= mediaSize.height) continue;
              context.beginPath();
              context.moveTo(left, Math.round(y) + (settings.width % 2 ? 0.5 : 0));
              context.lineTo(right, Math.round(y) + (settings.width % 2 ? 0.5 : 0));
              context.stroke();
              const labelRow = Math.round(y / 12);
              if ((!settings.labels && !settings.prices) || labels.has(labelRow) || left < -2 || right - left < 14) continue;
              labels.add(labelRow);
              const text = [settings.labels ? level : '', settings.prices ? formatValue(price, precision) : ''].filter(Boolean).join(' ');
              context.fillText(text, left + 3, y - 2, right - left - 4);
            }
          }
        });
      },
    }),
  };
  const primitive: ISeriesPrimitive = {
    attached: ({ requestUpdate }) => { repaint = requestUpdate; },
    detached: () => { repaint = undefined; },
    paneViews: () => [view],
  };

  return {
    sync(next: PivotPlotData | undefined, bars: readonly NiftyCandle[]) {
      data = next;
      candles = bars;
      if (next && !attached) { series.attachPrimitive(primitive); attached = true; }
      else if (!next && attached) { series.detachPrimitive(primitive); attached = false; }
      repaint?.();
    },
    destroy() { if (attached) series.detachPrimitive(primitive); },
  };
}
