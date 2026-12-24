import { MarketLink } from '@/components/chrome/MarketLink';
import { formatQuotePrice, priceChangeFromPercent } from '@/features/market-pulse/marketFormat';
import type { UpstoxHistory } from '@/features/market-pulse/upstoxDataService';
import type { UpstoxRow } from '@/features/market-pulse/useUpstoxMarket';
import { ChangeIndicator, QuoteRow, type QuoteRowData } from './QuotePanel';
import { QuoteFreshness, type QuoteFreshnessDetails } from './QuoteFreshness';

function quoteFreshness(row: UpstoxRow, session?: string | null): QuoteFreshnessDetails {
  return { label: row.label, source: 'Upstox', status: row.status, details: row.quote?.contractSymbol,
    timestamp: row.quote?.value == null ? null : row.quote.timestamp, session };
}

export function UpstoxQuoteTime({ row, session }: { row: UpstoxRow; session?: string | null }) {
  return <QuoteFreshness {...quoteFreshness(row, session)} />;
}

export function upstoxQuoteRow(row: UpstoxRow, { history, href, overview = true, loading }: {
  history?: UpstoxHistory; href?: string; overview?: boolean; loading?: boolean;
} = {}): QuoteRowData {
  const { quote } = row;
  const unit = quote?.unit ?? (row.id === 'usd-inr' ? 'INR' : 'points');
  const unitText = row.id === 'usd-inr' && unit === 'INR' ? 'INR per USD' : unit;
  const commodity = row.group === 'commodities' || row.group === 'crude';
  const precision = row.id === 'usd-inr' ? 4 : row.id === 'gold' || row.id === 'silver' ? 0 : 2;
  const label = href ? <MarketLink className="mp-index-row-link" href={href}>{row.label}</MarketLink> : row.label;
  const hasChart = history && history.candles.length >= 2;
  const freshness = quoteFreshness(row, hasChart ? history.session : undefined);
  if (quote?.value == null) {
    return { id: row.id, label, freshness, loading, value: commodity ? '—' : undefined };
  }
  const amount = overview
    ? quote.sessionChange ?? (quote.previousClose == null
      ? priceChangeFromPercent(quote.value, quote.sessionChangePercent) : quote.value - quote.previousClose)
    : row.id === 'usd-inr' ? quote.sessionChange ?? undefined : undefined;
  return {
    id: row.id, label, freshness, value: formatQuotePrice(quote.value, precision, unit), unitLabel: unitText,
    change: <ChangeIndicator percent={quote.sessionChangePercent} amount={amount} precision={precision}
      arrows={!overview} showPlus={!overview} />,
  };
}

export function UpstoxQuoteRow({ row, href }: { row: UpstoxRow; href?: string }) {
  return <QuoteRow {...upstoxQuoteRow(row, { href, overview: false })} />;
}
