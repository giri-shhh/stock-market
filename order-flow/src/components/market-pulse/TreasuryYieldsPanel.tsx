import { ChartLine } from '@phosphor-icons/react';
import { formatBasisPoints, formatValue, sessionDateLabel } from '@/features/market-pulse/marketFormat';
import { treasurySeries, type useTreasuryMarket } from '@/features/market-pulse/treasuryDataService';
import { ChangeIndicator, QuotePanel, type QuoteSelection } from './QuotePanel';
import { Skeleton } from './Skeleton';

function ObservationDate({ date }: { date: string }) {
  return <time dateTime={date}>{sessionDateLabel(date)}</time>;
}

export function TreasuryYieldsPanel({ state, selection }: { state: ReturnType<typeof useTreasuryMarket>; selection?: QuoteSelection }) {
  const dates = new Set(state.quotes.flatMap(({ latest }) => latest ? [latest.date] : []));
  const sharedDate = dates.size === 1 ? [...dates][0] : undefined;
  const loading = state.status === 'loading';
  const source = state.quotes[0]?.source ?? 'FRED';

  const footer = <small className="mp-quote-footer" aria-live="polite">
    {source}{sharedDate && <> · <ObservationDate date={sharedDate} /></>}
    {loading ? <> · <Skeleton width="8ch" height=".5em" /></> : !dates.size ? ' · Unavailable' : ' · Daily'}
  </small>;

  return (
    <QuotePanel title="U.S. Treasury Yields" icon={<ChartLine weight="bold" />} footer={footer} selection={selection}
      message={state.status === 'failed' ? 'Treasury yields are temporarily unavailable.' :
        !loading && !dates.size ? 'No Treasury yields available.' : undefined}
      retry={state.status === 'failed' ? state.retry : undefined}
      rows={treasuryQuoteRows(state).map((row) => ({ ...row, label: <>{row.label}{row.freshness.observationDate && dates.size > 1 &&
        <span className="mp-source-meta"><ObservationDate date={row.freshness.observationDate} /></span>}</> }))} />
  );
}

export function treasuryQuoteRows(state: ReturnType<typeof useTreasuryMarket>) {
  const source = state.quotes[0]?.source ?? 'FRED';
  const loading = state.status === 'loading';
  return treasurySeries.map(({ id, label, unit }) => {
    const quote = state.quotes.find(({ seriesId }) => seriesId === id);
    const latest = quote?.latest;
    const rowStatus = !latest ? 'Unavailable' as const
      : state.status === 'failed' || quote.status !== 'READY' ? 'Stale' as const : 'Snapshot' as const;
    const value = latest ? unit === 'PERCENT' ? formatValue(latest.value, 2, 'percent')
      : formatBasisPoints(latest.value * 100) : '—';
    return {
      id, label, value, loading,
      freshness: { label, source: quote?.source ?? source, status: rowStatus,
        observationDate: latest?.date, asOfUnavailable: 'Observation date unavailable' },
      change: loading ? undefined : <ChangeIndicator basisPoints={quote?.changeBps ?? null} period="Observation" />,
    };
  });
}
