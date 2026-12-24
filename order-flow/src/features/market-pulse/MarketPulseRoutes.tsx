import { Dropdown } from '@/components/common/Dropdown';
import { lazy, Suspense, useEffect, useState } from 'react';
import { Navigate, Route, Routes, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { MarketLink } from '@/components/chrome/MarketLink';
import { MarketLayout } from '@/components/chrome/ViewNavigation';
import { ChangeIndicator } from '@/components/market-pulse/QuotePanel';
import { DetailChart } from './DetailChart';
import { upstoxQuoteRow, UpstoxQuoteTime } from '@/components/market-pulse/UpstoxQuoteRow';
import { BreadthPanel, ConstituentsPanel, IndexSessionStats, TechnicalsPanel } from './IndexAnalysis';
import { DepthPanel, FuturesPanel, OptionsPanel } from './IndexDerivatives';
import { IndexBreadcrumb, IndexMessage, IndexPanel, IndexTime, price } from './IndexPanels';
import { fallbackIndices, indexRows, indexTabs, indexUrl, parseBars, parseConstituents, parseDirectory, parseFutures,
  parseSummary, useIndexResource, type IndexDefinition, type IndexTab } from './indexDataService';
import { aggregateSession, indexIntervals, type IndexInterval } from './indexModel';
import { istDate, sessionDateLabel } from './marketFormat';
import { MarketPulsePage } from './MarketPulsePage';
import { CryptosPage } from './CryptosPage';
import { CommoditiesPage } from './CommoditiesPage';
import { ForexPage } from './ForexPage';
import { MarketPulseHeader } from './MarketPulseHeader';
import { ScreenerPage } from './MarketSections';
import { NewsPage } from './NewsPage';
import { IpoPage } from '@/features/ipos/IpoPage';
import { MutualFundsPage } from '@/features/mutual-funds/MutualFundsPage';
import { PortfolioPage } from '@/features/portfolio/PortfolioPage';
import { TradeJournalPage } from '@/features/trade-journal/TradeJournalPage';
import { Stocks, UsStock } from './Stocks';
import { upstoxDataService } from './upstoxDataService';
import { useUpstoxMarket, type UpstoxRow } from './useUpstoxMarket';

import { YoutubePlayerProvider } from '@/features/market-tv/YoutubePlayer';

const TradingViewChartPage = lazy(() => import('./TradingViewChartPage'));
const MarketTvPage = lazy(() => import('@/features/market-tv/MarketTvPage'));
const CalendarPage = lazy(() => import('./CalendarPage'));
const IndicesPage = lazy(() => import('./IndicesPage'));
const MarketWarsPage = lazy(() => import('@/features/market-wars/MarketWarsPage'));

function OrdersPanel({ id, preview }: { id: string; preview: boolean }) {
  return <IndexPanel title="My Orders" href={preview ? indexUrl(id, 'orders') : undefined} linkLabel="View orders">
    <IndexMessage>Orders unavailable. Market Pulse requires an authorized broker account to show personal orders.</IndexMessage>
  </IndexPanel>;
}

function IndexDetail({ index, catalog, row, shared, now }: {
  index: IndexDefinition; catalog: IndexDefinition[]; row: UpstoxRow;
  shared: ReturnType<typeof useUpstoxMarket>; now: number;
}) {
  const { id, label, group, exchange, sharedCandles, tabs } = index;
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const requestedTab = params.get('tab');
  const tab = tabs.includes(requestedTab as IndexTab) ? requestedTab as IndexTab : 'terminal';
  const intervalParam = params.get('interval');
  const interval = (intervalParam && Object.hasOwn(indexIntervals, intervalParam) ? intervalParam : '5m') as IndexInterval;
  const intervalQuery = interval !== '5m' ? { interval } : undefined;
  const quote = row.quote;
  const session = quote?.session ?? (quote?.timestamp ? istDate.format(quote.timestamp) : null);
  const wantsStats = tab === 'terminal' || tab === 'overview';
  const wantsChart = tab === 'terminal' || tab === 'technicals';
  const wantsMembers = tabs.includes('constituents') && (wantsStats || tab === 'constituents');
  const wantsFutures = tabs.includes('futures') && (tab === 'terminal' || tab === 'futures');
  const summary = useIndexResource(wantsStats ? `/${id}/summary` : null, parseSummary, 30_000);
  const daily = useIndexResource(wantsChart || wantsStats ? `/${id}/daily` : null, parseBars, 300_000);
  const minute = useIndexResource(!sharedCandles && (wantsStats || (wantsChart && interval !== '1D')) ? `/${id}/minute` : null,
    parseBars, 45_000);
  const members = useIndexResource(wantsMembers ? `/${id}/constituents` : null, parseConstituents, 35_000);
  const futures = useIndexResource(wantsFutures ? `/${id}/futures` : null, parseFutures, 20_000);
  const minuteBars = sharedCandles ? shared.history.candles : minute.value ?? [];
  const rawStart = minuteBars[0]?.start;
  const minuteSession = sharedCandles ? shared.history.session : (rawStart ? istDate.format(rawStart) : null);
  const anchor = minuteSession && group === 'indian' ? Date.parse(`${minuteSession}T09:15:00+05:30`) : rawStart;
  const dailyBars = daily.value ?? [];
  const bars = interval === '1D' ? dailyBars : anchor !== undefined ? aggregateSession(minuteBars, interval, anchor) : [];
  const chartStart = bars.at(-1)?.start;
  const chartSession = interval === '1D' ? chartStart ? istDate.format(chartStart) : null : minuteSession;
  const loading = interval === '1D' ? daily.loading : sharedCandles ? !shared.historyLoaded : minute.loading;
  const setInterval = (selected: IndexInterval) => navigate(indexUrl(id, tab, selected === '5m' ? undefined : { interval: selected }));
  const stats = <IndexSessionStats group={group} quote={quote} summary={summary.value} session={session}
    historySession={minuteSession} minute={minuteBars} daily={dailyBars} />;
  const memberProps = { id, members: members.value ?? [], session, now, loading: members.loading };
  const technicalProps = { id, bars, session: chartSession, daily: dailyBars, interval, onInterval: setInterval, loading };
  const futuresProps = { id, futures: futures.value ?? [], now, spot: quote };
  const optionsProps = { id, now, market: shared, session: session ?? minuteSession };

  return <>
    <IndexBreadcrumb label={label} />
    <header className="mp-index-heading">
      <div className="mp-index-identity">
        <h1>{label}</h1>
        <Dropdown aria-label="Switch index" value={id} onChange={(event) => {
          const next = catalog.find((entry) => entry.id === event.target.value);
          if (next) {
            const nextTab = next.tabs.includes(tab) ? tab : 'terminal';
            navigate(indexUrl(next.id, nextTab, nextTab === 'terminal' || nextTab === 'technicals' ? intervalQuery : undefined));
          }
        }}>
          <optgroup label="Indian Indices">{catalog.filter((item) => item.group === 'indian').map((item) =>
            <option key={item.id} value={item.id}>{item.label}</option>)}</optgroup>
          <optgroup label="Global Indices">{catalog.filter((item) => item.group === 'global').map((item) =>
            <option key={item.id} value={item.id}>{item.label}</option>)}</optgroup>
        </Dropdown>
      </div>
      <div className="mp-index-spot">
        <strong className={quote?.sessionChange == null ? undefined : quote.sessionChange < 0 ? 'mp-down'
          : quote.sessionChange > 0 ? 'mp-up' : undefined}>{price(quote?.value)}</strong>
        <ChangeIndicator percent={quote?.sessionChangePercent ?? null} amount={quote?.sessionChange ?? undefined} arrows={false} />
      </div>
      <div className="mp-index-header-meta">
        <div>{exchange ?? 'Global index'} <span aria-hidden="true">·</span> Upstox</div>
        <div><UpstoxQuoteTime row={row} session={quote?.session} /> {row.status} <span aria-hidden="true">·</span> As of <IndexTime timestamp={quote?.timestamp} /></div>
        {quote?.session && <div>Quote session {sessionDateLabel(quote.session)}</div>}
      </div>
    </header>
    <nav className="mp-index-tabs" aria-label="Index views">
      {tabs.map((item) => <MarketLink key={item} href={indexUrl(id, item,
        item === 'technicals' || item === 'terminal' ? intervalQuery : undefined)}
        aria-current={item === tab ? 'page' : undefined}>{indexTabs[item]}</MarketLink>)}
    </nav>
    {requestedTab && requestedTab !== tab && <IndexMessage>This index does not support the requested view.</IndexMessage>}
    {tab === 'terminal' && <>
      {stats}
      <div className={`mp-index-main${wantsMembers ? '' : ' mp-index-main--no-breadth'}`}>
        <DetailChart now={now} market={shared} interval={interval} onInterval={setInterval} instrument={sharedCandles
          ? { id, label, kind: 'nifty', row, daily, unit: 'points', precision: 2 }
          : { id, label, kind: 'index', nseSession: group === 'indian', minute, daily,
            unit: quote?.unit ?? 'points', precision: 2, quote: upstoxQuoteRow(row, { loading: !shared.quotesLoaded }) }} />
        <div className="mp-index-side">
          {wantsMembers && <BreadthPanel {...memberProps} preview />}
          <TechnicalsPanel {...technicalProps} preview />
        </div>
      </div>
      {(tabs.includes('options') || wantsFutures || wantsMembers || tabs.includes('orders')) && <div className="mp-index-previews">
        <div>{tabs.includes('options') && <OptionsPanel {...optionsProps} preview />}</div>
        <div>{wantsFutures && <>
          <FuturesPanel {...futuresProps} title={`${label} futures`} loading={futures.loading} preview />
          <DepthPanel {...futuresProps} preview />
        </>}</div>
        <div>
          {wantsMembers && <ConstituentsPanel {...memberProps} preview />}
          {tabs.includes('orders') && <OrdersPanel id={id} preview />}
        </div>
      </div>}
    </>}
    {tab === 'overview' && <div className="mp-index-section">
      {stats}
      {wantsMembers ? <BreadthPanel {...memberProps} /> : <IndexPanel title="Market breadth">
        <IndexMessage>Constituent coverage unavailable for {label}.</IndexMessage></IndexPanel>}
    </div>}
    {tab === 'technicals' && <TechnicalsPanel {...technicalProps} />}
    {tab === 'constituents' && <ConstituentsPanel {...memberProps} />}
    {tab === 'options' && <OptionsPanel key={id} {...optionsProps} requestedExpiry={params.get('expiry')}
      onExpiry={(expiry, replace) => navigate(indexUrl(id, 'options', { expiry }), { replace })} />}
    {tab === 'futures' && <div className="mp-index-section">
      <FuturesPanel {...futuresProps} title={`${label} futures`} loading={futures.loading} />
      <DepthPanel {...futuresProps} requested={params.get('contract')} expiry={params.get('expiry')}
        onSelect={(contract) => navigate(indexUrl(id, 'futures', { contract }))} />
    </div>}
    {tab === 'orders' && <OrdersPanel id={id} preview={false} />}
  </>;
}

function IndexRoute({ catalog, loading }: { catalog: IndexDefinition[]; loading: boolean }) {
  const { indexId } = useParams();
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 5_000);
    return () => clearInterval(timer);
  }, []);
  const market = useUpstoxMarket(upstoxDataService, 0, now, 'indices');
  const rows = indexRows(catalog, market.rows);
  const index = catalog.find(({ id }) => id === indexId);
  const row = index && rows.find(({ id }) => id === index.id);
  useEffect(() => {
    const previous = document.title;
    document.title = `${index?.label ?? 'Indices'} | Market Pulse`;
    return () => { document.title = previous; };
  }, [index?.label]);
  return <main className="mp-app mp-index mp-market-detail">
    {index && row ? <IndexDetail key={index.id} {...{ index, catalog, row, now }} shared={market} />
      : <>
        <IndexBreadcrumb label={loading ? 'Loading' : 'Index unavailable'} />
        <h1>{loading ? 'Loading index…' : 'Index unavailable'}</h1>
        {!loading && <IndexPanel title="Find an index">
          <IndexMessage>This index ID is not in the configured directory.</IndexMessage>
          <div className="mp-index-toolbar"><MarketLink href="/indices">Browse indices</MarketLink></div>
        </IndexPanel>}
      </>}
  </main>;
}

