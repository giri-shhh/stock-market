import { ChartBar, Cylinder, Flame, Stack } from '@phosphor-icons/react';
import { useEffect, useState } from 'react';
import { OverviewChart } from '@/components/market-pulse/OverviewChart';
import { Panel, PanelFeedback } from '@/components/market-pulse/Panel';
import { QuoteFreshness } from '@/components/market-pulse/QuoteFreshness';
import { ChangeIndicator, Sparkline } from '@/components/market-pulse/QuotePanel';
import { Skeleton } from '@/components/market-pulse/Skeleton';
import { useRemembered, useRememberedChoice } from '@/lib/remembered';
import { useChartWorkspace } from './chartWorkspace';
import { useMarketResource } from './indexDataService';
import { createIndicator, indicatorDefinition } from './indicators/definitions';
import { formatQuotePrice, sessionDateLabel } from './marketFormat';
import { loadMcxContracts, loadMcxHistory, loadMcxQuotes, mcxIntervals, mcxProducts, mcxQuoteStatus, newerMcxQuote,
  parseMcxId, useMcxStream, type McxContract, type McxProduct, type McxQuote } from './mcxDataService';
import type { OverviewInstrument } from './overviewChartData';
import '@/styles/market-pulse-commodities.css';

const products = Object.keys(mcxProducts) as McxProduct[];
const summaryProducts = products.slice(0, 4);
const initialStudies = [createIndicator(indicatorDefinition('volume')!, [], 'volume')];
const quantity = new Intl.NumberFormat('en-IN', { notation: 'compact', maximumFractionDigits: 2 });
const pageSize = 8;
const unavailable = '—';
const emptyContracts: McxContract[] = [];
const loadWeek = (id: string, signal: AbortSignal) => loadMcxHistory(id, 'week', signal);
const precision = (contract: McxContract) => contract.tickSize === null ? 2
  : (String(contract.tickSize).split('.')[1]?.length ?? 0);
const price = (contract: McxContract, quote?: McxQuote) =>
  quote ? formatQuotePrice(quote.value, precision(contract), 'INR') : unavailable;

function CommodityIcon({ product }: { product: McxProduct }) {
  return <span className="mp-commodity-icon" data-product={product} aria-hidden="true">
    {product === 'crude-oil' ? <Cylinder size={25} />
      : product === 'natural-gas' ? <Flame size={25} weight="fill" />
      : <span className="mp-commodity-ingots"><i /><i /><i /></span>}
  </span>;
}

function WeekTrend({ contract }: { contract: McxContract }) {
  const history = useMarketResource(contract.id, loadWeek, 300_000);
  const candles = history.value?.candles;
  if (history.loading) return <Skeleton width="4rem" />;
  return candles && candles.length > 1 ? <span role="img" aria-label={`${contract.symbol} seven-day price trend`}>
    <Sparkline points={candles.map(({ start, close }) => ({ timestamp: new Date(start).toISOString(), value: close }))} />
  </span> : unavailable;
}

function ContractButton({ contract, select, active, full = false }: {
  contract: McxContract; select: (id: string) => void; active: boolean; full?: boolean;
}) {
  const label = mcxProducts[contract.product];
  return <button className="mp-commodity-contract" type="button" aria-pressed={active}
    aria-label={`Show ${label} futures expiring ${sessionDateLabel(contract.expiry)}`}
    onClick={(event) => { event.stopPropagation(); select(contract.id); }}>
    <CommodityIcon product={contract.product} />
    <span>{label}{full && ' Futures'}</span>
  </button>;
}

