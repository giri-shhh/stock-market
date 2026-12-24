import { Component, lazy, Suspense, useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { ArrowCounterClockwise, BookmarkSimple, ChartBar, Cube, DownloadSimple, FunnelSimple, Table, X } from '@phosphor-icons/react';
import { Dropdown } from '@/components/common/Dropdown';
import { useMediaQuery } from '@/hooks/useMediaQuery';
import { usePortfolioSession } from '../portfolio/PortfolioUnlock';
import { MarketChat } from './MarketChat';
import { useMarketResource } from './indexDataService';
import { FilterPanel, changeFilter } from '../screener/Filters';
import { Results } from '../screener/Results';
import { Saved } from '../screener/Saved';
import { Insight } from '../screener/Insight';
import { api, defaults, read, request, useResults, type Config, type Metric, type Update } from '../screener/model';
import '@/styles/market-screener.css';

class PlotLoadError extends Error {}
const Scatter = lazy(async () => {
  try {
    return await import('../screener/StockScatter3D');
  } catch (cause) {
    throw new PlotLoadError('Could not load the 3D chart module', { cause });
  }
});
class PlotBoundary extends Component<{ children: ReactNode; fail: (error: Error) => void }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(error: Error) { this.props.fail(error); }
  render() { return this.state.failed ? null : this.props.children; }
}

