import { niftyTimeframes } from './indicators/niftyCandles';
import { useState } from 'react';
import { MarketLink } from '@/components/chrome/MarketLink';
import { stockUrl } from './stockDataService';
import { ChangeIndicator } from '@/components/market-pulse/QuotePanel';
import { QuoteFreshness } from '@/components/market-pulse/QuoteFreshness';
import { indexUrl, type Constituent, type IndexBar, type IndexDefinition, type IndexSummary } from './indexDataService';
import { breadth, dailyPivots, indicatorValues, memberSessionQuote, yearlyRange,
  type IndexInterval } from './indexModel';
import { IndexMessage, IndexPanel, price } from './IndexPanels';
import { istDate, sessionDateLabel } from './marketFormat';
import type { UpstoxQuote } from './upstoxDataService';

export function IndexIntervalControls({ selected, onChange }: { selected: IndexInterval; onChange: (next: IndexInterval) => void }) {
  return <div className="mp-index-intervals" role="group" aria-label="Candle interval">
    {niftyTimeframes.map((interval) =>
      <button type="button" key={interval} aria-pressed={selected === interval} onClick={() => onChange(interval)}>
        {interval}
      </button>)}
  </div>;
}

export function Range({ label, low, high, current }: { label: string; low?: number | null; high?: number | null; current?: number | null }) {
  const position = low != null && high != null && current != null && high > low
    ? Math.min(100, Math.max(0, (current - low) / (high - low) * 100)) : null;
  return <div className="mp-index-range-stat"><dt>{label}</dt><dd>
    {low == null || high == null ? 'Unavailable' : <>{price(low)} – {price(high)}</>}
    {position !== null && <span className="mp-index-range-track" aria-hidden="true"><i style={{ width: `${position}%` }} /></span>}
  </dd></div>;
}

export function IndexSessionStats({ group, quote, summary, session, historySession, minute, daily }: {
  group: IndexDefinition['group']; quote?: UpstoxQuote; summary?: IndexSummary; session: string | null; historySession: string | null;
  minute: IndexBar[]; daily: IndexBar[];
}) {
  const quoteTime = quote?.timestamp;
  const matching = summary?.session && summary.timestamp != null && quoteTime != null
    && (group === 'indian' ? summary.session === session && istDate.format(summary.timestamp) === session
      : Math.abs(summary.timestamp - quoteTime) < (quote?.freshnessMs ?? 120_000)) ? summary : undefined;
  const sessionOpen = session && Date.parse(`${session}T09:15:00+05:30`);
  const lastMinute = minute.at(-1)?.start;
  const matchingCandles = group === 'indian' && session && historySession === session && minute[0]?.start === sessionOpen
    && lastMinute !== undefined && quoteTime != null && Math.abs(lastMinute - quoteTime) <= 120_000 ? minute : [];
  const low = matching?.low ?? (matchingCandles.length ? Math.min(...matchingCandles.map((bar) => bar.low)) : null);
  const high = matching?.high ?? (matchingCandles.length ? Math.max(...matchingCandles.map((bar) => bar.high)) : null);
  const range = summary?.yearLow != null && summary.yearHigh != null ? { low: summary.yearLow, high: summary.yearHigh }
    : yearlyRange(daily, group === 'indian' ? session : matching?.session ?? null, low, high);
  return <dl className="mp-index-stats">
    <div><dt>Open</dt><dd>{price(matching?.open ?? matchingCandles[0]?.open)}</dd></div>
    <div><dt>Previous close</dt><dd>{price(quote?.previousClose)}</dd></div>
    <Range label="Day range" low={low} high={high} current={quote?.value} />
    <Range label="52-week range" low={range?.low} high={range?.high} current={quote?.value} />
  </dl>;
}

