import { QuoteFreshness } from '@/components/market-pulse/QuoteFreshness';
import { Range } from './IndexAnalysis';
import { IndexMessage, IndexPanel, IndexTime, price, quantity } from './IndexPanels';
import { sessionDateLabel } from './marketFormat';
import type { QuoteStatus } from './quoteFreshness';
import { parseActions, parseBook, parseFinancials, parseMetrics, parseStats, parseStockNews,
  stockUrl, useStockResource, type StockListing } from './stockDataService';
import type { UpstoxQuote } from './upstoxDataService';

export function StockStats({ id, quote }: { id: string; quote?: UpstoxQuote }) {
  const { value: stats } = useStockResource(id, 'stats', parseStats, 25_000);
  const matched = stats?.session && stats.session === quote?.session ? stats : undefined;
  const yearly = stats?.yearLow != null && stats.yearHigh != null && stats.yearLow <= stats.yearHigh;
  return <dl className={`mp-index-stats mp-stock-stats${yearly ? ' mp-stock-stats--year' : ''}`}>
    <div><dt>Open</dt><dd>{price(matched?.open)}</dd></div>
    <div><dt>Previous close</dt><dd>{price(quote?.previousClose)}</dd></div>
    <Range label="Day range" low={matched?.low} high={matched?.high} current={quote?.value} />
    {yearly && <Range label="52-week range" low={stats.yearLow} high={stats.yearHigh} current={quote?.value} />}
    <div><dt>Volume</dt><dd>{quantity(matched?.volume)}</dd></div>
  </dl>;
}

export function StockDepth({ stock, book, status, loading }: {
  stock: StockListing; book?: ReturnType<typeof parseBook>; status: QuoteStatus; loading: boolean;
}) {
  const count = Math.max(book?.bids.length ?? 0, book?.asks.length ?? 0);
  const bid = book?.bids[0]?.price, ask = book?.asks[0]?.price;
  const spread = bid != null && ask != null && ask >= bid ? ask - bid : null;
  return <IndexPanel title={`Market depth · ${stock.exchange} Equity`}>
    {book && count ? <>
      <div className="mp-index-table-scroll" role="region" aria-label={`${stock.symbol} cash order book`} tabIndex={0}>
        <table className="mp-index-table mp-stock-book">
          <thead><tr><th scope="col">Bid (₹)</th><th scope="col">Qty</th><th scope="col">Ask (₹)</th><th scope="col">Qty</th></tr></thead>
          <tbody>{Array.from({ length: count }, (_, i) => <tr key={i}>
            <td className="mp-up">{price(book.bids[i]?.price)}</td><td>{quantity(book.bids[i]?.quantity)}</td>
            <td className="mp-down">{price(book.asks[i]?.price)}</td><td>{quantity(book.asks[i]?.quantity)}</td>
          </tr>)}</tbody>
        </table>
      </div>
      <div className="mp-index-source">
        <span>Spread {spread === null ? '—' : `₹${price(spread)}`}</span>
        <span><QuoteFreshness label={`${stock.symbol} cash depth`} source="Upstox" status={status} timestamp={book.timestamp} />
          {' '}{status} · Upstox {book.live ? 'feed' : 'snapshot'} <IndexTime timestamp={book.timestamp} /></span>
      </div>
    </> : <IndexMessage>{loading ? 'Loading market depth…' : 'Cash market depth unavailable from Upstox.'}</IndexMessage>}
  </IndexPanel>;
}

const metricLabels = ['Market cap', 'P/E', 'EPS (TTM)', 'ROE', 'Dividend yield', 'Debt / equity'];

export function Fundamentals({ id }: { id: string }) {
  const { value, loading } = useStockResource(id, 'fundamentals', parseMetrics);
  const ratios = value?.filter((metric) => metric.label !== 'Market cap');
  return <IndexPanel title="Fundamentals">
    {value?.length ? <>
      <dl className="mp-stock-readings">{metricLabels.map((label) => {
        const metric = value.find((item) => item.label === label);
        return <div key={label}><dt>{label}</dt><dd>{metric?.value ?? '—'}
          {metric?.period && <small>{label === 'Market cap' && 'NSE close · '}{metric.period}</small>}</dd></div>;
      })}</dl>
      {ratios?.length ? <div className="mp-index-source">Upstox key ratios {ratios.some(({ period }) => !period) && '· Reporting period unavailable'}
        {' · '}Retrieved <IndexTime timestamp={ratios[0].fetchedAt} /></div> : null}
    </> : <IndexMessage>{loading ? 'Loading fundamentals…' : 'Fundamentals unavailable.'}</IndexMessage>}
  </IndexPanel>;
}

