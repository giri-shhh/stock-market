import { Dropdown } from '@/components/common/Dropdown';
import { useCallback, useDeferredValue, useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { CaretLeft, CaretRight, FunnelSimple } from '@phosphor-icons/react';
import { useSearchParams } from 'react-router-dom';
import { useMediaQuery } from '@/hooks/useMediaQuery';
import { IndexTime } from './IndexPanels';
import { useMarketResource } from './indexDataService';
import { getSpotJson } from './spotMarketTransport';
import {
  directionFor, filterKeys, filterLabels, groupKeys, groups, pageSize, parseScreenerPage, readScreenerView, scanKeys,
  scans, screenerPath, sortKeys, sorts, type Filter, type Group, type Scan,
  type ScreenerPage, type ScreenerRow, type ScreenerView, type Sort,
} from './stockScreenerModel';
import { UsMarketStatus, useMarketClock } from './UsMarketHeader';
import { UsStockList } from './UsStockList';
import { StockScreenerPreview } from './StockScreenerPreview';
import { StockScreenerTable } from './StockScreenerTable';
import '@/styles/market-pulse-screener.css';

type Coverage = ScreenerPage['coverage'];
const groupingAvailable = (group: Group, coverage?: Coverage) => !coverage || group === 'NONE'
  || (group === 'SECTOR' ? coverage.sectors.length > 0 : group === 'INDUSTRY' ? coverage.industries : coverage.buckets.length > 0);

function scanAvailable(scan: Scan, coverage?: Coverage) {
  if (!coverage || scan === 'ALL') return true;
  if (scan === 'ACTIVE') return coverage.sorts.has(coverage.activeSort);
  const metrics = { GAINERS: 'CHANGE', LOSERS: 'CHANGE', HIGH: 'HIGH', LOW: 'LOW', BREAKOUT: 'RELATIVE' };
  return coverage.sorts.has(metrics[scan]);
}

type Filters = Pick<ScreenerView, Filter>;
type UpdateView = (changes: Record<string, string | null>) => void;

function ScreenerFilters({ view, coverage, update, close }: {
  view: Filters; coverage?: Coverage; update: UpdateView; close: () => void;
}) {
  const [error, setError] = useState('');
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const values = Object.fromEntries(filterKeys.map((field) => [field, form.get(field)?.toString() ?? view[field]])) as Filters;
    const normalized = readScreenerView(new URLSearchParams(values));
    if (filterKeys.some((field) => values[field] && !normalized[field])) {
      setError('Enter a valid non-negative price or volume.');
      return;
    }
    if (values.minPrice && values.maxPrice && Number(values.minPrice) > Number(values.maxPrice)) {
      setError('Maximum price must be at least the minimum price.');
      return;
    }
    update(values);
    close();
  };
  const options = (field: 'sector' | 'cap', values: string[]) => <label key={field}>
    <span>{filterLabels[field]}{values.length === 0 && ' · unavailable'}</span>
    <Dropdown aria-label={filterLabels[field]} name={field} defaultValue={view[field]} disabled={values.length === 0}>
      <option value="">Any</option>
      {view[field] && !values.includes(view[field]) && <option>{view[field]}</option>}
      {values.map((value) => <option key={value}>{value}</option>)}
    </Dropdown>
  </label>;
  return <form className="mp-screen-filters" aria-label="Stock filters" id="mp-stock-filters" onSubmit={submit}>
    {options('sector', coverage?.sectors ?? [])}
    {options('cap', coverage?.buckets ?? [])}
    {(['minPrice', 'maxPrice', 'minVolume'] as const).map((field) => {
      const available = !coverage || coverage.sorts.has(field === 'minVolume' ? 'VOLUME' : 'PRICE');
      return <label key={field}>
        <span>{filterLabels[field]}{field !== 'minVolume' && ' (₹)'}{!available && ' · unavailable'}</span>
        <input aria-label={filterLabels[field]} type="number" name={field} min="0" max="1000000000000000"
          step={field === 'minVolume' ? '1' : 'any'} defaultValue={view[field]} disabled={!available} />
      </label>;
    })}
    <button type="submit" className="mp-screen-control">Apply filters</button>
    {error && <p role="alert">{error}</p>}
  </form>;
}

