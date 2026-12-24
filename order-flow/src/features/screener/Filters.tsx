import { ArrowCounterClockwise, FunnelSimple, X } from '@phosphor-icons/react';
import { Slider } from '@/components/common/Slider';
import { Dropdown } from '@/components/common/Dropdown';
import type { Config, Filters, Metric, Range, Ranges, Update } from './model';

function MetricRange({ metric: { id, label }, range, value, set }: {
  metric: Metric; range?: Range; value?: Filters[string]; set: (value?: Filters[string]) => void;
}) {
  const active = Array.isArray(value);
  const low = Math.floor(range?.min ?? 0);
  const high = Math.ceil(range?.max ?? 0);
  const pair = active ? value : [low, high];
  const min = Math.min(low, pair[0]), max = Math.max(high, pair[1]);
  return <div className="sc-metric">
    <div className="sc-line">
      <label title={label}><input type="checkbox" disabled={!range && !active} checked={active}
        onChange={() => set(active ? undefined : [low, high])} />{label}</label>
      {active && <button aria-label={'Reset ' + label} onClick={() => set()}><ArrowCounterClockwise /></button>}
    </div>
    {range || active ? <>
      <div className="sc-bounds">
        {pair.map((n, i) => <input key={i + '-' + n} aria-label={label + (i ? ' maximum' : ' minimum')}
          type="number" step="any" defaultValue={n} onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }}
          onBlur={e => {
            const v = e.target.valueAsNumber;
            if (!Number.isFinite(v) || (i ? v < pair[0] : v > pair[1])) e.target.value = String(n);
            else if (v !== n) set(i ? [pair[0], v] : [v, pair[1]]);
          }} />)}
      </div>
      <Slider className="sc-slider" labels={[label + ' lower bound', label + ' upper bound']} min={min} max={Math.max(min + 0.01, max)} disabled={min === max}
        step={id === 'volume' ? 1 : 0.01} value={pair} onValueChange={v => set([v[0], v[1]])} />
    </> : <small>Unavailable</small>}
  </div>;
}

export function changeFilter(filters: Filters, key: string, value?: Filters[string]) {
  const next = { ...filters };
  if (value === undefined || value === '') delete next[key];
  else next[key] = value;
  return next;
}

export function FilterPanel({ metrics, ranges, config: { filters, move }, update, close }: {
  metrics: Metric[]; ranges: Ranges; config: Config; update: Update; close: () => void;
}) {
  const set = (id: string, value?: Filters[string]) => update({ filters: changeFilter(filters, id, value) });
  const groups = [...new Set(metrics.map(m => m.group))];
  const unavailable = (group: string) => metrics.filter(m => m.group === group && m.numeric && !ranges[m.id] && !filters[m.id]);
  return <aside className="sc-card sc-filters">
    <header><FunnelSimple size={17} /><strong>Filters</strong><button className="sc-push"
      onClick={() => update({ filters: {}, move: '' })}>Reset All</button><button aria-label="Close filters" onClick={close}><X /></button></header>
    {groups.map(group => <details key={group} open={['Valuation', 'Growth', 'Profitability'].includes(group)}>
      <summary>{group}</summary>
      {metrics.filter(m => m.group === group && (!m.numeric || ranges[m.id] || filters[m.id]) && !['company', 'symbol', 'derivatives'].includes(m.id))
        .sort((a,b) => Number(!!ranges[b.id]) - Number(!!ranges[a.id])).map(m => m.numeric
          ? <MetricRange key={m.id} metric={m} range={ranges[m.id]} value={filters[m.id]} set={value => set(m.id, value)} />
          : <label key={m.id}>{m.label}<Dropdown disabled={!ranges[m.id]} value={String(filters[m.id] ?? '')}
            onChange={e => set(m.id, e.target.value)}><option value="">All</option>
            {ranges[m.id]?.options?.map(x => <option key={x}>{x}</option>)}</Dropdown></label>)}
      {unavailable(group).length > 0 && <details className="sc-unavailable">
        <summary>{unavailable(group).length} unavailable</summary>
        {unavailable(group).map(m => <label key={m.id}><input type="checkbox" disabled />{m.label}</label>)}
      </details>}
      {group === 'Other' && <><label>Session move<Dropdown value={move} onChange={e => update({ move: e.target.value })}>
        <option value="">All</option><option value="up">Gainers</option><option value="down">Losers</option></Dropdown></label>
        <label><input type="checkbox" checked={!!filters.derivatives}
          onChange={e => set('derivatives', e.target.checked ? 'Yes' : undefined)} /> F&amp;O only</label></>}
    </details>)}
  </aside>;
}
