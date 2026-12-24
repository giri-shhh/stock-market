import { ChangeIndicator, type QuoteRowData } from '@/components/market-pulse/QuotePanel';
import { upstoxQuoteRow } from '@/components/market-pulse/UpstoxQuoteRow';
import { parseBars, useMarketResource, type IndexBar, type IndexDefinition } from './indexDataService';
import { formatValue } from './marketFormat';
import type { ChartPoint } from './marketTypes';
import type { OverviewInstrument } from './overviewChartData';
import { isFreshQuote } from './quoteFreshness';
import { getSpotJson } from './spotMarketTransport';
import type { UpstoxRow } from './useUpstoxMarket';

const indices = [
  ['gift-nifty', 'GIFT Nifty'], ['spx', 'S&P 500'], ['nasdaq-100', 'Nasdaq 100'],
  ['ftse', 'FTSE 100'], ['dax', 'DAX'], ['nikkei-225', 'Nikkei 225'],
  ['dow-jones', 'Dow Jones'], ['hang-seng', 'Hang Seng'], ['shanghai', 'Shanghai'],
  ['kospi', 'KOSPI'], ['cac-40', 'CAC 40'], ['asx-200', 'S&P/ASX 200'],
] as const;

interface Snapshot {
  id: string;
  timestamp: number;
  value: number;
  previousClose: number;
  points: ChartPoint[];
  candles: IndexBar[];
}

async function loadIndices(path: string, signal: AbortSignal): Promise<Snapshot[]> {
  const data = await getSpotJson(path, signal);
  if (!Array.isArray(data)) throw new Error('Invalid global indices');
  return data.filter(row => row && Number.isFinite(row.value) && Number.isFinite(row.timestamp)
    && Number.isFinite(row.previousClose) && row.previousClose > 0 && Array.isArray(row.points))
    .map(row => ({ ...row, candles: Array.isArray(row.candles) ? parseBars(row.candles) : [] }));
}

export function useGlobalIndices(upstox: UpstoxRow[], catalog: IndexDefinition[], loading: boolean, now: number) {
  const feed = useMarketResource('/api/global-indices', loadIndices, 60_000);
  const rows: QuoteRowData[] = [];
  const instruments: OverviewInstrument[] = [];
  for (const [id, label] of indices) {
    const base = { id, label, unit: 'points', precision: 2 };
    const streamed = upstox.find(row => row.id === id);
    if (streamed?.group === 'global') {
      const quote = upstoxQuoteRow({ ...streamed, label }, { loading });
      rows.push(quote);
      instruments.push({ ...base, kind: 'index', nseSession: false, exchange: catalog.find(item => item.id === id)?.exchange, quote });
      continue;
    }
    const snapshot = feed.value?.find(item => item.id === id);
    const amount = snapshot && snapshot.value - snapshot.previousClose;
    const quote: QuoteRowData = {
      id, label, loading: feed.loading, unitLabel: 'points',
      freshness: { label, source: 'Yahoo Finance', timestamp: snapshot?.timestamp,
        status: !snapshot ? 'Unavailable' : !feed.failed && isFreshQuote(snapshot.timestamp, now, 300_000) ? 'Snapshot' : 'Stale' },
      value: snapshot && formatValue(snapshot.value, 2),
      change: snapshot && amount !== undefined && <ChangeIndicator amount={amount}
        percent={100 * amount / snapshot.previousClose} arrows={false} showPlus={false} />,
    };
    rows.push(quote);
    instruments.push({ ...base, kind: 'global-snapshot', quote, bars: snapshot?.candles, points: snapshot?.points,
      loading: feed.loading, failed: !snapshot && !feed.loading, retry: feed.retry });
  }
  return { rows, instruments, loading: loading || feed.loading, retry: feed.retry };
}