export function TechnicalsPanel({ id, bars, session, daily, interval, onInterval, preview, loading }: {
  id: string; bars: IndexBar[]; session: string | null; daily: IndexBar[]; interval: IndexInterval;
  onInterval: (next: IndexInterval) => void; preview?: boolean; loading?: boolean;
}) {
  const values = indicatorValues(bars), pivots = dailyPivots(daily, session);
  const entries = preview ? [
    ['RSI (14)', values.rsi], ['MACD (12, 26, 9)', values.macd], ['Pivot', pivots?.pivot],
    ['R1', pivots?.r1], ['S1', pivots?.s1],
  ] as const : [
    ['EMA (14)', values.ema14.at(-1)], ['EMA (21)', values.ema21.at(-1)], ['RSI (14)', values.rsi],
    ['MACD (12, 26, 9)', values.macd], ['MACD signal', values.signal], ['MACD histogram', values.histogram],
    ['Pivot', pivots?.pivot], ['R1', pivots?.r1], ['R2', pivots?.r2], ['R3', pivots?.r3],
    ['S1', pivots?.s1], ['S2', pivots?.s2], ['S3', pivots?.s3],
  ] as const;
  return <IndexPanel title="Technicals" href={preview ? indexUrl(id, 'technicals', { interval }) : undefined}
    controls={!preview && <IndexIntervalControls selected={interval} onChange={onInterval} />}>
    <div className="mp-index-source">
      <span>{interval} candles{session ? ` · ${sessionDateLabel(session)}` : ''}</span>
      {!preview && <span>Classic daily pivot baseline {pivots ? `· ${sessionDateLabel(pivots.baseline)} OHLC` : 'unavailable'}</span>}
    </div>
    <dl className="mp-index-readings">{entries.map(([label, value]) => <div key={label}>
      <dt>{label}</dt><dd>{value == null ? 'Unavailable' : price(value)}</dd>
    </div>)}</dl>
    {!preview && (loading || bars.at(-1)?.provisional) && <div className="mp-index-source">
      {loading ? 'Loading Upstox candles…' : 'Includes provisional last candle'}
    </div>}
  </IndexPanel>;
}

export function BreadthPanel({ id, members, session, now, preview, loading }: {
  id: string; members: Constituent[]; session: string | null; now: number; preview?: boolean; loading: boolean;
}) {
  const { advancing, declining, flat, unpriced } = breadth(members, session, now);
  const priced = advancing + declining + flat;
  const net = advancing - declining;
  return <IndexPanel title="Market breadth" href={preview ? indexUrl(id, 'overview') : undefined}>
    {!members.length ? <IndexMessage>{loading ? 'Loading constituents…' : 'Constituent coverage unavailable.'}</IndexMessage> : <>
      <div className="mp-index-breadth">
        <span><strong className="mp-up">{advancing}</strong> Advancing</span>
        <span><strong className="mp-down">{declining}</strong> Declining</span>
        <span><strong>{flat}</strong> Flat</span>
        <span><strong>{unpriced}</strong> Unpriced</span>
      </div>
      <div className="mp-index-breadth-track" aria-hidden="true">
        {[[advancing, 'var(--mp-green)'], [declining, 'var(--mp-red)'], [flat, 'var(--mp-muted)']].map(([count, color]) =>
          <span key={color} style={{ width: `${Number(count) / members.length * 100}%`, backgroundColor: String(color) }} />)}
      </div>
      <dl className="mp-index-breadth-ratios">
        <div><dt>A/D ratio</dt><dd>{declining ? price(advancing / declining) : '—'}</dd></div>
        <div><dt>Net advances</dt><dd className={net > 0 ? 'mp-up' : net < 0 ? 'mp-down' : undefined}>{priced ? (net > 0 ? '+' : '') + net : '—'}</dd></div>
      </dl>
      <div className="mp-index-source">{priced} of {members.length} with session change{session ? ` · ${sessionDateLabel(session)}` : ''}</div>
    </>}
  </IndexPanel>;
}

