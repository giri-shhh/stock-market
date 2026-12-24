import { useId, type ReactNode } from 'react';
import { formatBasisPoints, formatSigned, formatValue } from '@/features/market-pulse/marketFormat';
import type { ChartPoint } from '@/features/market-pulse/marketTypes';
import { quoteTimestamp, type QuoteStatus } from '@/features/market-pulse/quoteFreshness';
import type { WatchlistRow } from '@/features/market-pulse/watchlistDataService';
import { Panel, PanelFeedback } from './Panel';
import { QuoteFreshness, QuotePanelStatus, type QuoteFreshnessDetails } from './QuoteFreshness';
import { Skeleton } from './Skeleton';

export function ChangeIndicator({ percent, basisPoints, amount, precision = 2, arrows = true,
  period = 'Session', showPlus = true }: {
  amount?: number;
  precision?: number;
  arrows?: boolean;
  period?: 'Session' | '24h' | 'Observation';
  showPlus?: boolean;
} & ({ percent: number | null; basisPoints?: never } | { basisPoints: number | null; percent?: never })) {
  const delta = basisPoints ?? percent ?? amount ?? 0;
  const tone = delta > 0 ? 'up' : delta < 0 ? 'down' : 'flat';
  const formatChange = (value: number, digits = 2) =>
    !showPlus && value > 0 ? formatValue(value, digits) : formatSigned(value, digits);
  const change = basisPoints != null ? formatBasisPoints(basisPoints) : percent != null ? `${formatChange(percent)}%` : null;
  const points = amount === undefined ? null : formatChange(amount, precision);
  if (change === null && points === null) return <span className="mp-change mp-flat" aria-label="Change unavailable">—</span>;
  return (
    <span className={`mp-change mp-${tone}`}>
      <span className="mp-sr-only">{period === 'Observation' ? 'Change from previous observation '
        : period === 'Session' ? 'Session change ' : '24-hour change '}</span>
      {arrows && tone !== 'flat' && <span className="mp-direction" aria-hidden="true">{tone === 'up' ? '▲' : '▼'}</span>}
      {points === null ? change : change === null ? points : `${points} (${change})`}
    </span>
  );
}

export function Sparkline({ points, maxGapMs }: { points: ChartPoint[]; maxGapMs?: number }) {
  const gradient = useId();
  if (points.length < 2) return null;
  const values = points.map(({ value }) => value);
  const min = Math.min(...values);
  const spread = Math.max(...values) - min || 1;
  const direction = Math.sign(values[values.length - 1] - values[0]);
  const positions = points.map(({ timestamp }, index) => maxGapMs === undefined ? index : Date.parse(timestamp));
  const width = positions[positions.length - 1] - positions[0] || 1;
  const segments: { x: string; y: string }[][] = [[]];
  points.forEach(({ value }, index) => {
    if (index > 0 && maxGapMs !== undefined && positions[index] - positions[index - 1] > maxGapMs) segments.push([]);
    const x = 100 * (positions[index] - positions[0]) / width;
    const y = 29 - (value - min) / spread * 25;
    segments[segments.length - 1].push({ x: x.toFixed(2), y: y.toFixed(2) });
  });

  return (
    <svg className={`mp-spark mp-${direction > 0 ? 'up' : direction < 0 ? 'down' : 'flat'}`}
      viewBox="0 0 100 34" preserveAspectRatio="none" aria-hidden="true">
      <defs>
        <linearGradient id={gradient} x2="0" y2="1">
          <stop offset="0%" stopColor="currentColor" stopOpacity=".24" />
          <stop offset="100%" stopColor="currentColor" stopOpacity="0" />
        </linearGradient>
      </defs>
      {segments.map((segment) => {
        const first = segment[0];
        const last = segment[segment.length - 1];
        if (segment.length === 1) return <circle key={first.x} cx={first.x} cy={first.y} r="2" fill="currentColor" />;
        const line = segment.map(({ x, y }) => `${x},${y}`).join(' ');
        return <g key={first.x}>
          <polygon points={`${first.x},34 ${line} ${last.x},34`} fill={`url(#${gradient})`} />
          <polyline points={line} fill="none" stroke="currentColor" strokeWidth="1.55" strokeLinejoin="round"
            strokeLinecap="round" vectorEffect="non-scaling-stroke" />
        </g>;
      })}
    </svg>
  );
}

