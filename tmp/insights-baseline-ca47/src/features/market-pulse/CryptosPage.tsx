import { ChartBar, CurrencyBtc, CurrencyEth, Stack } from '@phosphor-icons/react';
import { useEffect, useState } from 'react';
import { OverviewChart } from '@/components/market-pulse/OverviewChart';
import { Panel, PanelFeedback } from '@/components/market-pulse/Panel';
import { QuoteFreshness } from '@/components/market-pulse/QuoteFreshness';
import { ChangeIndicator, Sparkline, type QuoteRowData } from '@/components/market-pulse/QuotePanel';
import { Skeleton } from '@/components/market-pulse/Skeleton';
import { useRemembered, useRememberedChoice } from '@/lib/remembered';
import { useChartWorkspace } from './chartWorkspace';
import { loadUsdCryptoMetadata } from './cryptoDataService';
import { useMarketResource } from './indexDataService';
import { indexIntervals } from './indexModel';
import { createIndicator, indicatorDefinition } from './indicators/definitions';
import { formatQuotePrice, priceChangeFromPercent } from './marketFormat';
import type { OverviewInstrument } from './overviewChartData';
import { loadCandleHistory } from './spotHistory';
import { loadSpotCatalog, spotMarketDataService, type SpotCatalogMarket } from './spotMarketDataService';
import { spotTimeframes } from './tradingViewDataService';
import { useTrackedSpotMarkets } from './useTrackedSpotMarkets';
import '@/styles/market-pulse-cryptos.css';

const names: Record<string, string> = {
  BTC: 'Bitcoin', ETH: 'Ethereum', SOL: 'Solana', BNB: 'BNB', XRP: 'XRP', DOGE: 'Dogecoin', ADA: 'Cardano',
};
const summaryAssets = ['BTC', 'ETH', 'SOL', 'BNB'];
const watchlistAssets = Object.keys(names);
const spotService = { ...spotMarketDataService, loadMarkets: loadSpotCatalog };
const initialStudies = [createIndicator(indicatorDefinition('volume')!, [], 'volume')];
const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 2 });
const compactDollars = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', notation: 'compact', maximumFractionDigits: 2 });
const weekIntervals = ['1h', '15m', '1D'] as const;
type WeekInterval = typeof weekIntervals[number];

type Market = ReturnType<typeof useTrackedSpotMarkets<SpotCatalogMarket>>['rows'][number];
const pairLabel = (market: Market) => `${market.asset}/${market.quoteCurrency}`;
const instrumentId = (market: Market) => `coindcx-${market.pair}`;
const rememberedInstrument = (value: unknown) =>
  typeof value === 'string' && /^coindcx-[a-z0-9_-]+$/i.test(value) ? value : undefined;
const loadMetadata = (_key: string, signal: AbortSignal) => loadUsdCryptoMetadata(watchlistAssets, signal);
const candleStep = (interval: WeekInterval) => indexIntervals[interval] * 60_000;
const loadWeek = (key: string, signal: AbortSignal) => {
  const [pair, interval] = key.split(':') as [string, WeekInterval];
  return loadCandleHistory(`/api/v1/market/spot/${encodeURIComponent(pair)}`, { field: 'pair', value: pair },
    '1W', signal, Date.now(), { interval: interval.toLowerCase(), step: candleStep(interval) });
};

function formatPairPrice(value: number, precision: number, currency: string) {
  const price = formatQuotePrice(value, precision, currency);
  return currency === 'INR' || currency === 'USD' ? price : `${price} ${currency}`;
}

function marketPrecision({ quote, pricePrecision }: Market) {
  return pricePrecision ?? (quote && quote.value < 1
    ? Math.min(8, Math.ceil(-Math.log10(quote.value)) + 2) : 2);
}

function quoteRow(market: Market): QuoteRowData {
  const { quote, quoteCurrency, status, loading } = market;
  const precision = marketPrecision(market);
  const label = pairLabel(market);
  const change = quote?.change24h ?? null;
  return {
    id: instrumentId(market), label, loading,
    value: quote ? formatPairPrice(quote.value, precision, quoteCurrency) : '—',
    freshness: { label, status, source: 'CoinDCX', timestamp: quote?.timestamp },
    change: <ChangeIndicator percent={change} amount={quote ? priceChangeFromPercent(quote.value, change) : undefined}
      precision={precision} period="24h" arrows={false} />,
  };
}