function initialPlot() {
  try { return typeof WebGL2RenderingContext !== 'undefined' && localStorage.getItem('mp.screener.mode') !== 'table'; }
  catch { return false; }
}
const listKey = 'mp.indian-watchlist';
function watchlist(): string[] {
  try {
    const ids = JSON.parse(localStorage.getItem(listKey) ?? '[]');
    return Array.isArray(ids) ? ids.filter(id => typeof id === 'string') : [];
  } catch { return []; }
}
export function ScreenerPage() {
  useEffect(() => {
    const previous = document.title;
    document.title = 'Screener | Market Pulse';
    return () => { document.title = previous; };
  }, []);
  const narrow = useMediaQuery('(max-width: 1160px)');
  const [config, setConfig] = useState<Config>(() => ({ ...defaults, plot: initialPlot() }));
  const update: Update = patch => setConfig(old => ({ ...old, ...patch }));
  const { plot, universe, panels, filters, mapping, selection } = config;
  function changeView(plot: boolean) {
    update({ plot });
    notify('');
    try { localStorage.setItem('mp.screener.mode', plot ? 'plot' : 'table'); } catch { /* In-memory preference. */ }
  }
  const [loadFailed, setLoadFailed] = useState(false);
  const [notice, notify] = useState('');
  const [drawer, showDrawer] = useState('');
  const [dialog, show] = useState<'store' | 'portfolio'>();
  const [focus, focusOn] = useState<{ id: string }>();
  const [watched, watch] = useState(watchlist);
  const [portfolio, setPortfolio] = useState<string[]>();
  const session = usePortfolioSession();
  const token = session.token;
  if (!token && portfolio) setPortfolio(undefined);
  const holdings = token ? portfolio : undefined;
  const setMembers = useCallback((ids: string[]) => {
    if (!token) return;
    setPortfolio(ids);
    setConfig(old => ({ ...old, universe: 'PORTFOLIO' }));
    show(undefined);
  }, [token]);
  const catalog = useMarketResource('metrics', read<Metric[]>);
  const universes = useMarketResource('universes', read<Record<string,string>>);
  const metrics = catalog.value ?? [];
  const members = universe === 'PORTFOLIO' ? holdings : universe === 'WATCHLIST' ? watched : [];
  const body = members ? request(config, members) : null;
  const { page, pending, failed, retry } = useResults(body);
  const rows = page?.rows ?? [];
  const ranges = page?.ranges;
  const selected = selection === undefined ? rows[0] : rows.find(row => row.id === selection);
  const active = Object.keys(filters).length + Number(!!config.move);
  const fallback = useCallback((error?: Error) => {
    setConfig(old => ({ ...old, plot: false }));
    if (error instanceof PlotLoadError) {
      // React.lazy caches a rejected import for the life of this page.
      setLoadFailed(true);
      notify('The 3D chart failed to load. Reload this page to retry.');
    } else {
      notify('3D unavailable. Showing the table.');
    }
  }, []);
  const actual = useMemo(() => {
    if (!ranges || !Object.keys(ranges).length || mapping !== defaults.mapping) return mapping;
    const next = { ...mapping };
    for (const key of ['x','y','z'] as const) {
      if (!ranges[next[key]]) next[key] = ['rsi','changePct','price','marketCap','volume','month','relative']
        .find(k => !!ranges[k] && ![next.x,next.y,next.z].includes(k)) ?? next[key];
    }
    return next.x === mapping.x && next.y === mapping.y && next.z === mapping.z ? mapping : next;
  }, [mapping, ranges]);
  const toggle = (key: keyof typeof panels) => {
    if (narrow) showDrawer(drawer === key ? '' : key);
    else update({ panels: { ...panels, [key]: !panels[key] } });
  };
  const left = narrow ? drawer === 'filters' : panels.filters;
  const right = narrow ? drawer === 'insight' : panels.insight;
  const select = (id: string | null) => {
    update({ selection: id, panels: { ...panels, insight: id ? true : panels.insight } });
    if (narrow && id) showDrawer('insight');
  };
  async function download() {
    if (!body) return;
    try {
      const response = await fetch(api + 'export', { method: 'POST', body, headers: { 'Content-Type': 'application/json' } });
      if (!response.ok) throw new Error();
      const link = document.createElement('a');
      link.href = URL.createObjectURL(await response.blob());
      link.download = 'market-pulse.csv';
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    } catch { notify('Could not export the current results.'); }
  }
  const latest = Math.max(0, ...rows.map(row => row.timestamp ?? 0));
  return <><main className="mp-app mp-screener" aria-label="Screener" onKeyDown={e => {
    if (e.key === 'Escape') showDrawer('');
  }}>
    <div className="sc-toolbar tw:flex tw:items-center tw:flex-wrap">
      <h1><FunnelSimple weight="bold" size={24} />Stock Screener</h1>
      <div className="sc-switch">
        <button aria-pressed={!plot} onClick={() => changeView(false)}><Table size={17} />Table</button>
        <button aria-pressed={plot} onClick={() => {
          changeView(true);
          if (loadFailed) window.location.reload();
        }}><Cube size={17} />{loadFailed ? 'Reload 3D View' : '3D View'}</button>
      </div>
      <Dropdown className="sc-push" aria-label="Stock universe" value={universe} onChange={e => {
        if (e.target.value === 'PORTFOLIO' && !holdings) show('portfolio');
        else update({ universe: e.target.value });
      }}>{Object.entries(universes.value ?? { NSE: 'NSE All Stocks' }).map(([key,label]) =>
        <option key={key} value={key}>{label}</option>)}</Dropdown>
      <button onClick={() => show('store')} title="Save or load screens"><BookmarkSimple size={17} />Save Screen</button>
      <button onClick={download} disabled={!rows.length || pending}><DownloadSimple size={17} />Export</button>
      <button aria-pressed={left} onClick={() => toggle('filters')}><FunnelSimple size={17} />Filters {active || ''}</button>
      <button title="Stock insight" aria-pressed={right} onClick={() => toggle('insight')}><ChartBar size={18} /></button>
      <button title="Reset configuration" onClick={() => { setConfig({ ...defaults }); changeView(true); focusOn(undefined); notify(''); }}>
        <ArrowCounterClockwise size={17} /></button>
    </div>
    {(active > 0 || notice || failed || catalog.failed || universes.failed || !body) && <div className="sc-chips">
      {Object.entries(filters).map(([k,v]) => <button key={k} onClick={() => update({ filters: changeFilter(filters,k) })}>
        {metrics.find(m => m.id === k)?.label ?? k} {typeof v === 'string' ? v : v.join(' – ')}<X /></button>)}
      {config.move && <button onClick={() => update({ move: '' })}>{config.move === 'up' ? 'Gainers' : 'Losers'}<X /></button>}
      {notice && <button onClick={() => notify('')}>{notice} <X /></button>}
      {!body && <button onClick={() => show('portfolio')}>Unlock portfolio</button>}
      {(failed || catalog.failed || universes.failed) && <button role="alert" onClick={() => {
        retry(); if (catalog.failed) catalog.retry(); if (universes.failed) universes.retry();
      }}>Screener data unavailable · Retry</button>}
    </div>}
    <div className="sc-work" data-plot={plot} style={{
      gridTemplateColumns: (left && !narrow ? 'clamp(205px,13vw,230px) ' : '') + 'minmax(0,1fr)' + (right && !narrow ? ' clamp(315px,20vw,380px)' : ''),
      gridTemplateRows: plot ? 'minmax(0,' + (config.height || 66) + 'fr) minmax(0,' + (100 - (config.height || 66)) + 'fr)' : 'minmax(0,1fr)',
    }}>
      {narrow && drawer && <button className="sc-backdrop" aria-label="Dismiss drawer" onClick={() => showDrawer('')} />}
      {left && <FilterPanel {...{ config, update, metrics }} ranges={ranges ?? {}} close={() => toggle('filters')} />}
      {plot && <PlotBoundary fail={fallback}><Suspense fallback={<div className="sc-card">Loading visualization…</div>}>
        <Scatter {...{ rows, metrics, select, focus, fallback }} selected={selected?.id} mapping={actual}
          ranges={ranges ?? {}} update={mapping => update({ mapping })} />
      </Suspense></PlotBoundary>}
      {right && <Insight row={selected} close={() => toggle('insight')} range={config.range} setRange={range => update({ range })}
        watched={!!selected && watched.includes(selected.id)} toggle={() => {
          if (!selected) return;
          const ids = watched.includes(selected.id) ? watched.filter(id => id !== selected.id) : [...watched, selected.id];
          watch(ids);
          try { localStorage.setItem(listKey, JSON.stringify(ids)); } catch { notify('Watchlist is available for this visit only.'); }
        }} />}
      <div className="sc-bottom">
        {plot && <div className="sc-resize" role="separator" aria-label="Resize chart" onPointerDown={e => e.currentTarget.setPointerCapture(e.pointerId)}
          onPointerMove={e => {
            if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
            const { top, height } = e.currentTarget.parentElement!.parentElement!.getBoundingClientRect();
            update({ height: Math.max(35,Math.min(83,100*(e.clientY-top)/height)) });
          }} />}
        <Results {...{ config, update, rows, pending }} selected={selected?.id} select={row => {
          select(row.id); focusOn({ id: row.id });
        }} />
        <div className="sc-foot">{latest > 0 && 'Updated ' + new Date(latest).toLocaleString('en-IN')}
          {rows.some(r => r.stale) && ' · Includes stale quotes'}
          {actual !== mapping && plot && ' · Using available axes where defaults lack data'}
          {plot && ' · Drag to orbit · Scroll to zoom · Right drag to pan'}</div>
      </div>
    </div>
    {dialog && <Saved mode={dialog} config={{ ...config, mapping: actual }} {...{ session, setMembers }}
      close={() => show(undefined)} restore={saved => {
        setConfig(saved); show(saved.universe === 'PORTFOLIO' && !holdings ? 'portfolio' : undefined);
      }} />}
  </main><MarketChat /></>;
}
