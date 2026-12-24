import { ChartBar, Stack } from '@phosphor-icons/react';
import { useEffect, useState } from 'react';
import { OverviewChart } from '@/components/market-pulse/OverviewChart';
import { Panel, PanelFeedback } from '@/components/market-pulse/Panel';
import { QuoteFreshness } from '@/components/market-pulse/QuoteFreshness';
import { ChangeIndicator, Sparkline } from '@/components/market-pulse/QuotePanel';
import { Skeleton } from '@/components/market-pulse/Skeleton';
import { useRememberedChoice } from '@/lib/remembered';
import { useChartWorkspace } from './chartWorkspace';
import { useMarketResource } from './indexDataService';
import { formatForexPrice, forexDailyRefresh, forexHighlights, forexHistoryKey, forexIntervals, loadForexHistory, loadForexQuotes, usdInr,
  type ForexPair, type ForexRow } from './forexDataService';
import { quoteTime } from './marketFormat';
import type { OverviewInstrument } from './overviewChartData';
import { upstoxDataService } from './upstoxDataService';
import { useUpstoxMarket } from './useUpstoxMarket';
import '@/styles/market-pulse-forex.css';

const unavailable = '—';
const filters = ['All pairs', 'Majors', 'INR pairs'] as const;
const majors = new Set(['eur-usd', 'gbp-usd', 'usd-jpy', 'usd-chf', 'aud-usd', 'usd-cad', 'nzd-usd']);
const referenceId = 'GLOBAL_INDICATOR|USDINR';
const flags: Record<string, string> = {
  USD: 'US', INR: 'IN', EUR: 'EU', GBP: 'GB', JPY: 'JP', CHF: 'CH', AUD: 'AU',
};

const price = (pair: ForexPair, value?: number | null) =>
  value == null ? unavailable : formatForexPrice(value, pair.precision, pair.currency);

function freshness(pair: ForexPair, row?: ForexRow) {
  return { label: pair.label, source: row?.source ?? 'Spot FX', status: row?.status ?? 'Unavailable' as const,
    timestamp: row?.quote?.timestamp };
}

function PairFlags({ pair }: { pair: ForexPair }) {
  return <span className="mp-fx-flags" aria-hidden="true">
    {[pair.base, pair.currency].map((currency) => flags[currency]
      && <span key={currency} className="mp-indices-flag" data-country={flags[currency]} />)}
  </span>;
}

function PairButton({ pair, select, active }: { pair: ForexPair; select: (id: string) => void; active: boolean }) {
  return <button type="button" className="mp-fx-pair" aria-pressed={active} onClick={(event) => {
    event.stopPropagation();
    select(pair.id);
  }}><PairFlags pair={pair} />{pair.label}</button>;
}

function ReferenceTime({ row }: { row?: ForexRow }) {
  if (row?.source !== 'Upstox' || !row.quote) return null;
  const time = new Date(row.quote.timestamp).toISOString();
  return <small className="mp-fx-reference">Reference rate · <time dateTime={time}>{quoteTime(time)}</time></small>;
}

function WeekTrend({ row }: { row: ForexRow }) {
  const history = useMarketResource(forexHistoryKey(row, '1D'), loadForexHistory, forexDailyRefresh);
  if (history.loading) return <Skeleton width="4rem" />;
  const latest = history.value?.at(-1)?.session;
  if (!latest) return unavailable;
  const since = new Date(Date.parse(latest) - 6 * 86_400_000).toISOString().slice(0, 10);
  const points = (history.value ?? []).filter(({ session }) => session && session >= since)
    .map(({ start, close }) => ({ timestamp: new Date(start).toISOString(), value: close }));
  return points.length > 1 ? <span role="img" aria-label={`${row.label} seven-day trend`}>
    <Sparkline points={points} maxGapMs={25 * 3_600_000} />
  </span> : unavailable;
}

