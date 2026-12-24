import { Package } from '@phosphor-icons/react';
import { formatQuotePrice, priceChangeFromPercent } from '@/features/market-pulse/marketFormat';
import type { UpstoxHistory } from '@/features/market-pulse/upstoxDataService';
import type { useBrentMarket } from '@/features/market-pulse/useBrentMarket';
import type { UpstoxRow } from '@/features/market-pulse/useUpstoxMarket';
import { ChangeIndicator, QuotePanel, type QuoteRowData, type QuoteSelection } from './QuotePanel';
import { upstoxQuoteRow } from './UpstoxQuoteRow';

export function CommoditiesPanel({ rows, brent, wtiHistory, showHistory, quotesLoading, quotesFailed, retry, selection }: {
  rows: UpstoxRow[];
  wtiHistory: UpstoxHistory;
  brent: ReturnType<typeof useBrentMarket>;
  showHistory: boolean;
  quotesLoading: boolean;
  quotesFailed: boolean;
  retry: () => void;
  selection?: QuoteSelection;
}) {
  const { quote, loading } = brent;
  const wti = rows.find((row) => row.id === 'wti');
  const failed = quotesFailed || brent.failed;
  const hasQuotes = quote?.price != null || rows.some((row) =>
    (row.group === 'crude' || row.group === 'commodities') && row.quote?.value != null);
  return (
    <QuotePanel title="Commodities" icon={<Package weight="fill" />} className="mp-commodities" selection={selection}
      message={failed ? 'Some commodity quotes are unavailable.' :
        !quotesLoading && !loading && !hasQuotes ? 'No commodity quotes available.' : undefined}
      retry={failed ? retry : undefined} rows={[
        ...(wti ? [upstoxQuoteRow(wti, { history: showHistory ? wtiHistory : undefined, loading: quotesLoading })] : []),
        brentQuoteRow(brent),
        ...rows.filter((row) => row.group === 'commodities').map((row) => upstoxQuoteRow(row, { loading: quotesLoading })),
      ]} />
  );
}

export function brentQuoteRow({ quote, status, loading, chart }: ReturnType<typeof useBrentMarket>): QuoteRowData {
  const label = quote?.displayName ?? 'Brent Crude Oil';
  const brentRow: QuoteRowData = {
    id: 'brent', label, value: '—', loading,
    freshness: { source: 'Upstox', label, status, timestamp: quote?.price == null ? null : quote.sourceTimestamp,
      session: chart?.session, details: quote?.price == null ? undefined
        : quote.source === 'CANDLE_CLOSE' ? 'Minute bar' : quote.source === 'LAST_TRADE' ? 'Last trade' : undefined },
  };
  if (quote?.price != null) {
    brentRow.unitLabel = 'USD/bbl';
    brentRow.value = formatQuotePrice(quote.price, 2, brentRow.unitLabel);
    const amount = quote.change ?? (quote.previousClose == null
      ? priceChangeFromPercent(quote.price, quote.changePercent) : quote.price - quote.previousClose);
    brentRow.change = <ChangeIndicator percent={quote.changePercent} amount={amount} arrows={false} showPlus={false} />;
    brentRow.animatePrice = true;
  }

  return brentRow;
}