export function StockScreener() {
  const [params, setParams] = useSearchParams();
  const active = params.get('market') === 'us' ? 'us' : 'in';
  const clock = useMarketClock(active === 'us');
  const select = (market: string) => {
    if (market === active) return;
    const next = new URLSearchParams(params);
    if (market === 'us') next.set('market', market);
    else next.delete('market');
    setParams(next);
  };

  return <div className="mp-screen-theme mp-screen" data-us={active === 'us' || undefined}>
    <header className="mp-screen-header">
      {active === 'us' && <UsMarketStatus clock={clock} />}
      <div className="mp-screen-markets" role="tablist" aria-label="Stock market">
        {['in', 'us'].map(market => <button type="button" key={market} role="tab" id={'market-' + market}
          aria-selected={active === market} aria-controls={'stocks-' + market} tabIndex={active === market ? 0 : -1}
          onClick={() => select(market)} onKeyDown={event => {
            if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
            event.preventDefault();
            const next = event.key === 'Home' ? 'in' : event.key === 'End' ? 'us' : market === 'us' ? 'in' : 'us';
            document.getElementById('market-' + next)?.focus();
            select(next);
          }}>{market === 'us' ? 'US Stocks' : 'Indian Stocks'}</button>)}
      </div>
    </header>
    <div role="tabpanel" id="stocks-in" aria-labelledby="market-in" hidden={active !== 'in'}>
      {active === 'in' && <IndianStockScreener />}
    </div>
    <div role="tabpanel" id="stocks-us" aria-labelledby="market-us" hidden={active !== 'us'}>
      {active === 'us' && <UsStockList clock={clock ?? undefined} waiting={clock === undefined} />}
    </div>
  </div>;
}

const screenerInterval = (page?: ScreenerPage) => page?.refreshing ? 1_000 : 25_000;

function useScreenerPage(path: string, selectedId?: string) {
  // A preview click should affect the next request without reloading the table.
  const selected = useRef(selectedId);
  useLayoutEffect(() => { selected.current = selectedId; }, [selectedId]);
  const load = useCallback(async (key: string, signal: AbortSignal) => {
    const id = selected.current;
    const selection = id ? '&selectedId=' + encodeURIComponent(id) : '';
    const data = await getSpotJson('/api/v1/market/upstox' + key + selection, signal);
    return parseScreenerPage(data, id);
  }, []);
  return useMarketResource(path, load, screenerInterval);
}