export function watchlistQuoteTime(row: WatchlistRow) {
  const timestamp = row.quote?.timed ? quoteTimestamp(row.quote.timestamp) : null;
  let status: QuoteStatus = 'Unavailable';
  if (row.quote) {
    if (row.status === 'Closed') status = 'Market closed';
    else if (timestamp !== null && row.status === 'Latest') status = 'Snapshot';
    else if (timestamp !== null && row.status === 'Delayed') status = 'Delayed';
    else status = 'Stale';
  }
  return { status, timestamp };
}

export function WatchlistQuoteTime({ row, session }: { row: WatchlistRow; session?: string | null }) {
  return <QuoteFreshness source="Twelve Data" label={row.label} {...watchlistQuoteTime(row)} session={session} />;
}

export function TwelveDataAttribution() {
  return <small className="mp-watchlist-attribution">Data provided by <a href="https://twelvedata.com">Twelve Data</a></small>;
}

export type QuoteRowData = {
  id: string;
  label: ReactNode;
  freshness: QuoteFreshnessDetails;
  value?: string;
  unitLabel?: string;
  change?: ReactNode;
  loading?: boolean;
  animatePrice?: boolean;
};

export function QuoteRow({ label, freshness, value, unitLabel, change, loading, animatePrice, showStatus = true, selection }:
  Omit<QuoteRowData, 'id'> & { showStatus?: boolean; selection?: { active: boolean; select: () => void } }) {
  return (
    <li className="mp-quote-row" aria-busy={loading || undefined}>
      <span className="mp-quote-label">{showStatus && <QuoteFreshness {...freshness} />}
        {selection ? <button type="button" className="mp-overview-instrument" aria-label={freshness.label}
          aria-pressed={selection.active} onClick={selection.select}>{label}</button> : <span>{label}</span>}
      </span>
      {loading ? <span className="mp-quote-value mp-quote-placeholder"><Skeleton width="min(7ch, 19cqw)" /></span> : value !== undefined && (
        <span className="mp-quote-value">
          <span key={animatePrice ? value : undefined} className={animatePrice ? 'mp-quote-price-animation' : undefined}>{value}</span>
          {unitLabel && <span className="mp-sr-only">{unitLabel}</span>}
        </span>
      )}
      {loading ? <span className="mp-change mp-quote-placeholder">
        <Skeleton width="min(12ch, 38cqw)" height=".45em" />
      </span> : change}
    </li>
  );
}

export interface QuoteSelection { id: string; select: (id: string) => void }

export function QuotePanel({ title, icon, rows, className = '', footer, message, retry, selection }: {
  title: string;
  icon: ReactNode;
  rows: QuoteRowData[];
  className?: string;
  footer?: ReactNode;
  message?: string;
  retry?: () => void;
  selection?: QuoteSelection;
}) {
  const feedback = (!rows.length || message) && <PanelFeedback retry={retry}>{message ?? 'No quotes available.'}</PanelFeedback>;
  const hasValues = rows.some(({ value }) => value !== undefined && value !== '—');
  return (
    <Panel title={title} interactiveIcon icon={<QuotePanelStatus icon={icon} title={title} quotes={rows.filter(({ freshness }) => freshness.label)} />}
      scrollable className={`mp-quotes ${className}`} busy={rows.some((row) => row.loading)}>
      {!hasValues && feedback}
      {rows.length > 0 && <ul className="mp-quote-list">
        {rows.map(({ id, ...row }) => <QuoteRow key={id} {...row} showStatus={false}
          selection={selection && { active: id === selection.id, select: () => selection.select(id) }} />)}
      </ul>}
      {hasValues && feedback}
      {footer}
    </Panel>
  );
}
