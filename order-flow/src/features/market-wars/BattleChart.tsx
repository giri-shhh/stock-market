import { memo, useEffect, useRef } from 'react';
import { createSeriesMarkers } from 'lightweight-charts';
import type { SeriesMarker, Time, UTCTimestamp } from 'lightweight-charts';
import { createTradingViewChart, renderCandles, tradingViewNotice } from '@/features/market-pulse/tradingViewChart';
import type { ChartCandle } from '@/features/market-pulse/tradingViewDataService';
import { ChartLineUp } from '@phosphor-icons/react';
import { moveLabel, priceLabel, secondLabel, signedPoints, timestampToMinute } from './battleFeed';
import type { BattleCandle, BattleEvent, BattleHit } from './battleFeed';

const chartTime = (start: number) => (start / 1_000) as UTCTimestamp;

export const BattleChart = memo(function BattleChart({ candles, hits, selected, loading }: {
  candles: BattleCandle[];
  hits: BattleHit[];
  selected: BattleEvent | undefined;
  loading: boolean;
}) {
  const host = useRef<HTMLDivElement>(null);
  const previous = useRef<ChartCandle[]>([]);
  const chartRef = useRef<ReturnType<typeof createTradingViewChart> & { markers: ReturnType<typeof createSeriesMarkers<Time>> }>(null);
  const selectedMinute = selected ? timestampToMinute(selected.timestamp) : undefined;
  const selectedAvailable = selectedMinute !== undefined && candles.some(({ start }) => start === selectedMinute);

  useEffect(() => {
    if (!host.current) return;
    const instance = createTradingViewChart(host.current, false, true);
    instance.applyColors();
    instance.chart.applyOptions({ timeScale: { rightOffset: 4, maxBarSpacing: 46 }, rightPriceScale: { minimumWidth: 64 } });
    instance.series.applyOptions({ lastValueVisible: true, priceLineColor: '#7a9bb1' });
    chartRef.current = { ...instance, markers: createSeriesMarkers(instance.series) };
    return () => {
      instance.chart.remove();
      chartRef.current = null;
      previous.current = [];
    };
  }, []);

  useEffect(() => {
    const instance = chartRef.current;
    if (!instance) return;
    const next = candles.map(({ start, open, high, low, close }) => ({ time: chartTime(start), open, high, low, close }));
    renderCandles(instance.chart, instance.series, previous.current, next, true);
    previous.current = next;
  }, [candles]);

  useEffect(() => {
    const instance = chartRef.current;
    if (!instance) return;
    const starts = new Set(candles.map(({ start }) => start));
    const markers: SeriesMarker<Time>[] = hits.filter(({ minute }) => starts.has(minute))
      .map((hit) => ({
        time: chartTime(hit.minute), position: hit.side === 'BULL' ? 'belowBar' : 'aboveBar',
        color: hit.side === 'BULL' ? '#51fcb3' : '#ff667b', shape: hit.side === 'BULL' ? 'arrowUp' : 'arrowDown',
        size: hit.combo ? 1.15 : 0.8, text: hit.combo ? (hit.count > 1 ? '×' + hit.count : 'Combo') : undefined,
      }));
    if (selectedMinute !== undefined && starts.has(selectedMinute)) {
      markers.push({ time: chartTime(selectedMinute), position: 'inBar', shape: 'circle', size: 1.55, color: '#fdd78d' });
    }
    instance.markers.setMarkers(markers.sort((a, b) => Number(a.time) - Number(b.time)));
  }, [candles, hits, selectedMinute]);

  useEffect(() => {
    if (!selected || selected.price === null || selectedMinute === undefined || !selectedAvailable) return;
    const instance = chartRef.current;
    if (!instance) return;
    const scale = instance.chart.timeScale();
    const index = previous.current.findIndex((point) => point.time === chartTime(selectedMinute));
    if (index < 0) return;
    const range = scale.getVisibleLogicalRange();
    if (range && (index < range.from || index > range.to)) {
      const half = (range.to - range.from) / 2;
      scale.setVisibleLogicalRange({ from: index - half, to: index + half });
    }
    instance.chart.setCrosshairPosition(selected.price, chartTime(selectedMinute), instance.series);
    return () => instance.chart.clearCrosshairPosition();
  }, [selected, selectedMinute, selectedAvailable]);

  return <section className="mw-panel mw-chart" aria-label="NIFTY 50 intraday chart">
    <header className="mw-panel-heading">
      <h2><ChartLineUp aria-hidden="true" /> NIFTY 50 <span>Intraday</span></h2>
      <span className="mw-chart-interval">1 MIN <span>·</span> IST</span>
    </header>
    <div className="mw-chart-stage">
      <div ref={host} className="mw-chart-host" aria-label="NIFTY 50 one-minute candlesticks. Heavy hits and combos are marked with arrows." />
      {!candles.length && <p className="mw-chart-empty">{loading ? 'Loading intraday candles…' : 'No candles for this session yet'}</p>}
    </div>
    <footer className="mw-chart-footer">
      {selected && selected.delta !== null
        ? <output aria-live="polite"><strong>{secondLabel(selected.timestamp)} IST</strong>
          <span>{moveLabel(selected)}</span><span>{priceLabel(selected.price)}</span>
          <strong className={selected.delta > 0 ? 'mw-positive' : 'mw-negative'}>{signedPoints(selected.delta)} pts</strong>
        </output> : <span>{tradingViewNotice}</span>}
    </footer>
  </section>;
});