function AssetIcon({ asset, image }: { asset: string; image?: string }) {
  const [failed, setFailed] = useState<string>();
  const [loaded, setLoaded] = useState<string>();
  const ready = image !== undefined && loaded === image;
  return <span className="mp-crypto-coin" data-asset={asset} aria-hidden="true">
    {!ready && (asset === 'BTC' ? <CurrencyBtc weight="bold" />
      : asset === 'ETH' ? <CurrencyEth weight="fill" /> : asset.slice(0, 1))}
    {image && failed !== image && <img src={image} alt="" data-loaded={ready}
      onLoad={() => setLoaded(image)} onError={() => setFailed(image)} />}
  </span>;
}

function MarketPrice({ row, loading }: { row?: QuoteRowData; loading: boolean }) {
  return loading ? <Skeleton width="5rem" /> : row?.value ?? '—';
}

function WeekTrend({ market }: { market?: Market }) {
  const interval = weekIntervals.find((value) => market?.candleIntervals.includes(value));
  const history = useMarketResource(market && interval ? `${market.pair}:${interval}` : null, loadWeek, 15 * 60_000);
  if (history.loading) return <Skeleton width="4rem" />;
  return market && interval && history.value && history.value.length > 1 ? <span role="img" aria-label={`${pairLabel(market)} seven-day price trend`}>
    <Sparkline points={history.value} maxGapMs={candleStep(interval)} />
  </span> : '—';
}