export function CommoditiesPage() {
  const catalog = useMarketResource('mcx-contracts', loadMcxContracts, 60_000);
  const snapshots = useMarketResource(catalog.value?.length ? 'mcx-quotes' : null, loadMcxQuotes, 30_000);
  const [selectedId, select] = useRemembered('marketPulse:commoditiesInstrument:v1', parseMcxId, '');
  const [timeframe, setTimeframe] = useRememberedChoice<import('./indexModel').IndexInterval>('marketPulse:commoditiesTimeframe:v1', mcxIntervals, '15m');
  const workspace = useChartWorkspace('marketPulse:commoditiesChartWorkspace:v1');
  const [tablePage, setTablePage] = useState(0);
  const [now, setNow] = useState(Date.now);
  const contracts = catalog.value ?? emptyContracts;
  const defaults = new Map(contracts.filter((contract) => contract.frontMonth).map((contract) => [contract.product, contract]));
  const selected = contracts.find((contract) => contract.id === selectedId) ?? defaults.get('gold')
    ?? defaults.values().next().value ?? contracts[0];
  const live = useMcxStream(selected?.id);
  const quoteFor = (contract: McxContract) => newerMcxQuote(snapshots.value?.quotes.get(contract.id),
    contract.id === selected?.id ? live?.quote : undefined);
  const freshness = (contract: McxContract, quote?: McxQuote) => ({
    source: 'Upstox', label: mcxProducts[contract.product], timestamp: quote?.timestamp,
    status: mcxQuoteStatus(quote, snapshots.value?.market ?? 'UNKNOWN', now, contract.id === selected?.id ? live : undefined),
  });
  const contractFor = (product: McxProduct) => selected?.product === product ? selected : defaults.get(product);
  const ordered = [...contracts].sort((left, right) => Number(right.frontMonth) - Number(left.frontMonth)
    || products.indexOf(left.product) - products.indexOf(right.product) || left.expiry.localeCompare(right.expiry));
  const page = Math.min(tablePage, Math.max(0, Math.ceil(ordered.length / pageSize) - 1));
  const offset = page * pageSize;
  const instruments = ordered.map((contract): OverviewInstrument => {
    const quote = quoteFor(contract);
    const name = mcxProducts[contract.product];
    return { kind: 'mcx', id: contract.id, label: `${name} Futures`, selectorLabel: `${name} · ${sessionDateLabel(contract.expiry)}`,
      contract, live: contract.id === selected?.id ? live : undefined, unit: contract.unit, precision: precision(contract),
      quote: { id: contract.id, label: name, value: price(contract, quote), freshness: freshness(contract, quote),
        change: <ChangeIndicator percent={quote?.changePercent ?? null} arrows={false} /> } };
  });
  const instrument = instruments.find(({ id }) => id === selected?.id);

  useEffect(() => {
    const previous = document.title;
    document.title = 'Commodities | Market Pulse';
    const timer = setInterval(() => setNow(Date.now()), 15_000);
    return () => { document.title = previous; clearInterval(timer); };
  }, []);

  return <main className="mp-app mp-commodities">
    <div className="mp-commodity-cards">
      {summaryProducts.map((product) => {
        const contract = contractFor(product);
        const quote = contract && quoteFor(contract);
        const loading = catalog.loading || Boolean(contract && !quote && snapshots.loading);
        return <Panel key={product} title={mcxProducts[product]} className="mp-commodity-card" busy={loading}
          icon={<CommodityIcon product={product} />} accessory={contract && <QuoteFreshness {...freshness(contract, quote)} />}>
          {contract && <button type="button" className="mp-commodity-card-select" aria-pressed={contract.id === selected?.id}
            aria-label={`Show ${mcxProducts[product]} chart`} onClick={() => select(contract.id)} />}
          <div className="mp-commodity-card-values">
            <strong>{loading ? <Skeleton width="5rem" /> : contract ? price(contract, quote) : unavailable}</strong>
            {loading ? <Skeleton width="3.5rem" /> : <ChangeIndicator percent={quote?.changePercent ?? null} arrows={false} />}
          </div>
        </Panel>;
      })}
    </div>
    <div className="mp-commodity-main mp-nifty-analysis">
      {instrument ? <OverviewChart {...{ instruments, instrument, select, timeframe, workspace, now }}
        onTimeframe={setTimeframe} studyPreference="commodities" initialStudies={initialStudies}
        drawingPreference="marketPulse:commoditiesDrawings:v1" />
        : <Panel title="MCX Futures chart" icon={<ChartBar weight="fill" />} className="mp-commodity-chart-empty" busy={catalog.loading}>
          <PanelFeedback retry={catalog.failed ? catalog.retry : undefined}>
            {catalog.loading ? 'Loading MCX futures…' : catalog.failed ? 'Could not load Upstox MCX futures.'
              : 'No eligible MCX futures contracts.'}
          </PanelFeedback>
        </Panel>}
      <Panel title="Commodity Watchlist" icon={null} className="mp-commodity-watchlist" busy={catalog.loading || snapshots.loading}>
        <div className="mp-commodity-scroll">
          <table className="mp-commodity-table" aria-label="Commodity Watchlist">
            <thead><tr><th scope="col">Contract</th><th scope="col">Price</th><th scope="col">Change</th></tr></thead>
            <tbody>{products.map((product) => {
              const contract = contractFor(product);
              if (!contract && !catalog.loading) return null;
              const quote = contract && quoteFor(contract);
              const active = Boolean(contract && contract.id === selected?.id);
              return <tr key={product} data-selected={active} onClick={contract ? () => select(contract.id) : undefined}>
                <th scope="row">{contract ? <ContractButton {...{ contract, select, active }} />
                  : <span className="mp-commodity-contract"><CommodityIcon product={product} />{mcxProducts[product]}</span>}</th>
                <td>{quote && contract ? price(contract, quote) : catalog.loading || snapshots.loading ? <Skeleton width="4rem" /> : unavailable}</td>
                <td><ChangeIndicator percent={quote?.changePercent ?? null} arrows={false} /></td>
              </tr>;
            })}</tbody>
          </table>
        </div>
        {snapshots.failed && <PanelFeedback retry={snapshots.retry}>Upstox quotes could not be refreshed.</PanelFeedback>}
        {!contracts.length && !catalog.loading && <PanelFeedback>No MCX watchlist quotes.</PanelFeedback>}
      </Panel>
    </div>
    <Panel title="Commodity Futures" icon={<Stack size={21} />} className="mp-commodity-futures" busy={catalog.loading || snapshots.loading}
      accessory={ordered.length > pageSize && <div className="mp-commodity-pagination">
        <button type="button" aria-label="Previous contracts" disabled={!page} onClick={() => setTablePage(page - 1)}>‹</button>
        <span>{offset + 1}–{Math.min(offset + pageSize, ordered.length)} of {ordered.length}</span>
        <button type="button" aria-label="Next contracts" disabled={offset + pageSize >= ordered.length}
          onClick={() => setTablePage(page + 1)}>›</button>
      </div>}>
      <div className="mp-commodity-scroll" tabIndex={0} role="region" aria-label="Commodity futures data">
        <table className="mp-commodity-table" aria-label="Commodity Futures">
          <thead><tr><th scope="col">Contract</th><th scope="col">Expiry</th><th scope="col">Price</th>
            <th scope="col">Change</th><th scope="col">Volume</th><th scope="col">Open Interest</th><th scope="col">7D</th></tr></thead>
          <tbody>{ordered.slice(offset, offset + pageSize).map((contract) => {
            const quote = quoteFor(contract);
            const active = contract.id === selected?.id;
            return <tr key={contract.id} data-selected={active} onClick={() => select(contract.id)}>
              <th scope="row"><ContractButton {...{ contract, select, active }} full /></th>
              <td><time dateTime={contract.expiry}>{sessionDateLabel(contract.expiry)}</time></td>
              <td>{price(contract, quote)}</td>
              <td><ChangeIndicator percent={quote?.changePercent ?? null} arrows={false} /></td>
              <td>{quote?.volume == null ? unavailable : quantity.format(quote.volume)}</td>
              <td>{quote?.openInterest == null ? unavailable : quantity.format(quote.openInterest)}</td>
              <td><WeekTrend contract={contract} /></td>
            </tr>;
          })}</tbody>
        </table>
      </div>
      {!contracts.length && <PanelFeedback>{catalog.loading ? 'Loading contracts…' : 'No contracts to display.'}</PanelFeedback>}
    </Panel>
  </main>;
}
