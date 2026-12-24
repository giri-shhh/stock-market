import { Dropdown } from '@/components/common/Dropdown';
import { useEffect, useState } from 'react';
import { MarketLink } from '@/components/chrome/MarketLink';
import { ChangeIndicator } from '@/components/market-pulse/QuotePanel';
import { IndexMessage, IndexPanel, price } from './IndexPanels';
import { useUpstoxResource } from './indexDataService';
import { parseStocks, stockUrl } from './stockDataService';
import { parseQuotes } from './upstoxDataService';

import '@/styles/market-screener.css';

export function ScreenerPage() {
  useEffect(() => {
    const previous = document.title;
    document.title = 'Screener | Market Pulse';
    return () => { document.title = previous; };
  }, []);

  const [search, setSearch] = useState('');
  const [exchange, setExchange] = useState('');
  const [derivativesOnly, setDerivativesOnly] = useState(false);
  const [movement, setMovement] = useState('');
  const directory = useUpstoxResource('/stocks', parseStocks, 300_000);
  const snapshot = useUpstoxResource('', parseQuotes, 60_000);
  const quotes = new Map(snapshot.value?.quotes.map((quote) => [quote.id, quote]));
  const term = search.trim().toLowerCase();
  const rows = (directory.value ?? [])
    .filter((stock) => (!exchange || stock.exchange === exchange) && (!derivativesOnly || stock.derivatives)
      && `${stock.symbol} ${stock.name ?? ''}`.toLowerCase().includes(term))
    .map((stock) => {
      const quote = quotes.get(stock.quoteId);
      const quoteMatchesListing = quote?.instrumentKey
        ? quote.instrumentKey.startsWith(`${stock.exchange}_EQ|`) : stock.exchange === 'NSE';
      return { stock, quote: quoteMatchesListing ? quote : undefined };
    })
    .filter(({ quote }) => !movement
      || (quote?.sessionChangePercent != null && (movement === 'up' ? quote.sessionChangePercent > 0 : quote.sessionChangePercent < 0)));

  return <main className="mp-app mp-screener" aria-labelledby="mp-screener-title">
    <IndexPanel title="Configured Indian equities">
      <div className="mp-index-toolbar">
        <label>Search <input type="search" placeholder="Symbol or company" value={search}
          onChange={(event) => setSearch(event.target.value)} /></label>
        <label>Exchange
          <Dropdown value={exchange} onChange={(event) => setExchange(event.target.value)}>
            <option value="">All exchanges</option><option value="NSE">NSE</option><option value="BSE">BSE</option>
          </Dropdown>
        </label>
        <label>Session move
          <Dropdown value={movement} onChange={(event) => setMovement(event.target.value)}>
            <option value="">All stocks</option><option value="up">Gainers</option><option value="down">Losers</option>
          </Dropdown>
        </label>
        <label><input type="checkbox" checked={derivativesOnly} onChange={(event) => setDerivativesOnly(event.target.checked)} /> F&amp;O only</label>
      </div>
      {rows.length > 0 ? <div className="mp-index-table-scroll" role="region" aria-label="Screening results" tabIndex={0}>
        <table className="mp-index-table">
          <thead><tr><th scope="col">Stock</th><th scope="col">Exchange</th><th scope="col">Last price (INR)</th>
            <th scope="col">Session change</th></tr></thead>
          <tbody>{rows.map(({ stock, quote }) => <tr key={stock.id}>
            <th scope="row"><MarketLink href={stockUrl(stock.id)}>{stock.symbol}</MarketLink>
              {stock.name && <small>{stock.name}</small>}</th>
            <td>{stock.exchange}</td>
            <td>{price(quote?.value)}</td>
            <td><ChangeIndicator percent={quote?.sessionChangePercent ?? null} arrows={false} /></td>
          </tr>)}</tbody>
        </table>
      </div> : <IndexMessage>
        {directory.loading ? 'Loading stocks…'
          : directory.failed && !directory.value ? 'Stock directory unavailable.'
            : movement && snapshot.loading ? 'Loading quotes…'
              : movement && snapshot.failed && !snapshot.value ? 'Stock quotes unavailable.'
                : 'No matching stocks.'}
      </IndexMessage>}
    </IndexPanel>
  </main>;
}
