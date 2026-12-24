import { Dropdown } from '@/components/common/Dropdown';
import { useEffect, useRef, useState } from 'react';
import { ArrowsIn, ArrowsOut, ArrowsClockwise, Columns, DotsThree, FunnelSimple, MagnifyingGlass } from '@phosphor-icons/react';
import { useRemembered } from '@/lib/remembered';
import { useUsPrices } from './usMarket';
import { closed, UsMarketCards, type Clock } from './UsMarketHeader';
import { AdvancedFilters, ColumnPicker, initial, parseColumns, parseFilters, Sheet, type Filters } from './UsStockControls';
import { columns, overlay, scans, unavailable, unsupported, type Field } from './usExplorer';
import { QuickView, UsStockRow } from './UsStockRow';
import { useExplorer, useFavorites } from './useUsExplorer';
import '@/styles/us-stocks.css';

function Skeleton() {
  return <div role="status" aria-label="Loading stocks" className="us-loading">
    {Array.from({ length: 10 }, (_, i) => <div key={i}>
      <i className="us-skeleton" /><b className="us-skeleton" /><span className="us-skeleton" />
      <span className="us-skeleton" /><span className="us-skeleton" /></div>)}
  </div>;
}

function rank(scan: string) {
  return { field: scan === 'Gainers' || scan === 'Losers' ? 'percent' : scan === 'Most Active' ? 'volume' : 'featured',
    desc: scan === 'Gainers' || scan === 'Most Active' };
}

