import { ChartBar } from '@phosphor-icons/react';
import { formatSigned, formatValue } from '@/features/market-pulse/marketFormat';
import { movementBreadth } from '@/features/market-pulse/niftyMovementModel';
import type { useNiftyMovement } from '@/features/market-pulse/useNiftyMovement';
import { Panel } from './Panel';

const directions = [
  { key: 'advancing', label: 'Advancing', tone: 'mp-up' },
  { key: 'declining', label: 'Declining', tone: 'mp-down' },
  { key: 'unchanged', label: 'Unchanged', tone: '' },
] as const;

export function MarketBreadth({ movement }: { movement: ReturnType<typeof useNiftyMovement> }) {
  const { stocks, period, loading, closed, scope, range } = movement;
  const interval = range ? range.start + ' – ' + range.end : period;
  const breadth = movementBreadth(stocks);
  return <Panel title="Market Breadth" icon={<ChartBar weight="duotone" />} className="mp-breadth" busy={loading}
    accessory={<div className="mp-insight-accessory">
      <span className="mp-insight-label">{scope.label} · {interval}</span>
      {closed && <span className="mp-insight-status">Market closed</span>}
    </div>}>
    <div className="mp-breadth-body" role="group" aria-label={`${scope.label} ${interval} market breadth`}>
      <dl className="mp-breadth-counts">
        {directions.map(({ key, label, tone }) => <div key={key}>
          <dt>{label}</dt><dd className={tone}>{loading || !breadth.available ? '—' : breadth[key]}</dd>
        </div>)}
      </dl>
      <div className="mp-breadth-bar" aria-hidden="true">
        {!loading && breadth.available > 0 && directions.map(({ key }) => {
          const count = breadth[key];
          const percent = count / breadth.available * 100;
          return count > 0 && <span key={key} data-direction={key} style={{ flexBasis: `${percent}%` }}>
            {percent >= 14 && `${Math.round(percent)}%`}
          </span>;
        })}
      </div>
      <dl className="mp-breadth-metrics">
        <div><dt>A/D ratio</dt><dd>{loading || breadth.ratio === null ? '—' : formatValue(breadth.ratio, 2)}</dd></div>
        <div><dt>Net advances</dt><dd className={breadth.net === null || breadth.net === 0 ? undefined
          : breadth.net > 0 ? 'mp-up' : 'mp-down'}>{loading || breadth.net === null ? '—' : formatSigned(breadth.net, 0)}</dd></div>
      </dl>
      {!loading && breadth.available < breadth.total && <p className="mp-insight-status">
        {breadth.available} of {breadth.total} available
      </p>}
      {!loading && !breadth.total && <p className="mp-insight-status">Constituent data unavailable for {scope.label}.</p>}
    </div>
  </Panel>;
}