export function ForexPage() {
  const snapshot = useMarketResource('forex', loadForexQuotes, 60_000);
  const [selectedId, select] = useState('usd-inr');
  const [filter, setFilter] = useState<typeof filters[number]>('All pairs');
  const [now, setNow] = useState(Date.now);
  const [timeframe, onTimeframe] = useRememberedChoice<import('./indexModel').IndexInterval>('marketPulse:forexTimeframe:v1', forexIntervals, '15m');
  const workspace = useChartWorkspace('marketPulse:forexChartWorkspace:v1');
  const rows = snapshot.value ?? [];
  const needsReference = !rows.some(({ id, quote }) => id === usdInr.id && quote);
  const reference = useUpstoxMarket(upstoxDataService, 0, now, 'quotes', null, undefined, {
    streaming: selectedId === usdInr.id, enabled: !snapshot.loading && needsReference,
  });
  const refRow = reference.rows.find(({ id }) => id === usdInr.id);
  const refQuote = refRow?.quote;
  const referenceRow: ForexRow | undefined = needsReference && refQuote?.instrumentKey === referenceId && refQuote.unit === 'INR'
    && refQuote.timestamp !== null && refQuote.value !== null && refQuote.value > 0 ? {
    ...usdInr, instrumentId: referenceId, source: 'Upstox', status: refRow?.status ?? 'Unavailable',
    quote: { value: refQuote.value, timestamp: refQuote.timestamp, changePercent: refQuote.sessionChangePercent,
      bid: null, ask: null, low: null, high: null },
  } : undefined;
  const displayRows = rows.flatMap((row) => referenceRow && row.id === usdInr.id ? [] : [{
    ...row, status: snapshot.failed && row.quote ? 'Stale' as const : row.status,
  }]);
  if (referenceRow) displayRows.unshift(referenceRow);
  const selected = displayRows.find(({ id }) => id === selectedId) ?? displayRows[0];
  const visible = displayRows.filter(({ id, currency, base }) => filter === 'All pairs' || (filter === 'Majors'
    ? majors.has(id) : currency === 'INR' || base === 'INR'));
  const loading = snapshot.loading || (needsReference && !reference.quotesLoaded);

  useEffect(() => {
    const previous = document.title;
    document.title = 'Forex | Market Pulse';
    const timer = setInterval(() => setNow(Date.now()), 15_000);
    return () => { document.title = previous; clearInterval(timer); };
  }, []);

  const instruments = displayRows.map((pair): OverviewInstrument => ({
    id: pair.id, label: pair.label, unit: pair.currency, precision: pair.precision, kind: 'forex', pair,
    quote: { id: pair.id, label: pair.label, value: price(pair, pair.quote?.value), freshness: freshness(pair, pair),
      change: <ChangeIndicator percent={pair.quote?.changePercent ?? null} arrows={false} /> },
  }));
  const instrument = instruments.find(({ id }) => id === selected?.id);
  const feedback = snapshot.failed ? <PanelFeedback retry={snapshot.retry}>Could not load spot FX quotes.</PanelFeedback>
    : !visible.length ? <PanelFeedback>{loading ? 'Loading FX quotes…' : 'No pairs available for this filter.'}</PanelFeedback> : null;

  return <main className="mp-app mp-forex">
    <header className="mp-fx-heading">
      <div className="mp-fx-filter" role="radiogroup" aria-label="Filter Forex pairs">
        {filters.map((choice) => <label key={choice}>
          <input className="mp-sr-only" type="radio" name="forex-pairs" checked={choice === filter} onChange={() => setFilter(choice)} />
          <span>{choice}</span>
        </label>)}
      </div>
    </header>
    <div className="mp-fx-cards">
      {forexHighlights.map((pair) => {
        const row = displayRows.find(({ id }) => id === pair.id);
        const busy = !row?.quote && (snapshot.loading || pair.id === usdInr.id && loading);
        return <Panel key={pair.id} title={pair.label} icon={<PairFlags pair={pair} />} className="mp-fx-card"
          busy={busy} accessory={<QuoteFreshness {...freshness(pair, row)} />}>
          {row && <button className="mp-fx-card-select" type="button" aria-label={`Show ${pair.label} chart`}
            aria-pressed={row.id === selected?.id} onClick={() => select(row.id)} />}
          <div className="mp-fx-card-values">
            <strong>{busy ? <Skeleton width="5rem" /> : price(row ?? pair, row?.quote?.value)}</strong>
            <ChangeIndicator percent={row?.quote?.changePercent ?? null} arrows={false} />
          </div>
          <ReferenceTime row={row} />
        </Panel>;
      })}
    </div>
    <div className="mp-fx-main mp-nifty-analysis">
      {instrument ? <OverviewChart {...{ instruments, instrument, select, timeframe, onTimeframe, workspace, now }}
        studyPreference="forex" drawingPreference="marketPulse:forexDrawings:v1" />
        : <Panel title="Spot FX" icon={<ChartBar weight="fill" />} className="mp-fx-chart-empty" busy={loading}>
          <PanelFeedback retry={snapshot.failed ? snapshot.retry : reference.quotesFailed ? reference.retryQuotes : undefined}>
            {loading ? 'Loading FX instruments…' : 'Spot FX chart unavailable.'}
          </PanelFeedback>
        </Panel>}
      <Panel title="Forex Watchlist" icon={null} className="mp-fx-watchlist" busy={loading}>
        <div className="mp-fx-scroll">
          <table className="mp-fx-table" aria-label="Forex Watchlist">
            <thead><tr><th scope="col">Pair</th><th scope="col">Rate</th><th scope="col">Change</th></tr></thead>
            <tbody>{visible.map((row) => <tr key={row.id} data-selected={row.id === selected?.id} onClick={() => select(row.id)}>
              <th scope="row"><PairButton pair={row} select={select} active={row.id === selected?.id} /><ReferenceTime row={row} /></th>
              <td>{price(row, row.quote?.value)}<ReferenceTime row={row} /></td>
              <td><ChangeIndicator percent={row.quote?.changePercent ?? null} arrows={false} /></td>
            </tr>)}</tbody>
          </table>
        </div>
        {feedback}
        {needsReference && reference.quotesFailed && <PanelFeedback retry={reference.retryQuotes}>
          Could not refresh the USD/INR reference rate.
        </PanelFeedback>}
      </Panel>
    </div>
    <Panel title="Forex Markets" icon={<Stack size={21} />} className="mp-fx-markets" busy={loading}
      accessory={rows.length > 0 && <span className="mp-fx-source">Data provided by Twelve Data</span>}>
      <div className="mp-fx-scroll" tabIndex={0} role="region" aria-label="Forex market data">
        <table className="mp-fx-table" aria-label="Forex Markets">
          <thead><tr><th scope="col">Pair</th><th scope="col">Bid</th><th scope="col">Ask</th>
            <th scope="col">Day change</th><th scope="col">Day range</th><th scope="col">7D</th></tr></thead>
          <tbody>{visible.map((row) => {
            const quote = row.quote;
            return <tr key={row.id} data-selected={row.id === selected?.id} onClick={() => select(row.id)}>
              <th scope="row"><PairButton pair={row} select={select} active={row.id === selected?.id} /></th>
              <td>{price(row, quote?.bid)}</td><td>{price(row, quote?.ask)}</td>
              <td><ChangeIndicator percent={quote?.changePercent ?? null} arrows={false} /></td>
              <td>{quote?.low != null && quote.high != null ? `${price(row, quote.low)} – ${price(row, quote.high)}` : unavailable}</td>
              <td><WeekTrend row={row} /></td>
            </tr>;
          })}</tbody>
        </table>
      </div>
      {!visible.length && <PanelFeedback>{loading ? 'Loading FX markets…' : 'No markets to display.'}</PanelFeedback>}
    </Panel>
  </main>;
}