export function Financials({ id, preview = false }: { id: string; preview?: boolean }) {
  const { value, loading } = useStockResource(id, 'financials', parseFinancials);
  const recent = value?.slice(0, 4).reverse() ?? [];
  const numbers = recent.flatMap(({ revenue, netProfit }) => [revenue, netProfit]);
  const min = Math.min(0, ...numbers), max = Math.max(0, ...numbers);
  const span = max - min || 1;
  const zero = 100 * -min / span;
  return <IndexPanel title="Quarterly financials (₹ crore)" href={preview ? stockUrl(id, 'financials') : undefined}>
    {recent.length ? <>
      <div className="mp-index-source">Upstox income statement · Consolidated</div>
      <div className="mp-stock-financial-legend"><span>Revenue</span><span>Net profit</span></div>
      <div className="mp-stock-financial-chart" role="group" aria-label="Quarterly revenue and net profit">
        {recent.map(({ periodEnd, revenue, netProfit }) => <div key={periodEnd}>
          <div className="mp-stock-financial-bars" style={{ backgroundPositionY: `${100 - zero}%` }}>
            {[revenue, netProfit].map((value, index) => <div key={index} className={index ? 'mp-stock-profit' : 'mp-stock-revenue'}
              role="img" aria-label={`${index ? 'Net profit' : 'Revenue'} for ${sessionDateLabel(periodEnd)}: ${quantity(value)} crore`}
              style={{ bottom: `${zero + Math.min(0, value * 100 / span)}%`, height: `${Math.abs(value) * 100 / span}%` }} />)}
          </div>
          <small>{sessionDateLabel(periodEnd)}</small>
        </div>)}
      </div>
      {!preview && <div className="mp-index-table-scroll" role="region" aria-label="Quarterly income statement" tabIndex={0}>
        <table className="mp-index-table"><thead><tr><th>Quarter ended</th><th>Revenue (₹ crore)</th><th>Net profit (₹ crore)</th></tr></thead>
          <tbody>{value?.map(({ periodEnd, revenue, netProfit }) => <tr key={periodEnd}>
            <th scope="row"><time dateTime={periodEnd}>{sessionDateLabel(periodEnd)}</time></th>
            <td>{price(revenue)}</td><td>{price(netProfit)}</td>
          </tr>)}</tbody>
        </table>
      </div>}
    </> : <IndexMessage>{loading ? 'Loading quarterly results…' : 'Consolidated quarterly results unavailable from Upstox.'}</IndexMessage>}
  </IndexPanel>;
}

export function CorporateActions({ id, preview = false }: { id: string; preview?: boolean }) {
  const { value, loading } = useStockResource(id, 'corporate-actions', parseActions);
  return <IndexPanel title="Corporate events" href={preview ? stockUrl(id, 'corporate-actions') : undefined}>
    {value?.length ? <>
      <div className="mp-index-source">Upstox corporate actions</div>
      <ul className="mp-stock-events">{value.slice(0, preview ? 3 : undefined).map(({ name, effectiveDate, details }, index) =>
        <li key={`${name}/${effectiveDate}/${index}`}>
          <div><strong>{name}</strong>{effectiveDate && <time dateTime={effectiveDate}>Ex / effective date · {sessionDateLabel(effectiveDate)}</time>}</div>
          {!preview && <dl>{details.map(({ label, value }, i) => <div key={`${label}/${i}`}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>}
        </li>)}</ul>
    </> : <IndexMessage>{loading ? 'Loading corporate events…' : 'No corporate events available from Upstox.'}</IndexMessage>}
  </IndexPanel>;
}

export function StockNews({ id }: { id: string }) {
  const { value, loading } = useStockResource(id, 'news', parseStockNews, 300_000);
  return <IndexPanel title="Company news">
    {value?.length ? <ul className="mp-stock-events">{value.map(({ title, url, publisher, publishedAt }) =>
      <li key={url}><div><a href={url} target="_blank" rel="noreferrer">{title}</a></div>
        <small>{publisher} · <IndexTime timestamp={publishedAt} /></small></li>)}</ul>
      : <IndexMessage>{loading ? 'Loading company news…' : 'No company news available.'}</IndexMessage>}
  </IndexPanel>;
}
