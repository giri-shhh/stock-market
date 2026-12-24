import {
  createSeriesMarkers,
  type IChartApi,
  type ISeriesApi,
  type ISeriesPrimitive,
  type IPrimitivePaneView,
  type UTCTimestamp,
} from 'lightweight-charts';
import { clock, fmt, type Trade } from './journal';
import type { NiftyCandle } from '../market-pulse/indicators/niftyCandles';

export function JournalTradeOverlay(trade: Trade, candles: NiftyCandle[], width: number, replay: boolean) {
  return (chart: IChartApi, series: ISeriesApi<'Candlestick'>) => {
    if (!candles.length) return () => {};
    const raw = trade.position.fills;
    const first = raw[0];
    const start = candles[0].start,
      end = candles.at(-1)!.start + width;
    const visible = raw.filter((f) => Date.parse(f.time) < end);
    const buys = visible.filter((f) => Math.sign(f.units) === Math.sign(first.units));
    if (!buys.length) return () => {};
    const theme = getComputedStyle(chart.chartElement());
    const green = theme.getPropertyValue('--pf-accent').trim();
    const red = theme.getPropertyValue('--pf-red').trim();
    const entryColor = theme.getPropertyValue('--pf-info').trim();
    const scale = chart.timeScale();
    chart.priceScale('right').applyOptions({ scaleMargins: { top: 0.12, bottom: 0.28 } });
    const bucket = (ms: number) => candles.find((c) => ms >= c.start && ms < c.start + width);
    const markers = createSeriesMarkers(
      series,
      visible.flatMap((f) => {
        const c = bucket(Date.parse(f.time));
        if (!c) return [];
        const up = f.units > 0;
        const entry = buys.includes(f);
        return [
          {
            time: (c.start / 1000) as UTCTimestamp,
            position: up ? ('belowBar' as const) : ('aboveBar' as const),
            shape: up ? ('arrowUp' as const) : ('arrowDown' as const),
            color: up ? green : red,
            text:
              (entry ? 'Entry ' : 'Exit ') +
              f.price +
              ' ×' +
              Math.abs(f.units) +
              ' ' +
              clock(f.time) +
              (!entry && !replay && f === raw.at(-1) ? ' ' + fmt(trade.result.net) : ''),
          },
        ];
      }),
    );
    const avg = buys.reduce((a, f) => a + f.price * f.units, 0) / buys.reduce((a, f) => a + f.units, 0);
    const left = Math.max(start, Date.parse(first.time));
    const right = !replay && trade.result.complete ? Math.min(end, Date.parse(raw.at(-1)!.time)) : end;
    function x(ms: number) {
      const bar = bucket(ms) ?? candles.filter((c) => c.start <= ms).at(-1);
      if (!bar) return null;
      const pixel = scale.timeToCoordinate((bar.start / 1000) as UTCTimestamp);
      return pixel == null ? null : pixel + Math.min(1, (ms - bar.start) / width) * scale.options().barSpacing;
    }
    const view: IPrimitivePaneView = {
      zOrder: () => 'bottom',
      renderer: () => ({
        draw(target) {
          target.useMediaCoordinateSpace(({ context: ctx }) => {
            const a = x(left),
              b = x(right),
              y = series.priceToCoordinate(avg);
            if (a == null || b == null || y == null || b <= a) return;
            ctx.save();
            ctx.setLineDash([5, 4]);
            ctx.font = '12px sans-serif';
            for (const [key, title, color] of [
              ['target', 'Planned target', green],
              ['stop', 'Planned stop', red],
              ['entry', 'Avg entry', entryColor],
            ]) {
              const price = key === 'entry' ? avg : Number(trade.fields[key]);
              if (!price || (key === 'entry' && buys.length === 1 && !trade.fields.stop && !trade.fields.target))
                continue;
              const level = series.priceToCoordinate(price);
              if (level == null) continue;
              ctx.fillStyle = color;
              ctx.globalAlpha = 0.13;
              ctx.fillRect(a, y, b - a, level - y);
              ctx.globalAlpha = 1;
              ctx.strokeStyle = color;
              ctx.beginPath();
              ctx.moveTo(a, level);
              ctx.lineTo(b, level);
              ctx.stroke();
              ctx.fillText(
                title + ' ₹' + Number(price.toFixed(2)),
                Math.max(4, Math.min(ctx.canvas.clientWidth - 130, (a + b) / 2 - 58)),
                level - 5,
              );
            }
            ctx.restore();
          });
        },
      }),
    };
    const primitive: ISeriesPrimitive = { paneViews: () => [view] };
    series.attachPrimitive(primitive);
    return () => {
      markers.detach();
      series.detachPrimitive(primitive);
    };
  };
}
