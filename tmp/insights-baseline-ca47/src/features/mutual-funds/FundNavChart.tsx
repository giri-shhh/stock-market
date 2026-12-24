import { AreaSeries, ColorType, createChart } from 'lightweight-charts';
import { useEffect, useRef, useState } from 'react';
import { formatQuotePrice } from '@/features/market-pulse/marketFormat';
import { tradingViewNotice } from '@/features/market-pulse/tradingViewChart';
import { useTheme } from '@/lib/useTheme';
import { dateLabel, navLabel } from './fundFormat';
import type { NavPoint } from './mutualFundApi';

export function FundNavChart({ points }: { points: NavPoint[] }) {
  const host = useRef<HTMLDivElement>(null);
  const tooltip = useRef<HTMLDivElement>(null);
  const theme = useTheme();
  const [hover, setHover] = useState<NavPoint>();
  useEffect(() => {
    const element = host.current;
    if (!element) return;
    const styles = getComputedStyle(element);
    const color = (token: string) => styles.getPropertyValue(token).trim();
    const grid = { color: color('--mp-rule') };
    const borderColor = color('--mp-border');
    const change = (points.at(-1)?.nav ?? 0) - (points[0]?.nav ?? 0);
    const lineColor = color(change > 0 ? '--mp-green' : change < 0 ? '--mp-red' : '--mp-muted');
    const axisPrice = (value: number) => formatQuotePrice(value, 2, 'INR');
    const chart = createChart(element, {
      width: element.clientWidth,
      height: element.clientHeight,
      layout: { background: { type: ColorType.Solid, color: color('--mp-surface') },
        textColor: color('--mp-muted'), fontFamily: 'Segoe UI, Arial, sans-serif', fontSize: 12, attributionLogo: false },
      grid: { vertLines: grid, horzLines: grid },
      rightPriceScale: { borderColor },
      timeScale: { borderColor, minBarSpacing: 0.01, fixLeftEdge: true, fixRightEdge: true },
      localization: { priceFormatter: axisPrice, dateFormat: 'dd MMM yyyy' },
    });
    const series = chart.addSeries(AreaSeries, { lineColor, topColor: `color-mix(in srgb, ${lineColor} 24%, ${color('--mp-surface')})`,
      bottomColor: color('--mp-surface'), lineWidth: 2, priceLineVisible: false, lastValueVisible: false,
      priceFormat: { type: 'custom', minMove: 0.0001, formatter: axisPrice } });
    const dates = new Map(points.map((point) => [point.date, point]));
    series.setData(points.map(({ date, nav }) => ({ time: date, value: nav })));
    chart.timeScale().fitContent();
    chart.subscribeCrosshairMove((event) => {
      const time = event.time;
      const date = time && typeof time === 'object'
        ? `${time.year}-${String(time.month).padStart(2, '0')}-${String(time.day).padStart(2, '0')}` : time;
      const point = typeof date === 'string' ? dates.get(date) : undefined;
      if (point && event.point) {
        tooltip.current?.style.setProperty('--mf-tooltip-left',
          `${Math.max(5, Math.min(event.point.x + 14, element.clientWidth - 150))}px`);
      }
      setHover(point);
    });
    const resize = new ResizeObserver(([entry]) => {
      chart.resize(entry.contentRect.width, entry.contentRect.height);
      chart.timeScale().fitContent();
    });
    resize.observe(element);
    return () => { resize.disconnect(); chart.remove(); };
  }, [points, theme]);

  return <>
    <div className="mf-chart-graphic">
      <div className="mf-chart-canvas" role="img" aria-label="Chart of published daily net asset values" ref={host} />
      <div className="mf-chart-tooltip" ref={tooltip} hidden={!hover}>
        <span>{dateLabel(hover?.date)}</span><strong>{navLabel(hover?.nav)}</strong>
      </div>
    </div>
    <div className="mf-chart-credit">
      <a href="https://www.tradingview.com/lightweight-charts/" target="_blank" rel="noreferrer">{tradingViewNotice}</a>
    </div>
  </>;
}