function IndianStockScreener() {
  const [params, setParams] = useSearchParams();
  const view = readScreenerView(params);
  const path = screenerPath(view);
  const requestPath = useDeferredValue(path);
  const [selection, setSelection] = useState<ScreenerRow | null>();
  const resource = useScreenerPage(requestPath, selection?.stock.id);
  const pending = resource.value?.refreshing && resource.value.coverage.universeSize === 0;
  const result = path === requestPath && !pending ? resource.value : undefined;
  const loading = path !== requestPath || resource.loading || (pending && !resource.failed);
  const [lastCoverage, setLastCoverage] = useState<Coverage>();
  const coverage = result?.coverage ?? lastCoverage;
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [now, setNow] = useState(Date.now);
  const narrow = useMediaQuery('(max-width: 1100px)');
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 5_000);
    return () => clearInterval(timer);
  }, []);

  if (result && result.coverage !== lastCoverage) setLastCoverage(result.coverage);
  const currentSelection = selection ? result?.rows.find((row) => row.stock.id === selection.stock.id) : undefined;
  if (result && selection === undefined && result.rows.length) setSelection(result.rows[0]);
  else if (currentSelection && currentSelection !== selection) setSelection(currentSelection);
  // The user may have selected another row while a refresh was in flight.
  if (selection && result?.selectedId === selection.stock.id && !result.selectedMatches) {
    setSelection(null);
    setDrawerOpen(false);
  }
  const selected = currentSelection ?? selection ?? null;

  const update: UpdateView = (changes) => {
    setParams((current) => {
      const next = new URLSearchParams(current);
      if (!Object.hasOwn(changes, 'page')) next.delete('page');
      for (const [key, value] of Object.entries(changes)) {
        if (value) next.set(key, value);
        else next.delete(key);
      }
      return next;
    });
  };
  const [lastSort, setLastSort] = useState<{ scan: Scan; sort: Sort; direction: string }>();
  if (result && (lastSort?.scan !== view.scan || lastSort.sort !== result.sort || lastSort.direction !== result.direction)) {
    setLastSort({ scan: view.scan, sort: result.sort, direction: result.direction });
  }
  const sort = view.sort ?? (lastSort?.scan === view.scan ? lastSort.sort : 'STOCK');
  const direction = view.direction ?? (lastSort?.scan === view.scan ? lastSort.direction : directionFor(sort));
  const sortBy = (field: Sort) => update({
    sort: field, direction: field === sort ? direction === 'ASC' ? 'DESC' : 'ASC' : directionFor(field),
  });
  const filters = filterKeys.filter((field) => view[field]);
  const group = groupingAvailable(view.group, coverage) ? view.group : 'NONE';
  const scanSupported = scanAvailable(view.scan, coverage);
  const activeBasis = coverage?.activeSort === 'VALUE' ? 'Session traded value (average trade price × volume)' : 'Session traded volume';
  const quotes = coverage?.quoted ?? 0;
  const totalPages = Math.max(1, Math.ceil((result?.total ?? 0) / pageSize));

  return <>
    <div className="mp-screen-scans" role="group" aria-label="Quick scans">
      {scanKeys.map((scan) => <button type="button" key={scan} aria-pressed={view.scan === scan}
        disabled={!scanAvailable(scan, coverage) && view.scan !== scan}
        title={scanAvailable(scan, coverage) ? undefined : 'Data unavailable for this scan'}
        onClick={() => update({ scan, sort: null, direction: null })}>{scans[scan]}</button>)}
    </div>
    <div className="mp-screen-workspace">
      <div className="mp-screen-results">
        <div className="mp-screen-toolbar">
          <label className="mp-screen-control">Group by
            <Dropdown aria-label="Group by" value={group} onChange={(event) => {
              setCollapsed(new Set());
              update({ group: event.target.value });
            }}>
              {groupKeys.map((value) => <option key={value} value={value} disabled={!groupingAvailable(value, coverage)}>
                {groups[value]}{!groupingAvailable(value, coverage) && ' · unavailable'}</option>)}
            </Dropdown>
          </label>
          <div className="mp-screen-sort-control mp-screen-control">
            <label>Sort by <Dropdown aria-label="Sort by" value={sort} onChange={(event) => sortBy(event.target.value as Sort)}>
              {sortKeys.map((field) => <option key={field} value={field} disabled={!!coverage && !coverage.sorts.has(field)}>
                {sorts[field]}{coverage && !coverage.sorts.has(field) && ' · unavailable'}</option>)}
            </Dropdown></label>
            <button type="button" className="mp-screen-direction" aria-label={`Sort ${direction === 'ASC' ? 'descending' : 'ascending'}`}
              onClick={() => sortBy(sort)}>{direction === 'ASC' ? '↑' : '↓'}</button>
          </div>
          <button className="mp-screen-control" type="button" aria-expanded={filtersOpen} aria-controls="mp-stock-filters"
            onClick={() => setFiltersOpen(!filtersOpen)}>
            <FunnelSimple size={18} aria-hidden="true" /> Filters{filters.length > 0 && ` (${filters.length})`}
          </button>
          {result && <span className="mp-screen-count">{result.total} {result.total === 1 ? 'stock' : 'stocks'}</span>}
        </div>
        {filtersOpen && <ScreenerFilters key={JSON.stringify(filterKeys.map((field) => view[field]))}
          coverage={coverage} view={view} update={update} close={() => setFiltersOpen(false)} />}
        {filters.length > 0 && <div className="mp-screen-chips" aria-label="Active filters">
          {filters.map((field) => <button type="button" key={field} aria-label={`Remove ${filterLabels[field]} filter`}
            onClick={() => update({ [field]: null })}>{filterLabels[field]} {view[field]} <span aria-hidden="true">×</span></button>)}
          <button type="button" onClick={() => update(Object.fromEntries(filters.map((field) => [field, null])))}>Clear all</button>
        </div>}
        {result && <div className="mp-screen-coverage">
          {result.coverage.timestamp && <span>Quotes as of <IndexTime timestamp={result.coverage.timestamp} /></span>}
          {result.coverage.stale && <span className="mp-screen-warning">Some quotes are stale</span>}
          {quotes < result.coverage.universeSize && <span>
            {quotes === 0 ? 'Quotes unavailable' : `Quotes for ${quotes} of ${result.coverage.universeSize} stocks`}
          </span>}
          {view.scan === 'ACTIVE' && scanSupported && <span>{activeBasis}</span>}
          {view.scan === 'BREAKOUT' && scanSupported && <span>Session volume ÷ prior 20-session daily average (no time adjustment)</span>}
        </div>}
        {resource.failed && !loading && <div className="mp-screen-message" role="alert">
          {result ? 'Refresh failed. Showing the last screener snapshot.' : 'Could not load the stock screener.'}
          {' '}<button type="button" className="mp-screen-control" onClick={resource.retry}>Retry</button>
        </div>}
        {result?.rows.length ? <StockScreenerTable {...{ result, group, collapsed }} scan={view.scan}
          selectedId={selected?.stock.id} onSort={sortBy} onSelect={(row) => { setSelection(row); setDrawerOpen(narrow); }}
          toggleGroup={(name) => setCollapsed((previous) => {
            const next = new Set(previous);
            if (next.has(name)) next.delete(name);
            else next.add(name);
            return next;
          })} /> : <p className="mp-screen-message" role="status">
          {loading ? 'Loading stocks…' : !result ? 'Stock data unavailable.'
            : !scanSupported ? 'Data for this scan is unavailable.'
              : result.total > 0 ? 'This page is outside the current results.' : 'No matching stocks.'}
        </p>}
        {result && (totalPages > 1 || view.page > 0) && <div className="mp-screen-pager" aria-label="Stock pages">
          <button type="button" className="mp-screen-control" aria-label="Previous page" disabled={view.page === 0}
            onClick={() => update({ page: String(Math.min(view.page, totalPages)) })}><CaretLeft size={16} /></button>
          <span>Page {view.page + 1} of {totalPages}</span>
          <button type="button" className="mp-screen-control" aria-label="Next page" disabled={view.page + 1 >= totalPages}
            onClick={() => update({ page: String(view.page + 2) })}><CaretRight size={16} /></button>
        </div>}
      </div>
      <StockScreenerPreview row={selected} now={now} narrow={narrow} open={drawerOpen} onClose={() => setDrawerOpen(false)} />
    </div>
  </>;
}
