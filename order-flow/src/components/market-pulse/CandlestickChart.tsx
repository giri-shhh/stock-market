import { useState } from 'react';
import type { BrentCandle } from '@/features/market-pulse/brentDataService';
import { clock, eventDate, formatValue } from '@/features/market-pulse/marketFormat';

const pageSize = 180;
const width = 900;
const height = 240;
const chartTime = (timestamp: string) => `${eventDate.format(Date.parse(timestamp))} ${clock.format(Date.parse(timestamp))} IST`;

type Candle = Pick<BrentCandle, 'timestamp' | 'open' | 'high' | 'low' | 'close' | 'volume' | 'complete'>;
export interface ChartReference { label: string; value?: number | null; color?: string }
export interface ChartOverlay { label: string; values: (number | null)[]; color: string }

export function CandlestickChart({ candles, label, references = [], overlays = [], volumePane = false }: {
  candles: Candle[]; label: string; references?: ChartReference[]; overlays?: ChartOverlay[]; volumePane?: boolean;
}) {
  const [offset, setOffset] = useState(0);
  const [focused, setFocused] = useState<number>();
  const end = Math.max(1, candles.length - offset);
  const visible = candles.slice(Math.max(0, end - pageSize), end);
  const activeIndex = focused === undefined ? undefined : Math.min(focused, visible.length - 1);
  const active = activeIndex === undefined ? undefined : visible[activeIndex];
  const guides = offset === 0 ? references : references.filter(({ label }) => label !== 'Current price');
  const referenceValues = guides.flatMap(({ value }) => value == null ? [] : [value]);
  const first = Math.max(0, end - pageSize);
  const overlayValues = overlays.flatMap(({ values }) => values.slice(first, end).filter((value) => value !== null));
  const rawLow = Math.min(...visible.map(({ low }) => low), ...referenceValues, ...overlayValues);
  const rawHigh = Math.max(...visible.map(({ high }) => high), ...referenceValues, ...overlayValues);
  const margin = Math.max((rawHigh - rawLow) * 0.08, 0.02);
  const high = rawHigh + margin;
  const low = rawLow - margin;
  const step = width / visible.length;
  const bodyWidth = Math.min(24, step * 0.65);
  const x = (index: number) => (index + 0.5) * step;
  const y = (value: number) => height * (high - value) / (high - low);
  const maxVolume = Math.max(0, ...visible.map(({ volume }) => volume ?? 0));
  const ticks = Array.from({ length: 5 }, (_, index) => high - (high - low) * index / 4);

  return <>
    <div className="mp-brent-chart">
      <div className="mp-chart-y" aria-hidden="true">
        {ticks.map((value, index) => <span key={value} style={{ top: `${index * 25}%` }}>{formatValue(value, 2)}</span>)}
      </div>
      <div className="mp-chart-plot mp-brent-plot" role="group" tabIndex={0}
        aria-label={label + " candlestick chart. Use arrow keys to inspect open, high, low and close."}
        onFocus={() => setFocused((previous) => previous ?? visible.length - 1)} onBlur={() => setFocused(undefined)}
        onPointerLeave={() => setFocused(undefined)}
        onPointerMove={(event) => {
          const bounds = event.currentTarget.getBoundingClientRect();
          const index = Math.floor((event.clientX - bounds.left) / bounds.width * visible.length);
          setFocused(Math.max(0, Math.min(index, visible.length - 1)));
        }}
        onKeyDown={(event) => {
          const index = activeIndex ?? visible.length - 1;
          if (event.key === 'ArrowLeft') setFocused(Math.max(0, index - 1));
          else if (event.key === 'ArrowRight') setFocused(Math.min(visible.length - 1, index + 1));
          else if (event.key === 'Home') setFocused(0);
          else if (event.key === 'End') setFocused(visible.length - 1);
          else return;
          event.preventDefault();
        }}>
        <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" aria-hidden="true">
          {ticks.map((value) => <line key={value} className="mp-chart-grid" x1={0} x2={width} y1={y(value)} y2={y(value)} />)}
          {!volumePane && maxVolume > 0 && visible.map(({ timestamp, volume, open, close }, index) => {
            const bar = (volume ?? 0) / maxVolume * height * 0.2;
            return <rect key={timestamp} className={close >= open ? 'mp-up' : 'mp-down'} fill="currentColor"
              opacity=".22" x={x(index) - bodyWidth / 2} width={bodyWidth} y={height - bar} height={bar} />;
          })}
          {guides.map(({ label, value, color }) => value != null &&
            <line key={label} className={`mp-brent-reference${label === 'Current price' ? ' mp-brent-current' : ''}`}
              style={{ stroke: color }} x1={0} x2={width} y1={y(value)} y2={y(value)} />)}
          {visible.map(({ timestamp, open, high, low, close, complete }, index) => <g key={timestamp}
            className={close === open ? 'mp-flat' : close > open ? 'mp-up' : 'mp-down'} opacity={complete ? 1 : 0.55}>
            <line x1={x(index)} x2={x(index)} y1={y(high)} y2={y(low)} stroke="currentColor" vectorEffect="non-scaling-stroke" />
            <rect x={x(index) - bodyWidth / 2} y={y(Math.max(open, close))}
              width={bodyWidth} height={Math.max(1, Math.abs(y(open) - y(close)))} fill="currentColor" />
          </g>)}
          {overlays.map(({ label, values, color }) => <polyline key={label} fill="none" stroke={color}
            strokeWidth="1.5" vectorEffect="non-scaling-stroke" points={values.slice(first, end)
              .flatMap((value, index) => value === null ? [] : [x(index) + ',' + y(value)]).join(' ')} />)}
        </svg>
        {guides.map(({ label, value, color }) => value != null && <span key={label} className="mp-brent-reference-label"
          aria-label={label} style={{ color, top: `${y(value) / height * 100}%` }}>{formatValue(value, 2)}</span>)}
        {active && activeIndex !== undefined && <>
          <span className="mp-chart-cursor" style={{ left: `${x(activeIndex) / width * 100}%` }} />
          <div role="status" className={`mp-chart-tooltip${x(activeIndex) > width / 2 ? ' mp-chart-tooltip-left' : ''}`}
            style={{ left: `${x(activeIndex) / width * 100}%` }}>
            <time dateTime={active.timestamp}>{chartTime(active.timestamp)}</time>
            <span>Open {formatValue(active.open, 2)} · High {formatValue(active.high, 2)}</span>
            <span>Low {formatValue(active.low, 2)} · Close {formatValue(active.close, 2)}</span>
            {active.volume != null && <span>Volume {formatValue(active.volume, 0)}</span>}
            {!active.complete && <span>In progress</span>}
          </div>
        </>}
      </div>
      {volumePane && maxVolume > 0 && <>
        <span className="mp-volume-label">Volume</span>
        <svg className="mp-volume-pane" viewBox={`0 0 ${width} 50`} preserveAspectRatio="none" aria-hidden="true">
          {visible.map(({ timestamp, volume, open, close }, index) => {
            const bar = (volume ?? 0) / maxVolume * 49;
            return <rect key={timestamp} className={close >= open ? 'mp-up' : 'mp-down'} fill="currentColor"
              opacity=".73" x={x(index) - bodyWidth / 2} width={bodyWidth} y={50 - bar} height={bar} />;
          })}
        </svg>
      </>}
      <div className="mp-brent-chart-dates">
        <span>{chartTime(visible[0].timestamp)}</span>
        {visible.length > 1 && <span>{chartTime(visible[visible.length - 1].timestamp)}</span>}
      </div>
    </div>
    {candles.length > pageSize && <div className="mp-brent-pages">
      <button type="button" className="mp-calendar-button" disabled={end <= pageSize} onClick={() => {
        setFocused(undefined);
        setOffset((current) => Math.min(candles.length - 1, current + pageSize));
      }}>Earlier</button>
      <button type="button" className="mp-calendar-button" disabled={offset === 0} onClick={() => {
        setFocused(undefined);
        setOffset((current) => Math.max(0, current - pageSize));
      }}>Later</button>
    </div>}
  </>;
}

