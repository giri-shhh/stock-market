import { Dropdown } from '@/components/common/Dropdown';
import { ChartBar } from '@phosphor-icons/react';
import { useId, useMemo, useState } from 'react';
import { useBox } from '@/features/market-flow/useBox';
import { sessionDateLabel } from '@/features/market-pulse/marketFormat';
import { groupMovementStocks, metricSource, movementClassifications, movementGroupModes, useMovementCompanyData,
  type MetricMode, type MetricSource, type MovementGroupMode } from '@/features/market-pulse/niftyMovementGrouping';
import { movementLayout, movementPalette, movementPeriods } from '@/features/market-pulse/niftyMovementModel';
import type { useNiftyMovement } from '@/features/market-pulse/useNiftyMovement';
import { useRememberedChoice } from '@/lib/remembered';
import { GroupedMovement } from './GroupedMovement';
import { MovementRangeSlider } from './MovementRangeSlider';
import { MovementSelection } from './MovementSelection';
import { movementBounds, MovementTile } from './MovementTile';
import { Panel, PanelFeedback } from './Panel';
import { Skeleton } from './Skeleton';

const unavailable = {
  Growth: 'No comparable revenue quarters',
  'Strong Fundamentals': 'No ROE and P/E coverage',
  'Strong Earnings': 'No comparable earnings quarters',
  'Dividend Yield': 'No dividend yields supplied by Upstox',
} satisfies Record<MetricMode, string>;

