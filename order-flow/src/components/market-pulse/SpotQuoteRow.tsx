import { priceChangeFromPercent } from '@/features/market-pulse/marketFormat';
import type { CryptoQuote } from '@/features/market-pulse/cryptoDataService';
import type { QuoteStatus } from '@/features/market-pulse/quoteFreshness';
import { ChangeIndicator, type QuoteRowData } from './QuotePanel';

const dollars = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const fractionalDollars = new Intl.NumberFormat('en-US', {
  style: 'currency', currency: 'USD', maximumFractionDigits: 8,
});

export function cryptoQuoteRow({ asset, quote, status, loading }: {
  asset: string; quote?: CryptoQuote; status: QuoteStatus; loading: boolean;
}): QuoteRowData {
  const label = `${asset}/USD`;
  const change24h = quote?.change24h ?? null;
  const amount = quote ? priceChangeFromPercent(quote.value, change24h) : undefined;
  const precision = amount && Math.abs(amount) < 0.01
    ? Math.min(8, Math.ceil(-Math.log10(Math.abs(amount))) + 1) : 2;
  return {
    id: asset, label, loading,
    value: quote ? (quote.value < 10 ? fractionalDollars : dollars).format(quote.value) : '—',
    freshness: { label, source: 'CoinGecko', status, timestamp: quote?.timestamp },
    change: <ChangeIndicator percent={change24h} amount={amount} precision={precision} period="24h" arrows={false} showPlus={false} />,
  };
}
