import { Bank, CurrencyBtc, CurrencyDollar, Globe, Minus, Plus } from '@phosphor-icons/react';
import { Activity, useId, useRef, useState, type CSSProperties, type ReactNode, type Ref } from 'react';
import { brentQuoteRow, CommoditiesPanel } from '@/components/market-pulse/CommoditiesPanel';
import { cryptoQuoteRow } from '@/components/market-pulse/SpotQuoteRow';
import { IndianStockHeatmap } from '@/components/market-pulse/IndianStockHeatmap';
import { MarketHeatmap, NewsPanel } from '@/components/market-pulse/MarketLists';
import { OverviewChart } from '@/components/market-pulse/OverviewChart';
import { NiftyMovement } from '@/components/market-pulse/NiftyMovement';
import { MarketBreadth } from '@/components/market-pulse/MarketBreadth';
import { FuturesMarketDepth } from '@/components/market-pulse/FuturesMarketDepth';
import { ChangeIndicator, QuotePanel } from '@/components/market-pulse/QuotePanel';
import { treasuryQuoteRows, TreasuryYieldsPanel } from '@/components/market-pulse/TreasuryYieldsPanel';
import { MarketTvSection } from '@/features/market-tv/MarketTvSection';
import { UpcomingEventsPanel } from '@/components/market-pulse/UpcomingEventsPanel';
import { upstoxQuoteRow } from '@/components/market-pulse/UpstoxQuoteRow';
import { brentDataService, type BrentDataService } from './brentDataService';
import { chartSlots, resolveWorkspaceInstrument, useChartWorkspace } from './chartWorkspace';
import { useChartCatalog, usChartInstrument } from './chartCatalog';
import type { NiftyOption } from './niftyOptionChart';
import { cryptoDataService, hasUsdCryptoHistory, type CryptoDataService } from './cryptoDataService';
import { DashboardHeightHandle } from './DashboardHeightHandle';
import { deltaDataService, deltaPricePrecision, type DeltaDataService, type DeltaProduct } from './deltaDataService';
import { DeltaDerivatives, type DeltaTab } from './DeltaDerivatives';
import { useGlobalIndices } from './globalIndices';
import type { MovementPeriod } from './niftyMovementModel';
import { fallbackIndices, indexRows, niftyScope, type IndexScope, type IndexDefinition } from './indexDataService';
import { OptionsPanel } from './IndexDerivatives';
import type { DashboardDataService } from './dashboardDataService';
import { demoForexQuotes } from './dashboardFixtures';
import { marketEventsDataService, type MarketEventsDataService } from './marketEventsDataService';
import { formatQuotePrice, istDate, priceChangeFromPercent, unitLabel } from './marketFormat';
import { marketNewsDataService, type MarketNewsDataService } from './marketNewsDataService';
import { MarketChat } from './MarketChat';
import { mcxIdentity } from './mcxDataService';
import { NiftyAnalysis } from './NiftyAnalysis';
import { treasuryDataService, treasurySeries, useTreasuryMarket, type TreasuryDataService } from './treasuryDataService';
import { useRememberedChoice } from '@/lib/remembered';
import { usTimeframes, type NiftyTimeframe } from './indicators/niftyCandles';
import type { OverviewInstrument } from './overviewChartData';
import { upstoxDataService, type UpstoxDataService, type UpstoxQuote } from './upstoxDataService';
import { useDashboard } from './useDashboard';
import { useBrentMarket } from './useBrentMarket';
import { useCryptoMarket } from './useCryptoMarket';
import { useMarketNews } from './useMarketNews';
import { useNiftyMovement } from './useNiftyMovement';
import { usIndexId } from './usIndexMovement';
import { useUpstoxMarket } from './useUpstoxMarket';
import { useWatchlist } from './useWatchlist';
import { usRangeHistory, watchlistDataService, type WatchlistDataService } from './watchlistDataService';

function cryptoAsset(item: OverviewInstrument) {
  if (item.kind === 'spot') return item.market.asset;
  if (item.kind === 'crypto') return item.asset;
}