export function NiftyMovement({ movement }: { movement: ReturnType<typeof useNiftyMovement> }) {
  const { period, selectPeriod, closed, retryRoster, rosterFailed, buckets, range } = movement;
  const historical = range !== undefined;
  const { stocks, loading, scope } = movement;
  const message = historical && !rosterFailed ? movement.rangeMessage : movement.message;
  const retry = historical && !rosterFailed ? movement.rangeRetry : movement.retry;
  const [mode, setMode] = useRememberedChoice('marketPulse:niftyMovementGrouping:v1', movementGroupModes, 'Ungrouped');
  const source = metricSource(mode);
  const [requested, setRequested] = useState<ReadonlySet<MetricSource>>(() => new Set(source ? [source] : []));
  const request = (kind: MetricSource) => setRequested((current) => current.has(kind) ? current : new Set([...current, kind]));
  const { ratios, reports, hasStockIds } = useMovementCompanyData(stocks, requested);
  const classifications = useMemo(() => ({
    Growth: movementClassifications('Growth', ratios.value, reports.value),
    'Strong Fundamentals': movementClassifications('Strong Fundamentals', ratios.value, reports.value),
    'Strong Earnings': movementClassifications('Strong Earnings', ratios.value, reports.value),
    'Dividend Yield': movementClassifications('Dividend Yield', ratios.value, reports.value),
  }), [ratios.value, reports.value]);
  const resource = source === 'financials' ? reports : ratios;
  const grouping = mode === 'Ungrouped' || mode === 'Sector' ? undefined : classifications[mode];
  const groups = useMemo(() => mode === 'Ungrouped' ? [] : groupMovementStocks(stocks, mode, grouping?.groups),
    [stocks, mode, grouping]);
  const groupingPending = Boolean(source && resource.loading && !resource.value);
  const selectId = useId();
  function inspectCoverage() {
    request('fundamentals');
    if (ratios.failed || ratios.value?.rows.size === 0) ratios.retry();
    if (reports.failed || reports.value?.rows.size === 0) reports.retry();
  }
  function reason(option: MovementGroupMode) {
    if (option === 'Ungrouped' || option === 'Sector') return undefined;
    if (stocks.length > 0 && !hasStockIds) return 'No company listings available';
    const data = metricSource(option) === 'financials' ? reports : ratios;
    if (classifications[option].groups.size) return undefined;
    if (data.failed) return 'Company data request failed';
    if (data.value) return data.value.rows.size === 0
      ? 'Company data could not be loaded' : unavailable[option];
    if (option === 'Dividend Yield' && option !== mode) return 'Checking data availability';
    return undefined;
  }

  const groupReason = reason(mode);
  const [plotRef, size] = useBox<HTMLDivElement>();
  const width = size.width || 960;
  const rowScale = width < 550 ? 0.55 : width < 900 ? 1.65 : 2.8;
  const tiles = useMemo(() => mode === 'Ungrouped' ? movementLayout(stocks, rowScale) : [], [mode, stocks, rowScale]);
  const frame = tiles.length ? movementBounds(tiles.flatMap((tile) => tile.points)) : undefined;
  const label = historical ? `${range.start} to ${range.end} constituent returns` : `${period} constituent returns`;
  const empty = <PanelFeedback retry={scope.constituents ? retryRoster : undefined}>
    {rosterFailed ? message : `Constituent data unavailable for ${scope.label}.`}
  </PanelFeedback>;
  const dates = grouping?.dates ?? [];
  const firstDate = dates[0];
  const lastDate = dates.at(-1);
  const snapshot = firstDate && lastDate && <span>Latest company metrics · snapshot{' '}
    <time dateTime={firstDate}>{sessionDateLabel(firstDate)}</time>
    {lastDate !== firstDate && <> to <time dateTime={lastDate}>{sessionDateLabel(lastDate)}</time></>}
  </span>;

  return <Panel title={`${scope.label} Movement`} icon={<ChartBar weight="duotone" />} className="mp-movement" busy={loading || groupingPending}
    accessory={<div className="mp-movement-controls">
      <label htmlFor={selectId} className="mp-nifty-control mp-movement-grouping">
        <span>Group by:</span>
        <Dropdown id={selectId} aria-label="Group by" value={mode} onFocus={inspectCoverage} onChange={(event) => {
          const next = event.target.value as MovementGroupMode;
          if (!movementGroupModes.includes(next) || reason(next)) return;
          const kind = metricSource(next);
          if (kind) request(kind);
          setMode(next);
        }}>
          {movementGroupModes.map((option) => {
            const why = reason(option);
            return <option key={option} value={option} disabled={option !== mode && Boolean(why)}>
              {option}{why && option !== mode ? ` (${why})` : ''}
            </option>;
          })}
        </Dropdown>
      </label>
      <div className="mp-ranges" role="group" aria-label="Movement period">
        {movementPeriods.map((value) => <button key={value} type="button" disabled={!scope.history && value !== '1D'} aria-pressed={period === value}
          onClick={() => selectPeriod(value)}>{value}</button>)}
      </div>
    </div>}>
    <div className="mp-movement-chart">
      <MovementSelection key={mode} stocks={loading || groupingPending ? [] : stocks} range={range}
        history={movement.history} closed={closed}>
        {mode === 'Ungrouped' ? <div className="mp-movement-plot" ref={plotRef} role="group" aria-label={label}>
          {loading ? <Skeleton width="100%" height="100%" /> : frame ? (
            tiles.map((tile) => <MovementTile key={tile.stock.id} tile={tile} frame={frame} width={width}
              period={period} historical={historical} />)
          ) : empty}
        </div> : <GroupedMovement key={mode} label={label} groups={groupingPending ? [] : groups} stocks={stocks} sortByChange={mode === 'Sector'}
          period={period} historical={historical} feedback={groupingPending ? <div role="status">Loading company metrics…</div>
            : loading ? <Skeleton width="100%" height="100%" /> : !stocks.length ? empty : undefined} />}
      </MovementSelection>
    </div>
    {!scope.history ? <div className="mp-movement-calendar">Historical returns unavailable for {scope.label}.</div>
      : buckets.length > 0 ? <MovementRangeSlider key={period} buckets={buckets} range={range}
      onCommit={movement.commitRange} onReset={movement.backToLatest} />
      : <div className="mp-movement-calendar">
        {movement.calendarLoading ? 'Loading trading dates…' : <PanelFeedback retry={movement.retryCalendar}>
          {movement.calendarFailed ? 'Could not load trading dates.' : 'No historical sessions available.'}
        </PanelFeedback>}
      </div>}
    <div className="mp-movement-footer">
      <div className="mp-movement-legend" role="img" aria-label="Heatmap scale from strongest loss through unchanged to strongest gain">
        <span aria-hidden="true">Loss</span>
        <span className="mp-movement-swatches" aria-hidden="true">
          {movementPalette.map((color) => <i key={color} style={{ backgroundColor: color }} />)}
        </span>
        <span aria-hidden="true">Gain</span>
      </div>
      <div className="mp-movement-status">
        {stocks.length > 0 && mode === 'Sector' && historical && <span>Current sector roster</span>}
        {snapshot}
        {groupReason && grouping && <PanelFeedback retry={grouping.failures || resource.failed ? resource.retry : undefined}>
          {groupReason}
        </PanelFeedback>}
        {!loading && stocks.length > 0 && message && <PanelFeedback retry={retry}>{message}</PanelFeedback>}
        {!historical && closed && <span>Market closed</span>}
      </div>
    </div>
  </Panel>;
}