export function UsStockList({ clock, waiting = false }: { clock?: Clock; waiting?: boolean }) {
  const [prefs, setPrefs] = useRemembered('marketPulse:usColumns:v1', parseColumns, initial);
  const [filters, setFilters] = useRemembered<Filters>('marketPulse:usFilters:v1', parseFilters, {});
  const [scan, setScan] = useState(scans[0]);
  const [sort, setSort] = useState(rank(scan));
  const [page, setPage] = useState(0);
  const [size, setSize] = useState(10);
  const [input, setInput] = useState('');
  const [search, setSearch] = useState('');
  const [revision, setRevision] = useState(0);
  const [panel, setPanel] = useState('');
  const [expanded, setExpanded] = useState(false);
  const [more, setMore] = useState(false);
  const stars = useFavorites();
  const scroll = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const timer = setTimeout(() => { if (input.trim() !== search) { setSearch(input.trim()); setPage(0); } }, 250);
    return () => clearTimeout(timer);
  }, [input,search]);
  useEffect(() => {
    if (!expanded) return;
    const escape = (e: KeyboardEvent) => { if (e.key === 'Escape' && !panel) setExpanded(false); };
    document.addEventListener('keydown',escape);
    return () => document.removeEventListener('keydown',escape);
  }, [expanded,panel]);

  const query = new URLSearchParams({ ...filters, scan, sort: sort.field, desc: String(sort.desc),
    page: String(page), size: String(size), q: search, fields: prefs.visible.join(',') }).toString();
  useEffect(() => { if (scroll.current) scroll.current.scrollTop = 0; }, [query]);
  const watch = scan === 'Watchlist';
  const { page: data, busy, error } = useExplorer(query, clock, revision + (watch ? stars.changes : 0), stars.headers, waiting);
  const rows = data?.rows ?? [];
  const symbols = clock?.enabled && !closed(clock) ? rows.map(r => r.symbol) : [];
  const starred = symbols.filter(symbol => stars.stars.includes(symbol));
  const rest = symbols.filter(symbol => !stars.stars.includes(symbol));
  const priority = useUsPrices(starred, 1);
  const visible = useUsPrices(rest, 2);
  const prices = { ...visible.prices, ...priority.prices };
  const disconnected = visible.disconnected || priority.disconnected;

  const selected = rows.find(r => r.symbol === panel);
  const filterKeys = Object.keys(filters);
  const pages = Math.max(1, Math.ceil((data?.total ?? 0) / size));
  const apply = (next: Filters) => { setFilters(next); setPage(0); setPanel(''); };
  const header = (key: Field | 'symbol') => {
    const title = key === 'symbol' ? 'Stock' : columns[key];
    const sortable = !unsupported.includes(key) && !['trend','range','yearRange'].includes(key);
    return <th key={key} scope="col" data-field={key} title={unsupported.includes(key) ? unavailable : undefined}
      aria-sort={sort.field === key ? sort.desc ? 'descending' : 'ascending' : undefined}>
      {sortable ? <button onClick={() => {
        setSort({ field: key, desc: sort.field === key ? !sort.desc : !['symbol','exchange'].includes(key) });
        setPage(0);
      }}>{title}{sort.field === key && <span aria-hidden="true">{sort.desc ? ' ↓' : ' ↑'}</span>}</button> : title}
    </th>;
  };
  const favorite = (symbol: string) => ({ selected: stars.stars.includes(symbol), toggle: stars.toggle,
    disabled: !stars.ready || stars.saving.includes(symbol) });
  const refresh = () => { setRevision(v => v + 1); if (stars.error) stars.retry(); };
  const message = [stars.error, error, data?.warning, disconnected && 'Stream disconnected',
    rows.some(r => r.price != null && (prices[r.symbol]?.source ?? r.source) === 'STALE') && 'Some quotes are stale'].filter(Boolean).join(' · ');
  return <>
    <UsMarketCards clock={clock} revision={revision} waiting={waiting} />
    <section className="us-explorer" data-expanded={expanded} aria-label="Stock explorer">
      <div className="us-toolbar">
        <div className="us-scans" role="group" aria-label="Stock scans">
          {scans.map(name => <button key={name} aria-pressed={name === scan} onClick={() => {
            setScan(name); setSort(rank(name)); setPage(0);
          }}>{name}</button>)}
        </div>
        <div className="us-tools">
          <label className="us-search"><MagnifyingGlass size={16} /><input type="search" placeholder="Search US stocks"
            aria-label="Search US stocks" maxLength={100} value={input} onChange={e => setInput(e.target.value)} /></label>
          <label className="mp-screen-control" title={unavailable}><Dropdown disabled aria-label="Sector"><option>All sectors</option></Dropdown></label>
          <button onClick={() => setPanel('Filters')} aria-label="Filters"><FunnelSimple size={18} />
            <span>Filters</span>{filterKeys.length > 0 && ' (' + filterKeys.length + ')'}</button>
          <button className="us-more" aria-label="More controls" aria-expanded={more} onClick={() => setMore(!more)}><DotsThree size={22} /></button>
          <div className="us-extra" data-open={more} onClick={() => setMore(false)}>
            <button onClick={() => setPanel('Columns')} aria-label="Columns"><Columns size={18} /><span>Columns</span></button>
            <button title="Refresh" aria-label="Refresh" onClick={refresh}><ArrowsClockwise size={18} /></button>
            <button aria-label={expanded ? 'Collapse' : 'Expand'} onClick={() => setExpanded(!expanded)}>
              {expanded ? <ArrowsIn size={18} /> : <ArrowsOut size={18} />}</button>
          </div>
        </div>
      </div>
      {!!filterKeys.length && <div className="mp-screen-chips">{filterKeys.map(key =>
        <button key={key} onClick={() => { const next = { ...filters }; delete next[key]; apply(next); }}>
          {key.replace('_',' ')} {filters[key]} ×</button>)}</div>}
      {message && <div role="alert" className="us-alert">{message} <button onClick={refresh}>Retry</button></div>}
      {data?.pending && <div className="us-progress" role="status">Updating rankings · {data.coverage} of {data.universe} stocks quoted</div>}
      <div ref={scroll} className="us-scroll" aria-busy={busy}>
        {!data && !error ? <Skeleton /> : rows.length ? <table aria-label="US stocks" data-pinned={prefs.pinned}>
          <thead><tr><th aria-label="Watchlist" />{header('symbol')}{prefs.visible.map(header)}</tr></thead>
          <tbody>{rows.map(row => <UsStockRow key={row.symbol} stock={row} live={prices[row.symbol]}
            visible={prefs.visible} preview={setPanel} {...favorite(row.symbol)} />)}</tbody>
        </table> : data && <p role="status">{data.pending ? 'Loading market data…' : page >= pages ? 'No stocks on this page.'
          : search ? 'No stocks match your search.' : watch && !stars.stars.length ? 'Star a stock to add it to your watchlist.'
            : 'No stocks match these filters.'}</p>}
      </div>
      <footer><span title="Volume reflects the displayed feed only.">{data?.total.toLocaleString() ?? '—'} stocks
        {data && ' · ' + data.date} · {clock?.feed?.toUpperCase() ?? rows[0]?.feed?.toUpperCase() ?? '—'} volume only
        {rows.some(row => row.price == null) && ' ? Some prices unavailable'}
        {data?.coverage != null && !data.pending && ' · ' + data.coverage + '/' + data.universe + ' quoted'}</span>
        <label>Rows <Dropdown aria-label="Rows per page" value={size} onChange={e => { setSize(Number(e.target.value)); setPage(0); }}>
          {[10,25,50].map(n => <option key={n}>{n}</option>)}</Dropdown></label>
        <button disabled={!page} aria-label="Previous page" onClick={() => setPage(page-1)}>‹</button>
        {page+1} / {pages}
        <button disabled={page+1 >= pages} aria-label="Next page" onClick={() => setPage(page+1)}>›</button>
      </footer>
      {panel === 'Columns' && <Sheet title="Columns" close={() => setPanel('')}>
        <ColumnPicker prefs={prefs} update={setPrefs} /></Sheet>}
      {panel === 'Filters' && <Sheet title="Filters" close={() => setPanel('')}>
        <AdvancedFilters filters={filters} exchanges={data?.exchanges ?? []} apply={apply} /></Sheet>}
      {selected && <Sheet title="Stock overview" close={() => setPanel('')}>
        <QuickView row={overlay(selected,prices[selected.symbol])} {...favorite(selected.symbol)} /></Sheet>}
    </section>
  </>;
}