export function MarketPulsePage({
  service, cryptoService = cryptoDataService,
  newsService = marketNewsDataService,
  eventsService = marketEventsDataService, watchlistService = watchlistDataService, brentService = brentDataService,
  treasuryService = treasuryDataService,
  upstoxService = upstoxDataService, indexCatalog = fallbackIndices,
  deltaService = deltaDataService, instrumentSelection,
}: {
  service?: DashboardDataService;
  cryptoService?: CryptoDataService;
  newsService?: MarketNewsDataService;
  eventsService?: MarketEventsDataService;
  watchlistService?: WatchlistDataService;
  brentService?: BrentDataService;
  treasuryService?: TreasuryDataService;
  upstoxService?: UpstoxDataService;
  indexCatalog?: IndexDefinition[];
  deltaService?: DeltaDataService;
  instrumentSelection?: [string, (id: string) => void];
}) {
  const [minimized, setMinimized] = useState(false);
  const ToggleIcon = minimized ? Plus : Minus;
  const toggleLabel = minimized ? 'Restore chart and options chain' : 'Minimize chart and options chain';
  const overview = useRef<HTMLDivElement>(null);
  const { snapshot, range, refresh, loading, error } = useDashboard(service);
  const localSelection = useState('nifty-50');
  const [selectedId, setSelectedId] = instrumentSelection ?? localSelection;
  const [timeframe, setTimeframe] = useRememberedChoice('marketPulse:niftyTimeframe:v1', usTimeframes, '1m');
  const [deltaTab, setDeltaTab] = useState<DeltaTab>('options');
  const [deltaContract, setDeltaContract] = useState<DeltaProduct | null>(null);
  const [deltaTimeframe, setDeltaTimeframe] = useState<NiftyTimeframe>('5m');
  const [cryptoRevision, setCryptoRevision] = useState(0);
  const [brentRevision, setBrentRevision] = useState(0);
  const [watchlistRevision, setWatchlistRevision] = useState(0);
  const crypto = useCryptoMarket(cryptoService, cryptoRevision);
  const { now } = crypto;
  const workspace = useChartWorkspace(undefined, true);
  const directory = useChartCatalog([selectedId, ...workspace.visibleSlots.flatMap(id => workspace.slots[id].instrument?.id ?? [])]);
  const savedPrimary = workspace.expanded || workspace.inlineLayout ? workspace.slots.primary : undefined;
  const primaryId = savedPrimary?.instrument?.id ?? selectedId;
  const primaryTimeframe = savedPrimary?.timeframe ?? timeframe;
  const chartFeed = workspace.visibleSlots.includes('primary')
    ? primaryId === 'usd-inr' || (primaryId === 'nifty-50' && primaryTimeframe !== '1D') ? primaryId : null
    : null;
  const extraFeeds = workspace.visibleSlots.flatMap((id) => {
    if (id === 'primary') return [];
    const slot = workspace.slots[id];
    const instrumentId = slot.instrument?.id;
    return instrumentId && (instrumentId !== 'nifty-50' || slot.timeframe !== '1D') ? [instrumentId] : [];
  });
  const upstox = useUpstoxMarket(upstoxService, 0, now, 'dashboard', chartFeed, extraFeeds);
  const brent = useBrentMarket(brentService, upstox.brentQuote, brentRevision, upstox, now, range === '1D');
  const nifty = upstox.rows[0];
  const niftySession = nifty.quote?.session ?? (nifty.quote?.timestamp != null
    ? istDate.format(nifty.quote.timestamp) : upstox.niftyChart.history.session);
  const catalog = indexCatalog.length ? indexCatalog : fallbackIndices;
  const indices = indexRows(catalog, upstox.rows);
  const indiaVix = indices.find((row) => row.id === 'india-vix');
  const usdInr = upstox.rows.find((row) => row.id === 'usd-inr');
  const news = useMarketNews(newsService, 0);
  const watchlist = useWatchlist(watchlistService, watchlistRevision);
  const treasury = useTreasuryMarket(treasuryService, 0);
  const stockRows = watchlist.rows.filter((row) => row.group === 'us-stocks');
  const demoWatchlist = watchlist.mode === 'demo';
  const quoteLoading = !upstox.quotesLoaded;
  const quoteError = upstox.quotesFailed ? 'Could not load Upstox quotes.' : undefined;
  const quoteRetry = upstox.quotesFailed ? upstox.retryQuotes : undefined;
  const indexRow = (row: (typeof indices)[number]) => upstoxQuoteRow(row, { loading: quoteLoading });
  const globalIndices = useGlobalIndices(upstox.rows, catalog, quoteLoading, now);
  const indianIndices = indices.filter((row) => row.group === 'indian' && row.id !== 'india-vix');
  if (indiaVix) indianIndices.unshift(indiaVix);
  const emptyIndices = (rows: typeof indices) =>
    !quoteLoading && !rows.some((row) => row.quote?.value != null) ? 'No index quotes available.' : undefined;
  const forex = (snapshot?.quotes ?? demoForexQuotes).filter(({ group, id }) => group === 'forex' && id !== 'usd-inr');
  const forexRows = forex.map((quote) => ({
    id: quote.id, label: quote.label, loading: loading && !snapshot,
    value: snapshot ? formatQuotePrice(quote.value, quote.precision, quote.unit) : undefined,
    unitLabel: unitLabel(quote.unit),
    freshness: { label: quote.label, source: 'Demo data', status: 'Unavailable' as const,
      timestamp: snapshot?.asOf },
    change: snapshot && <ChangeIndicator percent={quote.sessionChangePercent}
      amount={quote.sessionChange ?? priceChangeFromPercent(quote.value, quote.sessionChangePercent)}
      precision={quote.precision} arrows={false} showPlus={false} />,
  }));
  const cryptoRows = crypto.rows.map((data) => ({ ...cryptoQuoteRow(data), id: `${data.asset.toLowerCase()}-usd` }));
  const treasuryRows = treasuryQuoteRows(treasury);
  const brentRow = brentQuoteRow(brent);
  const defaultInstrument: OverviewInstrument = { id: nifty.id, label: nifty.label, unit: 'points', precision: 2,
    kind: 'nifty', row: nifty };
  const instruments = directory.merge([
    defaultInstrument,
    ...stockRows.map(({ label, quote }) => usChartInstrument({ symbol: label, name: quote?.name, exchange: quote?.exchange })),
    ...indianIndices.filter(({ id }) => id !== nifty.id).map((row): OverviewInstrument => ({
      id: row.id, label: row.label, unit: row.quote?.unit ?? 'points', precision: 2, kind: 'index',
      exchange: catalog.find(({ id }) => id === row.id)?.exchange,
      nseSession: catalog.find(({ id }) => id === row.id)?.exchange === 'NSE', quote: indexRow(row),
    })),
    ...globalIndices.instruments,
    ...crypto.rows.flatMap(({ asset, quote }, index): OverviewInstrument[] => !hasUsdCryptoHistory(asset) ? [] : [{
      id: cryptoRows[index].id, label: `${asset}/USD`, unit: 'USD', kind: 'crypto', asset, quote: cryptoRows[index],
      precision: quote && quote.value < 1 ? Math.min(8, Math.max(2, Math.ceil(-Math.log10(quote.value)) + 2)) : 2,
    }]),
    ...(usdInr ? [{ id: usdInr.id, label: usdInr.label, unit: 'INR/USD', precision: 4, kind: 'usd-inr' as const,
      quote: upstoxQuoteRow(usdInr, { loading: quoteLoading }) }] : []),
    ...forex.map((quote, index): OverviewInstrument => ({
      id: quote.id, label: quote.label, unit: quote.unit, precision: quote.precision, kind: 'demo', quote: forexRows[index],
      points: snapshot?.history['1D'][quote.id], loading, failed: Boolean(error), retry: () => void refresh(),
    })),
    ...upstox.rows.filter(({ group }) => group === 'crude' || group === 'commodities').map((row): OverviewInstrument => {
      const base = { id: row.id, label: row.label, precision: 2, quote: upstoxQuoteRow(row, { loading: quoteLoading }),
        unit: row.quote?.unit ?? (row.id === 'wti' ? 'USD/bbl' : row.id === 'gold' ? 'INR/10 g' : 'INR/kg') };
      if (row.id === 'wti') return { ...base, kind: 'wti' };
      const contract = row.quote && mcxIdentity(row.quote);
      if (contract) return { ...base, kind: 'mcx', stream: true, initialBars: 160,
        contract: { ...contract, symbol: row.quote?.contractSymbol ?? row.label, tickSize: null } };
      return { ...base, kind: 'metal', points: row.quote?.sparkline,
        loading: quoteLoading, failed: upstox.quotesFailed, retry: upstox.retryQuotes };
    }),
    { id: 'brent', label: brentRow.freshness.label ?? 'Brent Crude Oil', unit: 'USD/bbl', precision: 2, kind: 'brent', quote: brentRow },
    ...treasurySeries.map(({ id, label, unit }, index): OverviewInstrument => {
      const quote = treasury.quotes.find(({ seriesId }) => seriesId === id);
      const observations = quote?.latest ? [...quote.history, quote.latest] : quote?.history;
      return { id, label, unit: unit === 'PERCENT' ? 'percent' : 'bps', precision: 2, kind: 'treasury', quote: treasuryRows[index],
        points: observations?.map(({ date, value }) => ({ timestamp: date, value: unit === 'PERCENT' ? value : value * 100 })),
        loading: treasury.status === 'loading', failed: treasury.status === 'failed', retry: treasury.retry };
    }),
    ...upstox.rows.filter(({ group }) => group === 'indian-stocks').map((row): OverviewInstrument => ({
      id: row.id, label: row.label, unit: 'INR', precision: 2, kind: 'equity', row,
    })),
  ]);
  // Keep the selected option legs available in the ordinary instrument picker, including single-chart mode.
  for (const slot of chartSlots) {
    const saved = workspace.slots[slot].instrument;
    if (!saved?.option || instruments.some(item => item.id === saved.id)) continue;
    const contract = resolveWorkspaceInstrument(saved, instruments, deltaService);
    if (contract) instruments.push(contract);
  }
  const instrument = instruments.find(({ id }) => id === selectedId)
    ?? instruments.find(item => item.kind === 'spot' && item.market.asset.toLowerCase() + '-usd' === selectedId)
    ?? defaultInstrument;
  const workspaceInstruments = Object.fromEntries(chartSlots.map((id) => [id,
    resolveWorkspaceInstrument(workspace.slots[id].instrument, instruments, deltaService)]));
  const activeSlot = workspace.optionsPreset ? 'primary' : workspace.active;
  const active = workspace.inlineLayout ? workspaceInstruments[activeSlot] ?? workspaceInstruments.primary : undefined;
  const dashboardInstrument = active?.kind === 'delta'
    ? instruments.find(candidate => cryptoAsset(candidate) === active.product.underlying) ?? instrument
    : (active ?? instrument).kind === 'nifty-option' ? defaultInstrument : active ?? instrument;
  const asset = cryptoAsset(dashboardInstrument);
  const selectedContract = deltaContract && cryptoAsset(instrument) === deltaContract.underlying ? deltaContract : null;
  const contract = workspace.inlineLayout ? active?.kind === 'delta' ? active.product : null : selectedContract;
  const deltaInstrument = (product: DeltaProduct): OverviewInstrument => ({
    kind: 'delta', id: `delta-india:${product.id}`, label: `${product.symbol} · Delta India`,
    unit: product.quoteCurrency ?? '', precision: deltaPricePrecision(product.tickSize), product, service: deltaService,
  });
  const chartInstrument = selectedContract ? deltaInstrument(selectedContract) : instrument;
  const selectInstrument = (id: string) => {
    setDeltaContract(null);
    setSelectedId(id);
    if (workspace.optionsPreset && id !== 'nifty-50') workspace.chooseLayout('single');
    else if (workspace.inlineLayout && !workspace.optionsPreset) {
      const next = instruments.find((candidate) => candidate.id === id);
      if (next) workspace.changeInstrument(['primary'], next, 'primary');
    }
  };
  const openOptionsPreset = (option?: NiftyOption) => {
    if (selectedId !== 'nifty-50' || selectedContract) {
      setDeltaContract(null);
      setSelectedId('nifty-50');
      setTimeframe('15m');
    }
    workspace.chooseOptions(option);
  };
  const selection = { id: dashboardInstrument.id, select: selectInstrument };
  const stock = dashboardInstrument.kind === 'equity';
  const listing = stock ? dashboardInstrument.listing : undefined;
  const chainId = stock ? listing?.id ?? `nse-${dashboardInstrument.id}` : dashboardInstrument.id;
  const hasChain = stock ? listing?.options ?? listing?.derivatives ?? true
    : (catalog.find(({ id }) => id === chainId)?.tabs.includes('options') ?? false);

  return (
    <div className="mp-app">
      <main className="mp-dashboard">
        <MarketOverview row={overview}>
          <QuotePanel title="Global Indices" icon={<Globe weight="duotone" />}
            rows={globalIndices.rows} selection={selection}
            message={!globalIndices.loading && !globalIndices.rows.some(row => row.value) ? 'No index quotes available.' : undefined}
            retry={() => { globalIndices.retry(); upstox.retryQuotes(); }} />
          <QuotePanel title="Indian Indices" icon={<Bank weight="fill" />} className="mp-indian-indices"
            rows={indianIndices.map(indexRow)} message={quoteError ?? emptyIndices(indianIndices)} retry={quoteRetry} selection={selection} />
          <CommoditiesPanel rows={upstox.rows} wtiHistory={upstox.wtiHistory} brent={brent} showHistory={range === '1D'} selection={selection}
          quotesLoading={quoteLoading} quotesFailed={upstox.quotesFailed} retry={() => {
            if (upstox.quotesFailed) upstox.retryQuotes();
            if (brent.failed) setBrentRevision((value) => value + 1);
          }} />
          <QuotePanel title="Crypto" icon={<CurrencyBtc weight="bold" />} className="mp-crypto"
            message={crypto.failed ? 'Some USD crypto quotes could not be refreshed.' : undefined}
            retry={crypto.failed ? () => setCryptoRevision((value) => value + 1) : undefined}
            rows={cryptoRows} selection={selection}
            footer={<small className="mp-watchlist-attribution">Data provided by <a href="https://www.coingecko.com/en/api">CoinGecko</a></small>} />
          <QuotePanel title="Forex" icon={<CurrencyDollar weight="bold" />} selection={selection}
            message={error ?? quoteError ?? (!loading && !quoteLoading && !forex.length && usdInr?.quote?.value == null
              ? 'No forex quotes available.' : undefined)}
            retry={error ? () => void refresh() : quoteRetry} rows={[
            ...(usdInr ? [upstoxQuoteRow(usdInr, { loading: quoteLoading })] : []),
            ...forexRows,
          ]} />
          <TreasuryYieldsPanel state={treasury} selection={selection} />
          <button type="button" className="mp-analysis-toggle" aria-expanded={!minimized}
            title={toggleLabel} aria-label={toggleLabel} onClick={() => setMinimized(value => !value)}>
            <ToggleIcon size={12} aria-hidden="true" />
          </button>
        </MarketOverview>
        <Activity mode={minimized ? 'hidden' : 'visible'}>
          <NiftyAnalysis overview={overview} options={(widened) => asset
            ? <DeltaDerivatives key={asset} asset={asset} service={deltaService}
              preferred={deltaTab} onTab={setDeltaTab} contract={contract} onContract={(product) => {
                if (product && !contract) setDeltaTimeframe(timeframe === '1m' ? '5m' : timeframe);
                if (workspace.inlineLayout && !workspace.optionsPreset) {
                  if (activeSlot === 'primary') setSelectedId(dashboardInstrument.id);
                  workspace.changeInstrument([activeSlot], product ? deltaInstrument(product) : dashboardInstrument, activeSlot);
                } else setDeltaContract(product);
              }} />
            : <OptionsPanel id={chainId} instrumentLabel={dashboardInstrument.label} available={hasChain} stock={stock}
              now={now} market={upstox} session={niftySession} dashboard overview={widened ? overview : undefined}
              onOptionChart={openOptionsPreset} />}>
            <OverviewChart onOptions={openOptionsPreset} search={directory.search}
              instruments={instruments} instrument={chartInstrument}
              now={now} timeframe={selectedContract ? deltaTimeframe : timeframe} select={selectInstrument} market={upstox}
              brent={brentService} onTimeframe={(next) => {
                if (selectedContract) setDeltaTimeframe(next);
                else setTimeframe(next);
              }} workspace={workspace}
              workspaceInstruments={workspaceInstruments} />
          </NiftyAnalysis>
        </Activity>
        <IndexInsights instrument={dashboardInstrument} catalog={catalog} quotes={upstox.quotes} now={now} />
        <div className="mp-row">
          <IndianStockHeatmap rows={upstox.rows.filter((row) => row.group === 'indian-stocks')}
            range={range} revision={0} loadHistory={upstoxService.loadStockHistory}
            loading={quoteLoading} failed={upstox.quotesFailed} retry={upstox.retryQuotes} />
          <MarketHeatmap demo={demoWatchlist ? snapshot ?? undefined : undefined} rows={stockRows}
            range={range} revision={watchlistRevision} loadHistory={stockRows.some(row => row.alpaca) ? usRangeHistory : watchlistService.history}
            loading={watchlist.mode === 'loading' || (demoWatchlist && loading && !snapshot)}
            failed={watchlist.mode === 'offline' || (demoWatchlist && Boolean(error))}
            retry={demoWatchlist ? () => void refresh() : () => setWatchlistRevision((value) => value + 1)} />
        </div>
        <div className="mp-row mp-news-events">
          <NewsPanel {...news} />
          <UpcomingEventsPanel service={eventsService} revision={0} />
        </div>
        <MarketTvSection />
      </main>
      <MarketChat />
    </div>
  );
}