function LegacyJournalRedirect() {
  const { pathname, search, hash } = useLocation();
  return <Navigate replace to={{ pathname: pathname.replace(/^\/trading-journal/i, '/trade-journal'), search, hash }} />;
}

export function MarketPulseRoutes() {
  const directory = useIndexResource('', parseDirectory);
  const catalog = directory.value ?? fallbackIndices;
  const overviewSelection = useState('nifty-50');
  return <YoutubePlayerProvider><Routes>
    <Route element={<MarketLayout header={<MarketPulseHeader indices={{ catalog, loading: directory.loading,
      failed: directory.failed, retry: directory.retry }} />} />}>
      <Route index element={<MarketPulsePage indexCatalog={catalog} instrumentSelection={overviewSelection} />} />
      <Route path="indices" element={<Suspense fallback={<main className="mp-app">
        <IndexBreadcrumb /><IndexMessage>Loading markets…</IndexMessage>
      </main>}><IndicesPage catalog={catalog} catalogLoading={directory.loading} /></Suspense>} />
      <Route path="indices/:indexId" element={<IndexRoute catalog={catalog} loading={directory.loading} />} />
      <Route path="market-wars" element={<Suspense fallback={<main className="mp-app"><h1>Market Wars</h1></main>}>
        <MarketWarsPage />
      </Suspense>} />
      <Route path="stocks/:stockId?" element={<Stocks />} />
      <Route path="stocks/us/:usStockId" element={<UsStock />} />
      <Route path="cryptos" element={<CryptosPage />} />
      <Route path="commodities" element={<CommoditiesPage />} />
      <Route path="forex" element={<ForexPage />} />
      <Route path="mutual-funds/:schemeCode?" element={<MutualFundsPage />} />
      <Route path="tradingview-chart" element={<Suspense fallback={<main className="mp-app mp-index">
        <IndexMessage>Loading chart…</IndexMessage>
      </main>}><TradingViewChartPage catalog={catalog} /></Suspense>} />
      <Route path="market-tv" element={<Suspense fallback={<main className="mp-app">Loading Market TV…</main>}>
        <MarketTvPage />
      </Suspense>} />
      <Route path="news" element={<NewsPage />} />
      <Route path="ipos" element={<IpoPage />} />
      <Route path="ipos/:issuer/documents/:documentId/explore" element={<IpoPage />} />
      <Route path="calendar" element={<Suspense fallback={<main className="mp-app mp-index">
        <IndexMessage>Loading calendar…</IndexMessage>
      </main>}><CalendarPage /></Suspense>} />
      <Route path="screener" element={<ScreenerPage />} />
      <Route path="portfolio" element={<PortfolioPage />} />
      <Route path="trading-journal/*" element={<LegacyJournalRedirect />} />
      <Route path="trade-journal/*" element={<TradeJournalPage />} />
      <Route path="*" element={<MarketPulsePage indexCatalog={catalog} instrumentSelection={overviewSelection} />} />
    </Route>
  </Routes></YoutubePlayerProvider>;
}
