import { CandlestickSeries, ColorType, createChart, LineSeries, TickMarkType } from 'lightweight-charts';
import type { IChartApi, ISeriesApi, Time, WhitespaceData } from 'lightweight-charts';
import { clock, eventDate, sessionDateLabel } from './marketFormat';
import type { ChartCandle } from './tradingViewDataService';

export const tradingViewNotice = 'TradingView Lightweight Charts™ · Copyright (с) 2025 TradingView, Inc.';
type CandlePoint = ChartCandle | WhitespaceData<ChartCandle['time']>;

const ist = { timeZone: 'Asia/Kolkata' };
const tickLabels = {
  [TickMarkType.Year]: new Intl.DateTimeFormat('en-GB', { ...ist, year: 'numeric' }),
  [TickMarkType.Month]: new Intl.DateTimeFormat('en-GB', { ...ist, month: 'short' }),
  [TickMarkType.DayOfMonth]: eventDate,
  [TickMarkType.Time]: clock,
  [TickMarkType.TimeWithSeconds]: clock,
};

function createMarketChart(host: HTMLElement, daily: boolean, followLatest: boolean) {
  const chart = createChart(host, {
    autoSize: true,
    layout: { fontFamily: 'Segoe UI, Arial, sans-serif', fontSize: 12, attributionLogo: false },
    timeScale: {
      timeVisible: !daily,
      shiftVisibleRangeOnNewBar: followLatest,
      lockVisibleTimeRangeOnResize: true,
      tickMarkFormatter: (time: Time, type: TickMarkType) => typeof time === 'number' ? tickLabels[type].format(time * 1000) : null,
    },
    localization: { timeFormatter: (time: Time) => typeof time === 'number'
      ? `${eventDate.format(time * 1000)}, ${clock.format(time * 1000)} IST`
      : sessionDateLabel(typeof time === 'string' ? time : `${time.year}-${String(time.month).padStart(2, '0')}-${String(time.day).padStart(2, '0')}`) },
  });
  const applyColors = () => {
    const style = getComputedStyle(host);
    const color = (variable: string) => style.getPropertyValue(variable).trim();
    const surface = color('--mp-surface');
    const grid = { color: color('--mp-chart-grid') || color('--mp-rule') };
    chart.applyOptions({ layout: { background: { type: ColorType.Solid, color: surface },
      textColor: color('--mp-muted'), panes: { separatorColor: surface, separatorHoverColor: color('--mp-hover') } },
    grid: { vertLines: grid, horzLines: grid }, rightPriceScale: { borderVisible: false }, timeScale: { borderVisible: false } });
    const up = color('--mp-tv-up'), down = color('--mp-tv-down');
    return { color, up, down };
  };
  return { chart, applyColors };
}

export function createTradingViewChart(host: HTMLElement, daily: boolean, followLatest = false) {
  const { chart, applyColors } = createMarketChart(host, daily, followLatest);
  const series = chart.addSeries(CandlestickSeries, { borderVisible: false });
  return { chart, series, applyColors: () => {
    const theme = applyColors();
    const { up, down } = theme;
    series.applyOptions({ upColor: up, downColor: down, wickUpColor: up, wickDownColor: down });
    return theme;
  } };
}

export function createTradingViewLineChart(host: HTMLElement, daily: boolean) {
  const { chart, applyColors } = createMarketChart(host, daily, true);
  const series = chart.addSeries(LineSeries, { lineWidth: 2, pointMarkersVisible: true, pointMarkersRadius: 2 });
  return { chart, series, applyColors: () => {
    const theme = applyColors();
    series.applyOptions({ color: theme.color('--mp-focus') });
    return theme;
  } };
}

function samePrices(a: CandlePoint, b: CandlePoint) {
  if (!('close' in a) || !('close' in b)) return !('close' in a) && !('close' in b);
  return a.open === b.open && a.high === b.high && a.low === b.low && a.close === b.close;
}

export function renderCandles(chart: IChartApi, series: ISeriesApi<'Candlestick'>, previous: CandlePoint[],
  next: CandlePoint[], followLatest = false, fitOnInitial = true) {
  const scale = chart.timeScale();
  // Lightweight Charts converts date strings in place. Keep the application's candle times stable.
  if (!previous.length) {
    series.setData(next.map((candle) => ({ ...candle })));
    if (fitOnInitial) scale.fitContent();
    return;
  }
  if (previous.some((candle, index) => {
    const replacement = next[index];
    return candle.time !== replacement?.time || ('close' in candle) !== ('close' in replacement);
  })) {
    const visible = scale.getVisibleLogicalRange();
    series.setData(next.map((candle) => ({ ...candle })));
    if (visible) {
      const anchor = Math.max(0, Math.min(Math.floor(visible.from), previous.length - 1));
      const nextAnchor = next.findIndex((candle) => candle.time === previous[anchor].time);
      if (nextAnchor >= 0) {
        const last = previous.length - 1;
        const latestVisible = visible.from <= last && last <= visible.to;
        const appended = (next.at(-1)?.time ?? previous[last].time) > previous[last].time;
        const offset = followLatest && latestVisible && appended ? next.length - previous.length : nextAnchor - anchor;
        scale.setVisibleLogicalRange({ from: visible.from + offset, to: visible.to + offset });
      }
    }
    return;
  }
  next.forEach((candle, index) => {
    if (!previous[index] || !samePrices(previous[index], candle)) series.update({ ...candle }, index < previous.length - 1);
  });
}