function IndexInsights({ instrument, catalog, quotes, now }: {
  instrument: OverviewInstrument; catalog: IndexDefinition[]; quotes: readonly UpstoxQuote[]; now: number;
}) {
  const [comparison, setComparison] = useState({ id: niftyScope.id, label: niftyScope.label });
  const [period, setPeriod] = useState<MovementPeriod>('1D');
  const isIndex = instrument.kind === 'index' || instrument.kind === 'global-snapshot' || instrument.kind === 'nifty';
  const { id, label } = isIndex ? instrument : comparison;
  if (isIndex && (id !== comparison.id || label !== comparison.label)) setComparison({ id, label });
  const flags = catalog.find(item => item.id === id)?.insights;
  const scope: IndexScope = {
    id, label: id === niftyScope.id ? niftyScope.label : label,
    constituents: !!usIndexId(id) || (flags?.constituents ?? id === niftyScope.id),
    history: flags?.history ?? id === niftyScope.id,
    futuresDepth: flags?.futuresDepth ?? id === niftyScope.id,
    depthStream: flags?.depthStream ?? id === niftyScope.id,
  };
  return <IndexPanels key={id} scope={scope} quotes={quotes} now={now} period={period} remember={setPeriod} />;
}

function IndexPanels({ scope, quotes, now, period, remember }: {
  scope: IndexScope; quotes: readonly UpstoxQuote[]; now: number;
  period: MovementPeriod; remember: (period: MovementPeriod) => void;
}) {
  const marketClosed = quotes.find(quote => quote.id === scope.id)?.marketState === 'CLOSED';
  const movement = useNiftyMovement(quotes, marketClosed, scope, period, remember);
  return <div className="mp-row mp-nifty-insights">
    <NiftyMovement movement={movement} />
    <div className="mp-nifty-insight-cards">
      <MarketBreadth movement={movement} />
      <FuturesMarketDepth scope={scope} historical={Boolean(movement.range)} now={now} marketClosed={marketClosed} />
    </div>
  </div>;
}

function MarketOverview({ children, row }: { children: ReactNode; row: Ref<HTMLDivElement> }) {
  const id = useId();
  const [height, setHeight] = useState(0);

  return <div id={id} className="mp-row mp-overview" ref={row}
    style={{ '--mp-overview-extra-height': `${height}px` } as CSSProperties}>
    {children}
    <DashboardHeightHandle controls={id} label="Resize market overview cards" height={height}
      min={-92} max={480} onHeightChange={setHeight} />
  </div>;
}
