import { useMemo, useState } from 'react';
import { loadForexQuotes } from './forexDataService';
import { useMarketResource } from './indexDataService';
import { sessionDateLabel } from './marketFormat';
import { loadMcxContracts, mcxProducts } from './mcxDataService';
import type { OverviewInstrument } from './overviewChartData';
import { loadSpotCatalog } from './spotMarketDataService';
import { useStockCatalog } from './stockDataService';
import { usSearch, type UsInstrument } from './usMarket';

const loadPairs = (_key: string, signal: AbortSignal) => loadSpotCatalog(signal);
const ticker = /^[A-Z][A-Z0-9]{0,9}([.-][A-Z0-9]{1,4})?$/;

export function usChartInstrument(usAsset: UsInstrument): OverviewInstrument {
  const label = usAsset.symbol;
  return { id: 'us-' + label.toLowerCase(), label, selectorLabel: label + ' · US', kind: 'us-stock',
    unit: 'USD', precision: 2, usAsset };
}

export async function searchUsCharts(query: string, signal: AbortSignal) {
  const results = await usSearch(query, signal);
  return results.filter(row => ticker.test(row.symbol)).map(usChartInstrument);
}

// Keep the large directories out of initial dashboard loads. Restored charts need them before the picker opens.
export function useChartCatalog(selected: string[]) {
  const [opened, setOpened] = useState(false);
  const [chosen, setChosen] = useState<OverviewInstrument[]>([]);
  const stocks = useStockCatalog(opened || selected.some(id => /^(nse-|bse-|isin-)/.test(id)));
  const spot = useMarketResource(opened || selected.some(id => id.startsWith('coindcx-')) ? 'spot' : null, loadPairs);
  const mcx = useMarketResource(opened || selected.some(id => id.startsWith('mcx-')) ? 'mcx' : null, loadMcxContracts, 3_600_000);
  const forex = useMarketResource(opened || selected.some(id => /^[a-z]{3}-[a-z]{3}$/.test(id) && id !== 'usd-inr')
    ? 'forex' : null, loadForexQuotes);
  const directory = useMemo(() => {
    const entries = new Map<string, OverviewInstrument>();
    for (const listing of stocks.value ?? []) {
      const { quoteId, symbol, exchange } = listing;
      // Preserve the existing drawing and workspace IDs for NSE watchlist stocks.
      const id = exchange === 'NSE' ? quoteId : listing.id;
      entries.set(id, { kind: 'equity', id, label: symbol, selectorLabel: symbol + ' · ' + exchange,
        listing, row: { id: quoteId, label: symbol, group: 'indian', status: 'Unavailable' }, unit: 'INR', precision: 2 });
    }
    for (const market of spot.value ?? []) {
      if (!market.candleIntervals.length) continue;
      const id = 'coindcx-' + market.pair;
      entries.set(id, { kind: 'spot', id, label: market.asset + '/' + market.quoteCurrency, market,
        unit: market.quoteCurrency, precision: market.pricePrecision ?? 2 });
    }
    for (const contract of mcx.value ?? []) {
      const name = mcxProducts[contract.product];
      entries.set(contract.id, { kind: 'mcx', id: contract.id, label: name + ' Futures', contract, stream: true,
        selectorLabel: name + ' · ' + sessionDateLabel(contract.expiry), unit: contract.unit,
        precision: contract.tickSize == null ? 2 : String(contract.tickSize).split('.')[1]?.length ?? 0 });
    }
    for (const pair of forex.value ?? []) {
      entries.set(pair.id, { kind: 'forex', id: pair.id, label: pair.label, pair, unit: pair.currency, precision: pair.precision });
    }
    return entries;
  }, [stocks.value, spot.value, mcx.value, forex.value]);

  const sources = [stocks, spot, mcx, forex];
  const search = {
    open() {
      setOpened(true);
      for (const source of sources) if (source.failed) source.retry();
    },
    loading: sources.some(source => source.loading),
    failed: sources.some(source => source.failed),
    remember(item: OverviewInstrument) {
      if (item.kind === 'us-stock') setChosen(previous => [item, ...previous.filter(row => row.id !== item.id)]);
    },
  };

  function merge(base: OverviewInstrument[]) {
    const result = new Map(base.map(item => [item.id, item]));
    for (const item of chosen) result.set(item.id, item);
    for (const id of selected) {
      if (!id.startsWith('us-') || result.has(id)) continue;
      const symbol = id.slice(3).toUpperCase();
      if (ticker.test(symbol)) result.set(id, usChartInstrument({ symbol }));
    }
    for (const [id, item] of directory) {
      const current = result.get(id);
      if (current?.kind === 'equity' && item.kind === 'equity') result.set(id, { ...item, row: current.row });
      else if (!current || current.kind === 'demo' || current.kind === 'usd-inr') result.set(id, item);
    }
    return [...result.values()];
  }
  return { merge, search };
}

export type ChartSearch = ReturnType<typeof useChartCatalog>['search'];
