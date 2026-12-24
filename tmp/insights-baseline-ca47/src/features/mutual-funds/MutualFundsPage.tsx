import { Dropdown } from '@/components/common/Dropdown';
import { CaretDown, CaretLeft, CaretRight, CaretUp, MagnifyingGlass } from '@phosphor-icons/react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Navigate, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { MarketLink } from '@/components/chrome/MarketLink';
import { stockByIsin, stockUrl, useStockCatalog } from '@/features/market-pulse/stockDataService';
import { FundDetailPanel } from './FundDetailPanel';
import { FundMark } from './FundMark';
import { navLabel, percentLabel, tone } from './fundFormat';
import { holdingLinks } from './holdingLinks';
import { mutualFundUrl, useFundResource, type Category, type FundPage } from './mutualFundApi';
import '@/styles/market-pulse-mutual-funds.css';

const filtersInitial = { category: '', plan: '', option: '', activeOnly: true };
type SortField = 'name' | 'nav' | 'oneYear';
type Direction = 'asc' | 'desc';

// Only look up the provider ID when the user opens a holding with no unique catalog name.
function HoldingRedirect({ code, searchId, stocks }: {
  code: number; searchId: string; stocks: ReturnType<typeof useStockCatalog>;
}) {
  const { value, status } = useFundResource<{ isin: string; symbol: string }>(
    `/${code}/holdings?stock=${encodeURIComponent(searchId)}`);
  const listing = value && stockByIsin(stocks.value, value.isin, value.symbol);
  if (listing) return <Navigate replace to={stockUrl(listing.id)} />;
  const loading = !status && (!value || stocks.loading);
  return <section className="mp-panel mf-detail-empty" aria-live="polite">
    <p>{loading ? 'Opening stock details…' : 'Stock details are unavailable for this holding.'}</p>
    <MarketLink href={mutualFundUrl(code)}>Back to fund</MarketLink>
  </section>;
}

