import { useEffect, useId, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { ArrowSquareOut } from '@phosphor-icons/react';
import { MarketLink } from '@/components/chrome/MarketLink';
import { IntradayChart } from '@/components/market-pulse/NiftyChartPanel';
import { ChangeIndicator } from '@/components/market-pulse/QuotePanel';
import { IndexBreadcrumb, IndexMessage, IndexTime, price } from './IndexPanels';
import { IndicesMap } from './IndicesMap';
import { indexUrl, parseBars, useIndexResource, useUpstoxResource, type IndexDefinition } from './indexDataService';
import { countryMarkets, dayMove, marketRegions, marketStateLabel, quoteStatus,
  type CountryMarket, type IndexMarket, type MarketRegion } from './indicesMarkets';
import { istDate, sessionDateLabel } from './marketFormat';
import { parseHistory, upstoxDataService } from './upstoxDataService';
import { useUpstoxMarket } from './useUpstoxMarket';
import '@/styles/market-pulse-indices.css';

const parseNiftyHistory = (data: unknown) => parseHistory(data, 'nifty-50');

function SelectedIntraday({ market }: { market: IndexMarket }) {
  const { index, row, label } = market;
  const shared = useUpstoxResource(index.sharedCandles ? `/${index.id}/candles` : null, parseNiftyHistory, 60_000);
  const minute = useIndexResource(index.sharedCandles ? null : `/${index.id}/minute`, parseBars, 45_000);
  const candles = index.sharedCandles ? shared.value?.candles : minute.value;
  const loading = index.sharedCandles ? shared.loading : minute.loading;
  const failed = index.sharedCandles ? shared.failed : minute.failed;
  const session = shared.value?.session ?? (candles?.length ? istDate.format(candles[candles.length - 1].start) : null);
  return <div className="mp-indices-intraday">
    {candles?.length ? <>
      <IntradayChart key={session} candles={candles} label={label} change={dayMove(market)} compact />
      <p className="mp-indices-chart-date">{session && <span>{sessionDateLabel(session)} · IST</span>}
        {failed && <span className="mp-index-warning">History refresh failed</span>}
        {row.quote?.session && session && session < row.quote.session && <span>Previous session</span>}
      </p>
    </> : <IndexMessage>{loading ? 'Loading intraday history…' : 'Intraday history unavailable.'}</IndexMessage>}
  </div>;
}

function CountryFlag({ code }: { code: CountryMarket['code'] }) {
  return <span aria-hidden="true" className="mp-indices-flag" data-country={code} />;
}

function CountryPanel({ country, active, quotesLoaded, onSelect }: {
  country: CountryMarket; active: IndexMarket; quotesLoaded: boolean; onSelect: (market: IndexMarket) => void;
}) {
  const { index, row, label } = active;
  const quote = row.quote;
  const status = quoteStatus(active, quotesLoaded);
  const marketState = marketStateLabel(active);
  const heading = useId();
  return <section className="mp-indices-panel" aria-labelledby={heading}>
    <header className="mp-indices-country-heading">
      <div><CountryFlag code={country.code} /><h2 id={heading}>{country.name}</h2></div>
      <div className="mp-indices-badges">
        {marketState && marketState !== status && <span className="mp-indices-market-status">{marketState}</span>}
        <span className="mp-indices-market-status" data-status={status}>{status}</span>
      </div>
    </header>
    <div className="mp-indices-quote">
      <div className="mp-indices-quote-heading">
        <h3>{label}</h3>
        {index.tabs.length > 0 && <MarketLink href={indexUrl(index.id)} className="mp-indices-open-chart">
          Open chart <ArrowSquareOut aria-hidden="true" size={14} />
        </MarketLink>}
      </div>
      <div className="mp-indices-headline">
        <strong>{price(quote?.value)}</strong>
        <ChangeIndicator percent={dayMove(active)} amount={quote?.value == null ? undefined : quote.sessionChange ?? undefined} />
      </div>
      {index.id === 'gift-nifty' && <p className="mp-indices-contract" title={quote?.instrumentKey}>
        Index futures · {index.exchange ?? 'NSE IX'}{quote?.contractSymbol && ` · ${quote.contractSymbol}`}
        {quote?.expiry && ` · Expires ${sessionDateLabel(quote.expiry)}`}
      </p>}
    </div>
    <SelectedIntraday key={index.id} market={active} />
    <div className="mp-indices-table">
      <h3>All indices</h3>
      <table aria-label={`${country.name} indices`}>
        <thead><tr><th scope="col">Index</th><th scope="col">Last</th><th scope="col">Day %</th></tr></thead>
        <tbody>
          {country.indices.map((market) => {
            const id = market.index.id;
            const status = quoteStatus(market, quotesLoaded);
            return <tr key={id} data-active={id === index.id} onClick={() => onSelect(market)}>
              <th scope="row"><button type="button" aria-pressed={id === index.id}>
                {market.label}{id === 'gift-nifty' && <small>Futures · NSE IX</small>}
              </button></th>
              <td>{price(market.row.quote?.value)}</td>
              <td><ChangeIndicator percent={dayMove(market)} /><span className="mp-sr-only">, {status}</span></td>
            </tr>;
          })}
        </tbody>
      </table>
    </div>
    <footer className="mp-indices-panel-footer">
      <span>Last updated {quote?.timestamp ? <IndexTime timestamp={quote.timestamp} /> : '—'}</span>
      <span>Upstox{quote?.session && ` · Quote session ${sessionDateLabel(quote.session)}`}</span>
    </footer>
  </section>;
}

export default function IndicesPage({ catalog, catalogLoading }: { catalog: IndexDefinition[]; catalogLoading: boolean }) {
  const [params, setParams] = useSearchParams();
  const [now, setNow] = useState(Date.now);
  const [picked, setPicked] = useState<{ country: CountryMarket['code']; index: string }>();
  const { rows, quotesLoaded } = useUpstoxMarket(upstoxDataService, 0, now, 'quotes');
  const markets = countryMarkets(catalog, rows);
  const requestedRegion = params.get('region') ?? '';
  const requestedCountry = params.get('country');
  const region = Object.hasOwn(marketRegions, requestedRegion) && markets.some((country) => country.region === requestedRegion)
    ? requestedRegion as MarketRegion : 'all';
  const visible = markets.filter((country) => region === 'all' || country.region === region);
  const country = visible.find(({ code }) => code === requestedCountry?.toUpperCase()) ?? visible[0];
  const active = country && ((picked?.country === country.code && country.indices.find(({ index }) => index.id === picked.index))
    || country.benchmarkMarket || country.indices[0]);

  useEffect(() => {
    const previous = document.title;
    document.title = 'Indices | Market Pulse';
    const timer = setInterval(() => setNow(Date.now()), 5_000);
    return () => { document.title = previous; clearInterval(timer); };
  }, []);

  const countryCode = country?.code;
  useEffect(() => {
    if (catalogLoading || !countryCode || (requestedCountry === countryCode && requestedRegion === (region === 'all' ? '' : region))) return;
    setParams((previous) => {
      const next = new URLSearchParams(previous);
      next.set('country', countryCode);
      if (region === 'all') next.delete('region');
      else next.set('region', region);
      return next;
    }, { replace: true });
  }, [catalogLoading, countryCode, region, requestedCountry, requestedRegion, setParams]);

  const selectCountry = (next: CountryMarket) => {
    if (next.code === countryCode) return;
    setPicked(undefined);
    const query = new URLSearchParams(params);
    query.set('country', next.code);
    setParams(query);
  };

  return <main className="mp-app mp-index mp-indices" aria-label="Indices">
    <IndexBreadcrumb />
    {country && active ? <div className="mp-indices-layout">
      <IndicesMap markets={markets} region={region} selected={country.code} quotesLoaded={quotesLoaded}
        onSelect={selectCountry} />
      <CountryPanel country={country} active={active} quotesLoaded={quotesLoaded}
        onSelect={({ index }) => setPicked({ country: country.code, index: index.id })} />
    </div> : <IndexMessage>{catalogLoading ? 'Loading markets…' : 'No markets configured.'}</IndexMessage>}
  </main>;
}
