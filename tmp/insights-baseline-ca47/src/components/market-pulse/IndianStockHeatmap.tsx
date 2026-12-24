import { stockUrl } from '@/features/market-pulse/stockDataService';
import { heatmapChange, useHeatmapHistory } from '@/features/market-pulse/heatmapHistory';
import { istDate } from '@/features/market-pulse/marketFormat';
import type { MarketRange } from '@/features/market-pulse/marketTypes';
import { quoteTimestamp } from '@/features/market-pulse/quoteFreshness';
import type { UpstoxDataService } from '@/features/market-pulse/upstoxDataService';
import type { UpstoxRow } from '@/features/market-pulse/useUpstoxMarket';
import { StockHeatmap } from './StockHeatmap';

const rupees = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' });

export function IndianStockHeatmap({ rows, range, loadHistory, revision, loading, failed, retry }: {
  rows: Extract<UpstoxRow, { group: 'indian-stocks' }>[];
  range: MarketRange;
  loadHistory?: UpstoxDataService['loadStockHistory'];
  revision: number;
  loading: boolean;
  failed: boolean;
  retry: () => void;
}) {
  const nseRows = rows.filter((row) => !row.quote?.instrumentKey || row.quote.instrumentKey.startsWith('NSE_EQ|'));
  const history = useHeatmapHistory(loadHistory, range,
    nseRows.filter(({ quote }) => quote?.value != null).map(({ id }) => id), revision);
  const tiles = nseRows.map((row) => {
    const { quote, id, label, name, status } = row;
    const timestamp = quote?.value == null ? null : quoteTimestamp(quote.timestamp);
    const session = quote?.value == null ? null : quote.session ?? (timestamp === null ? null : istDate.format(timestamp));
    return {
      id, label, name, session, timestamp, status, href: stockUrl(`nse-${id}`),
      price: quote?.value == null ? undefined : rupees.format(quote.value),
      changePercent: quote?.value == null ? null
        : heatmapChange(range, quote.sessionChangePercent, quote.value, timestamp, history[id]),
    };
  });
  const hasQuotes = tiles.some((tile) => tile.price !== undefined);
  return <StockHeatmap title="Indian Stock Heatmap" currency="INR" source="Upstox" range={range} tiles={tiles}
    loading={loading && !hasQuotes} failed={failed} empty={!hasQuotes} retry={retry}
    attribution={hasQuotes
      && <small className="mp-watchlist-attribution">Data provided by <a href="https://upstox.com">Upstox</a></small>} />;
}
