import { useEffect, useState } from 'react';
import { amount, assetLabels, errorText, portfolioRequest, ranges, type Allocation, type Asset, type HistoryPoint,
  type Range } from './portfolioApi';

const colors: Record<Asset, string> = {
  INDIAN_STOCK: '#66eab3', MUTUAL_FUND: '#49bafa', US_STOCK: '#a182ff',
  CRYPTO_SPOT: '#ff988d', COMMODITY_ETF: '#ffca73',
};

const axisDate = new Intl.DateTimeFormat('en-IN', { day: '2-digit', month: 'short', timeZone: 'UTC' });

export function AllocationChart({ allocation }: { allocation: Allocation }) {
  let start = 0;
  const stops = allocation.slices.map(({ asset, percent }, index) => {
    const end = index === allocation.slices.length - 1 ? 100 : start + Number(percent);
    const stop = `${colors[asset]} ${start}% ${end}%`;
    start = end;
    return stop;
  });
  return <section className="pf-panel pf-allocation">
    <h2>Asset allocation {allocation.partial && allocation.slices.length > 0 && <span className="pf-flag">Partial</span>}</h2>
    {!allocation.slices.length ? <p className="pf-empty">No priced holdings to allocate.</p> :
      <div className="pf-allocation-body">
        <div className="pf-donut" style={{ background: `conic-gradient(${stops.join(', ')})` }}>
          <div><strong>{amount(allocation.value, 'INR')}</strong><span>Market value</span></div>
        </div>
        <ul className="pf-legend">
          {allocation.slices.map(({ asset, percent, value }) => <li key={asset} title={amount(value, 'INR')}>
            <span className="pf-swatch" style={{ background: colors[asset] }} aria-hidden="true" />
            <span>{assetLabels[asset]}</span><strong>{Number(percent).toFixed(1).replace(/\.0$/, '')}%</strong>
          </li>)}
        </ul>
      </div>}
  </section>;
}

function Plot({ points }: { points: HistoryPoint[] }) {
  const [selected, setSelected] = useState<number | null>(null);
  const values = points.map((point) => Number(point.equity));
  const times = points.map((point) => Date.parse(point.date));
  const rawLow = Math.min(...values);
  const rawHigh = Math.max(...values);
  const spread = Math.max(rawHigh - rawLow, Math.abs(rawHigh) * .025, 1);
  const power = 10 ** Math.floor(Math.log10(spread / 5));
  const step = ([1, 2, 2.5, 5, 10].find((n) => n * power >= spread / 5) ?? 10) * power;
  const low = Math.floor(rawLow / step) * step;
  const high = Math.max(low + step * 3, Math.ceil(rawHigh / step) * step);
  const grid = Array.from({ length: Math.round((high - low) / step) + 1 }, (_, index) => high - step * index);
  const start = times[0];
  const duration = Math.max(1, times[times.length - 1] - start);
  const xAt = (time: number) => times.length === 1 ? 50 : (time - start) / duration * 100;
  const yAt = (value: number) => (high - value) / (high - low) * 100;
  const coordinates = values.map((value, index) => `${xAt(times[index])},${yAt(value)}`);
  const line = coordinates.join(' ');
  const area = `0,100 ${line} 100,100`;
  const index = Math.min(selected ?? points.length - 1, points.length - 1);
  const activeX = xAt(times[index]);
  const activeY = yAt(values[index]);
  const tickIndices = [...new Set(Array.from({ length: 5 }, (_, i) => Math.round(i * (times.length - 1) / 4)))];
  return <>
    <div className="pf-plot">
      <div className="pf-y-axis" aria-hidden="true">
        {grid.map((value, i) => <span key={value} style={{ top: `${100 * i / (grid.length - 1)}%` }}>
          {amount(value.toFixed(step < 1 ? 2 : 0), 'INR')}
        </span>)}
      </div>
      <div className="pf-plot-body" tabIndex={0} aria-label="Portfolio equity chart. Use the arrow keys to inspect recorded dates."
        onKeyDown={(event) => {
          if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
          event.preventDefault();
          setSelected(Math.min(points.length - 1, Math.max(0, index + (event.key === 'ArrowLeft' ? -1 : 1))));
        }}
        onPointerMove={(event) => {
          const bounds = event.currentTarget.getBoundingClientRect();
          const target = start + (event.clientX - bounds.left) / bounds.width * duration;
          setSelected(times.reduce((best, time, i) => Math.abs(time - target) < Math.abs(times[best] - target) ? i : best, 0));
        }} onPointerLeave={() => setSelected(null)}>
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          <defs><linearGradient id="pf-equity-fill" x2="0" y2="1">
            <stop stopColor="var(--pf-accent)" stopOpacity=".25" />
            <stop offset="1" stopColor="var(--pf-accent)" stopOpacity=".04" />
          </linearGradient></defs>
          {grid.map((v) => <line key={v} x2="100" y1={yAt(v)} y2={yAt(v)} className="pf-gridline" />)}
          {tickIndices.map((i) => <line key={i} x1={xAt(times[i])} x2={xAt(times[i])} y2="100" className="pf-gridline" />)}
          {points.length > 1 && <>
            <polygon points={area} fill="url(#pf-equity-fill)" />
            <polyline points={line} className="pf-chart-line" />
          </>}
          {selected !== null && <line x1={activeX} x2={activeX} y2="100" className="pf-gridline pf-chart-guide" />}
        </svg>
        <span className="pf-chart-marker" style={{ left: `${activeX}%`, top: `${activeY}%` }} aria-hidden="true" />
        <output className="pf-chart-value" style={{ '--point-x': `${activeX}%` } as React.CSSProperties}>
          {amount(points[index].equity, 'INR')}{points[index].partial && ' · Partial'}
          {selected !== null && <span> · {axisDate.format(times[index])}</span>}
        </output>
      </div>
      <div className="pf-x-axis" aria-hidden="true">
        {tickIndices.map((i) => <span key={i} style={{ left: `${xAt(times[i])}%` }}>{axisDate.format(times[i])}</span>)}
      </div>
    </div>
    {points.some((point) => point.partial) && <p className="pf-chart-note">Includes partial valuations.</p>}
  </>;
}

function History({ sessionToken, range }: { sessionToken: string; range: Range }) {
  const [points, setPoints] = useState<HistoryPoint[] | null>(null);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    portfolioRequest<HistoryPoint[]>(sessionToken, `history?range=${range}`, { signal: controller.signal })
      .then(setPoints).catch((failure: unknown) => {
        if (!controller.signal.aborted) setError(errorText(failure));
      });
    return () => controller.abort();
  }, [sessionToken, range, retry]);
  if (error) return <div className="pf-empty" role="alert">{error} <button type="button" onClick={() => {
    setError(''); setRetry((value) => value + 1);
  }}>Retry history</button></div>;
  if (points === null) return <p className="pf-empty" role="status">Loading valuation history…</p>;
  return points.length ? <Plot points={points} /> : <p className="pf-empty">No valuations recorded for this range.</p>;
}

export function ValueChart({ sessionToken, range, selectRange, revision }: {
  sessionToken: string; range: Range; selectRange: (range: Range) => void; revision: number;
}) {
  return <section className="pf-panel pf-history">
    <div className="pf-panel-head"><h2>Portfolio value</h2>
      <div className="pf-range" role="group" aria-label="Valuation range">
        {ranges.map((option) => <button type="button" key={option} aria-pressed={range === option}
          onClick={() => selectRange(option)}>{option}</button>)}
      </div>
    </div>
    <History key={`${range}-${revision}`} sessionToken={sessionToken} range={range} />
  </section>;
}