export function CryptosPage() {
  const [refresh, setRefresh] = useState(0);
  const spot = useTrackedSpotMarkets(spotService, refresh);
  const metadata = useMarketResource('crypto-metadata', loadMetadata, 5 * 60_000);
  const [selectedId, select] = useRemembered('marketPulse:cryptoInstrument:v1', rememberedInstrument, '');
  const [timeframe, onTimeframe] = useRememberedChoice('marketPulse:cryptoTimeframe:v1', spotTimeframes, '15m');
  const workspace = useChartWorkspace('marketPulse:cryptoChartWorkspace:v1');
  const markets = spot.rows;
  const defaultMarket = markets.find((market) => market.asset === 'BTC' && market.quoteCurrency === 'USDT' && market.candleIntervals.length)
    ?? markets.find((market) => market.asset === 'BTC' && market.primary)
    ?? markets.find((market) => market.asset === 'BTC') ?? markets[0];
  const selected = markets.find((market) => instrumentId(market) === selectedId) ?? defaultMarket;
  const marketFor = (asset: string) => selected?.asset === asset ? selected
    : markets.find((market) => market.asset === asset && market.quoteCurrency === defaultMarket?.quoteCurrency)
      ?? markets.find((market) => market.asset === asset);
  const watchAssets = [...new Set([...watchlistAssets, ...markets.map(({ asset }) => asset)])];
  const instruments = markets.map((market): OverviewInstrument => ({
    id: instrumentId(market), label: pairLabel(market), kind: 'spot', market,
    unit: market.quoteCurrency, precision: marketPrecision(market), quote: quoteRow(market),
  }));
  const instrument = selected && instruments.find(({ id }) => id === instrumentId(selected));
  const retry = () => setRefresh((value) => value + 1);

  useEffect(() => {
    const previous = document.title;
    document.title = 'Cryptos | Market Pulse';
    return () => { document.title = previous; };
  }, []);

  return <main className="mp-app mp-cryptos">
    <div className="mp-crypto-cards">
      {summaryAssets.map((asset) => {
        const market = marketFor(asset);
        const row = market && quoteRow(market);
        const active = market !== undefined && market.pair === selected?.pair;
        const loading = spot.loading || market?.loading === true;
        return <Panel key={asset} title={names[asset]} className="mp-crypto-summary" busy={loading}
          icon={<AssetIcon asset={asset} image={metadata.value?.get(asset)?.image} />}
          accessory={row && <QuoteFreshness {...row.freshness} />}>
          {market && <button type="button" className="mp-crypto-card-select" aria-pressed={active}
            aria-label={`Show ${names[asset]} chart`} onClick={() => select(instrumentId(market))} />}
          <div className="mp-crypto-summary-values">
            <strong><MarketPrice row={row} loading={loading} /></strong>
            {loading ? <Skeleton width="4rem" /> : row?.change ?? <ChangeIndicator percent={null} />}
          </div>
        </Panel>;
      })}
    </div>
    <div className="mp-crypto-main mp-nifty-analysis">
      {instrument ? <OverviewChart {...{ instruments, instrument, select, timeframe, workspace }} now={spot.now}
        onTimeframe={(next) => {
          const supported = spotTimeframes.find((interval) => interval === next);
          if (supported) onTimeframe(supported);
        }} studyPreference="crypto" initialStudies={initialStudies} /> :
        <Panel title="Spot chart" icon={<ChartBar weight="fill" />} className="mp-crypto-chart-empty" busy={spot.loading}>
          <PanelFeedback retry={spot.failed ? retry : undefined}>{spot.loading ? 'Loading crypto markets…'
            : spot.failed ? 'Could not load CoinDCX markets.' : 'No tracked CoinDCX spot markets.'}</PanelFeedback>
        </Panel>}
      <Panel title="Crypto Watchlist" icon={null} className="mp-crypto-watchlist" busy={spot.loading}>
        <div className="mp-crypto-table-scroll">
          <table className="mp-crypto-table" aria-label="Crypto Watchlist">
            <thead><tr><th scope="col">Asset</th><th scope="col">Price</th><th scope="col">24h</th></tr></thead>
            <tbody>{watchAssets.map((asset) => {
              const market = marketFor(asset);
              const row = market && quoteRow(market);
              return <tr key={asset} data-selected={market !== undefined && market.pair === selected?.pair}
                onClick={market ? () => select(instrumentId(market)) : undefined}>
                <th scope="row"><AssetCell {...{ asset, market }} active={market !== undefined && market.pair === selected?.pair}
                  image={metadata.value?.get(asset)?.image} select={select} /></th>
                <td><MarketPrice row={row} loading={spot.loading || market?.loading === true} /></td>
                <td><ChangeIndicator percent={market?.quote?.change24h ?? null} period="24h" arrows={false} /></td>
              </tr>;
            })}</tbody>
          </table>
        </div>
        {spot.failed && <PanelFeedback retry={retry}>Some CoinDCX quotes could not be refreshed.</PanelFeedback>}
      </Panel>
    </div>
    <Panel title="Crypto Markets" icon={<Stack />} className="mp-crypto-markets" busy={spot.loading}>
      <div className="mp-crypto-table-scroll" tabIndex={0} role="region" aria-label="Crypto markets data">
        <table className="mp-crypto-table" aria-label="Crypto Markets">
          <thead><tr><th scope="col">Asset</th><th scope="col">Price</th><th scope="col">24h</th>
            <th scope="col">24h volume</th><th scope="col">Market cap (USD)</th><th scope="col">7D</th></tr></thead>
          <tbody>{summaryAssets.map((asset) => {
            const market = marketFor(asset);
            const row = market && quoteRow(market);
            const meta = metadata.value?.get(asset);
            const volume = market?.quote?.volume24h;
            return <tr key={asset} data-selected={market !== undefined && market.pair === selected?.pair}
              onClick={market ? () => select(instrumentId(market)) : undefined}>
              <th scope="row"><AssetCell {...{ asset, market }} active={market !== undefined && market.pair === selected?.pair}
                image={meta?.image} select={select} full /></th>
              <td><MarketPrice row={row} loading={spot.loading || market?.loading === true} /></td>
              <td><ChangeIndicator percent={market?.quote?.change24h ?? null} period="24h" arrows={false} /></td>
              <td>{market && volume != null && volume >= 0 ? `${compact.format(volume)} ${market.quoteCurrency}` : '—'}</td>
              <td>{meta?.cap != null ? compactDollars.format(meta.cap) : '—'}</td>
              <td><WeekTrend market={market} /></td>
            </tr>;
          })}</tbody>
        </table>
      </div>
      <p className="mp-crypto-sources">Spot data by CoinDCX. USD market caps by CoinGecko.</p>
    </Panel>
  </main>;
}

function AssetCell({ asset, market, active, image, select, full = false }: {
  asset: string; market?: Market; active: boolean; image?: string; select: (id: string) => void; full?: boolean;
}) {
  const content = <>
    <AssetIcon {...{ asset, image }} />
    <span>{full ? names[asset] : asset}{market && <small>{full ? pairLabel(market) : market.quoteCurrency}</small>}</span>
  </>;
  return market ? <button className="mp-crypto-asset" type="button" aria-pressed={active}
    aria-label={`Show ${pairLabel(market)} chart`} onClick={(event) => { event.stopPropagation(); select(instrumentId(market)); }}>
    {content}
  </button> : <span className="mp-crypto-asset">{content}</span>;
}