const memberColumns = { symbol: 'Symbol', name: 'Company', sector: 'Sector', price: 'LTP', change: 'Session change' } as const;
type MemberColumn = keyof typeof memberColumns;

export function ConstituentsPanel({ id, members, session, now, preview, loading }: {
  id: string; members: Constituent[]; session: string | null; now: number; preview?: boolean; loading: boolean;
}) {
  const [filter, setFilter] = useState('');
  const [sort, setSort] = useState<{ field: MemberColumn; direction: number }>({ field: 'symbol', direction: 1 });
  const query = filter.trim().toLowerCase();
  const rows = members.filter((row) => [row.symbol, row.name, row.sector].some((text) => text.toLowerCase().includes(query)))
    .map((member) => ({ ...member, current: memberSessionQuote(member, session, now) }));
  const value = (row: typeof rows[number], field: MemberColumn) => field === 'price' ? row.current?.value
    : field === 'change' ? row.current?.changePercent : row[field];
  rows.sort((a, b) => {
    if (preview && Boolean(a.current) !== Boolean(b.current)) return a.current ? -1 : 1;
    const left = value(a, sort.field), right = value(b, sort.field);
    if (left == null) return right == null ? a.symbol.localeCompare(b.symbol) : 1;
    if (right == null) return -1;
    const order = typeof left === 'number' && typeof right === 'number' ? left - right : String(left).localeCompare(String(right));
    return order * sort.direction || a.symbol.localeCompare(b.symbol);
  });
  const columns = (Object.keys(memberColumns) as MemberColumn[]).filter((key) => key !== 'name' || !preview);
  return <IndexPanel title="Constituents" href={preview ? indexUrl(id, 'constituents') : undefined} linkLabel="All constituents"
    controls={!preview && <label>Search <input type="search" value={filter} onChange={(event) => setFilter(event.target.value)} /></label>}>
    {!rows.length ? <IndexMessage>{loading ? 'Loading constituents…' : members.length ? 'No matching constituents.'
      : 'Official Nifty 50 constituent list unavailable.'}</IndexMessage>
      : <div className="mp-index-table-scroll" role="region" aria-label="Constituent quotes" tabIndex={0}>
        <table className="mp-index-table mp-index-constituents">
          <thead><tr>{columns.map((field) => <th key={field}
            aria-sort={!preview && field === sort.field ? sort.direction > 0 ? 'ascending' : 'descending' : undefined}>
            {preview ? field === 'change' ? 'Chg' : memberColumns[field] : <button type="button" onClick={() =>
              setSort({ field, direction: sort.field === field ? -sort.direction : field === 'price' || field === 'change' ? -1 : 1 })}>
              {memberColumns[field]}{sort.field === field && <span aria-hidden="true">{sort.direction > 0 ? ' ↑' : ' ↓'}</span>}
            </button>}
          </th>)}</tr></thead>
          <tbody>{rows.slice(0, preview ? 4 : undefined).map(({ symbol, name, sector, current, quote, stockId }) => <tr key={symbol}>
            <th scope="row">{stockId ? <MarketLink href={stockUrl(stockId)}>{symbol}</MarketLink> : symbol}</th>{!preview && <td>{name}</td>}<td>{sector}</td>
            <td>{current?.value == null ? '—' : `₹${price(current.value)}`}
              {!preview && <QuoteFreshness label={symbol} source="Upstox" session={quote?.session}
                status={current ? current.marketState === 'CLOSED' ? 'Market closed' : current.streaming ? 'Live' : 'Snapshot'
                  : quote?.value != null ? 'Stale' : 'Unavailable'} timestamp={quote?.timestamp} />}</td>
            <td><ChangeIndicator percent={current?.changePercent ?? null} arrows={false} /></td>
          </tr>)}</tbody>
        </table>
      </div>}
    {!preview && <div className="mp-index-source">Membership and industries from NSE Indices · Quotes from Upstox</div>}
  </IndexPanel>;
}