export function MutualFundsPage() {
  const { schemeCode } = useParams();
  const [params] = useSearchParams();
  const holding = params.get('holding');
  const navigate = useNavigate();
  const [input, setInput] = useState('');
  const [query, setQuery] = useState('');
  const [filters, setFilters] = useState(filtersInitial);
  const results = useRef<HTMLDivElement>(null);
  const [pagination, setPagination] = useState({ page: 1, pageSize: 10 });
  const { page, pageSize } = pagination;
  function setPage(page: number) {
    setPagination((current) => ({ ...current, page }));
  }
  const [sort, setSort] = useState<{ field: SortField; direction: Direction }>({ field: 'name', direction: 'asc' });
  const [pickerOpen, setPickerOpen] = useState(false);
  const terms = new URLSearchParams({ q: query, category: filters.category, plan: filters.plan, option: filters.option,
    activeOnly: String(filters.activeOnly), sort: sort.field, direction: sort.direction, page: String(page), size: String(pageSize) });
  const list = useFundResource<FundPage>(`?${terms}`, 30_000);
  const categoryList = useFundResource<Category[]>('/categories', 60_000);
  const funds = list.value;
  const code = schemeCode ? Number(schemeCode) : funds?.items[0]?.schemeCode ?? null;
  const selected = funds?.items.find((fund) => fund.schemeCode === code);
  const validCode = code !== null && Number.isSafeInteger(code) && code > 0 && code <= 2_147_483_647
    && (!schemeCode || /^\d+$/.test(schemeCode));
  const stocks = useStockCatalog(validCode);
  const holdingUrl = useMemo(() => holdingLinks(code, stocks.value), [code, stocks.value]);
  const pages = Math.max(1, Math.ceil((funds?.total ?? 0) / pageSize));

  useEffect(() => {
    const element = results.current;
    if (!element || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => {
      const rowHeight = parseFloat(getComputedStyle(element).getPropertyValue('--mf-row-height'));
      const header = element.querySelector('thead')?.offsetHeight ?? 0;
      const rows = Math.floor((entry.contentRect.height - header) / rowHeight);
      const size = rows >= 6 ? Math.min(100, rows) : 10;
      setPagination((current) => current.pageSize === size ? current : {
        page: Math.floor((current.page - 1) * current.pageSize / size) + 1, pageSize: size,
      });
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const previous = document.title;
    document.title = 'Mutual Funds | Market Pulse';
    return () => { document.title = previous; };
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => { setQuery(input.trim()); setPage(1); }, 250);
    return () => window.clearTimeout(timer);
  }, [input]);

  useEffect(() => {
    if (!schemeCode && code !== null) void navigate(mutualFundUrl(code), { replace: true });
  }, [code, navigate, schemeCode]);

  function changeFilter<K extends keyof typeof filtersInitial>(key: K, value: (typeof filtersInitial)[K]) {
    setFilters((previous) => ({ ...previous, [key]: value }));
    setPage(1);
  }

  function changeSort(field: SortField) {
    const direction = sort.field === field ? (sort.direction === 'asc' ? 'desc' : 'asc') : field === 'name' ? 'asc' : 'desc';
    setSort({ field, direction });
    setPage(1);
  }

  const periodLabel = filters.option === 'IDCW' ? '1Y NAV change' : filters.option === 'Growth'
    ? '1Y return' : '1Y performance';
  const tableHeaders: [SortField, string][] = [['name', 'Fund'], ['nav', 'NAV'], ['oneYear', periodLabel]];
  const groups = new Map<string, Category[]>();
  for (const category of categoryList.value ?? []) {
    const group = groups.get(category.category);
    if (group) group.push(category);
    else groups.set(category.category, [category]);
  }
  const loading = !funds && !list.status;

  return <main className="mp-app mf-page">
    <div className="mf-columns">
      <section className="mp-panel mf-screener" aria-label="Fund screener">
        <button className="mf-picker-toggle" type="button" aria-expanded={pickerOpen}
          aria-controls="fund-picker" onClick={() => setPickerOpen(!pickerOpen)}>
          <span><strong>Find a fund</strong>{selected && <small>{selected.name}</small>}</span>
          {pickerOpen ? <CaretUp aria-hidden="true" /> : <CaretDown aria-hidden="true" />}
        </button>
        <div id="fund-picker" className="mf-picker" data-open={pickerOpen}>
          <div className="mf-screener-tools">
            <div className="mf-screener-heading">
              <h2>Fund screener</h2>
              <label className="mf-active">
                <input type="checkbox" checked={filters.activeOnly}
                  onChange={(event) => changeFilter('activeOnly', event.currentTarget.checked)} />Active only
              </label>
            </div>
            <label className="mf-search">
              <MagnifyingGlass size={17} aria-hidden="true" /><span className="mp-sr-only">Search funds</span>
              <input type="search" placeholder="Search name, AMC, AMFI code or ISIN" maxLength={120}
                value={input} onChange={(event) => setInput(event.currentTarget.value)} />
            </label>
            <div className="mf-filter-row">
              <label>Category<Dropdown className="mf-control" value={filters.category}
                onChange={(event) => changeFilter('category', event.currentTarget.value)}>
                <option value="">All categories</option>
                {[...groups].map(([label, categories]) => <optgroup key={label} label={label}>
                  <option value={label}>All {label}</option>
                  {(categories ?? []).filter(({ schemeCount }) => schemeCount > 0).map(({ slug, subcategory }) =>
                    <option key={slug} value={slug}>{subcategory}</option>)}
                </optgroup>)}
              </Dropdown></label>
              <label>Plan<Dropdown className="mf-control" value={filters.plan}
                onChange={(event) => changeFilter('plan', event.currentTarget.value)}>
                <option value="">All plans</option><option>Direct</option><option>Regular</option>
              </Dropdown></label>
              <label>Option<Dropdown className="mf-control" value={filters.option}
                onChange={(event) => changeFilter('option', event.currentTarget.value)}>
                <option value="">All options</option><option>Growth</option><option>IDCW</option>
              </Dropdown></label>
            </div>
            {categoryList.status && <button className="mf-control" type="button" onClick={categoryList.retry}>Retry categories</button>}
          </div>
          <div className="mf-result-list" aria-busy={loading} ref={results}>
            <table className="mf-list" data-full={funds?.items.length === pageSize}>
              <thead><tr>{tableHeaders.map(([field, label]) => <th scope="col" key={field}
                aria-sort={sort.field === field ? (sort.direction === 'asc' ? 'ascending' : 'descending') : 'none'}>
                <button type="button" onClick={() => changeSort(field)}>{label}
                  {sort.field === field && (sort.direction === 'asc' ? <CaretUp aria-hidden="true" /> : <CaretDown aria-hidden="true" />)}
                </button>
              </th>)}</tr></thead>
              <tbody>
                {loading ? Array.from({ length: pageSize }, (_, index) => <tr aria-hidden="true" key={index}>
                  <td><span className="mp-skeleton mf-row-placeholder" /></td>
                  <td><span className="mp-skeleton mf-row-placeholder" /></td><td><span className="mp-skeleton mf-row-placeholder" /></td>
                </tr>) : funds?.items.map((fund) => <tr key={fund.schemeCode} data-selected={fund.schemeCode === code}>
                  <th scope="row">
                    <MarketLink className="mf-row-fund" href={mutualFundUrl(fund.schemeCode)}
                      title={fund.name} aria-current={fund.schemeCode === code ? 'true' : undefined}
                      onClick={() => setPickerOpen(false)}>
                      <FundMark house={fund.fundHouse} />
                      <span><strong>{fund.name}</strong><small>
                        {[fund.plan, fund.option, fund.fundHouse ?? fund.subcategory].filter(Boolean).join(' · ')}
                      </small></span>
                    </MarketLink>
                  </th>
                  <td>{navLabel(fund.nav)}</td>
                  <td><span className={tone(fund.oneYear)}>{percentLabel(fund.oneYear)}</span>
                    {fund.option === 'IDCW' && filters.option !== 'IDCW' && <small>NAV change</small>}</td>
                </tr>)}
              </tbody>
            </table>
            {list.status ? <p className="mf-message" role="status">The fund screener is temporarily unavailable.{' '}
              <button className="mf-control" type="button" onClick={list.retry}>Retry</button></p>
              : funds?.items.length === 0 && <p className="mf-message">
                {funds.catalogReady ? 'No schemes match these filters.' : 'The scheme catalog is syncing.'}
              </p>}
          </div>
          <footer className="mf-list-footer">
            <span aria-live="polite">{funds ? `${funds.total.toLocaleString('en-IN')} schemes` : 'Loading schemes…'}</span>
            <div className="mf-pagination">
              <button className="mf-control" type="button" aria-label="Previous page" disabled={page <= 1 || !funds}
                onClick={() => setPage(page - 1)}><CaretLeft aria-hidden="true" /></button>
              <span>{page} / {pages}</span>
              <button className="mf-control" type="button" aria-label="Next page" disabled={page >= pages || !funds}
                onClick={() => setPage(page + 1)}><CaretRight aria-hidden="true" /></button>
            </div>
          </footer>
        </div>
      </section>

      {schemeCode && !validCode ? <section className="mp-panel mf-detail-empty"><p>Invalid AMFI scheme code.</p></section>
        : schemeCode && validCode && holding ? <HoldingRedirect code={code} searchId={holding} stocks={stocks} />
        : <FundDetailPanel key={code ?? 'empty'} code={validCode ? code : null} pending={loading} holdingUrl={holdingUrl} />}
    </div>
    <footer className="mf-source">NAV source <a href="https://mfnav.in" target="_blank" rel="noreferrer">AMFI via mfnav.in</a></footer>
  </main>;
}
