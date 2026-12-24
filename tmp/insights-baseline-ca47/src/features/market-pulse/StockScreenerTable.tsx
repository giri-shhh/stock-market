import { ArrowDown, ArrowUp, CaretDown, CaretRight } from '@phosphor-icons/react';
import { IndianStockMark } from '@/components/common/SymbolMark';
import { ChangeIndicator, Sparkline } from '@/components/market-pulse/QuotePanel';
import { formatValue, sessionDateLabel } from './marketFormat';
import { rowGroup, type Group, type Scan, type ScreenerPage, type ScreenerRow, type Sort } from './stockScreenerModel';

const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 2 });
export const compactNumber = (value: number | null, currency = false) =>
  value === null ? '—' : (currency ? '₹' : '') + compact.format(value);
export const inr = (value: number | null) => value === null ? '—' : '₹' + formatValue(value, 2);
export const rangeText = (low: number | null, high: number | null) =>
  low === null || high === null || low <= 0 || high < low ? '—' : `${inr(low)} – ${inr(high)}`;

export function EquityMark({ row }: { row: ScreenerRow }) {
  const { symbol, exchange, isin } = row.stock;
  return <span className="mp-screen-mark" aria-hidden="true">
    <IndianStockMark symbol={symbol} isin={isin} exchange={exchange} />
  </span>;
}

function YearRange({ row, scan }: { row: ScreenerRow; scan: Scan }) {
  const { yearLow: low, yearHigh: high, ltp } = row;
  const rank = scan === 'HIGH' ? row.highDistance : scan === 'LOW' ? row.lowDistance : null;
  const signal = scan === 'HIGH' ? row.highSignal : row.lowSignal;
  const extreme = scan === 'HIGH' ? 'high' : 'low';
  const position = ltp !== null && low !== null && high !== null && low > 0 && high >= low
    ? (high === low ? (ltp === low ? 50 : null) : Math.max(0, Math.min(100, (ltp - low) / (high - low) * 100))) : null;
  return <>
    {rangeText(low, high) === '—' ? '—' : <div className="mp-screen-year-range">
      <span>{low === null ? '—' : formatValue(low, 2)}</span>
      <span className="mp-screen-range-track" role="img" aria-label={position === null
        ? 'Last price unavailable' : `Last price at ${Math.round(position)}% of the 52-week range`}>
        {position !== null && <span style={{ width: `${position}%` }} />}
      </span>
      <span>{high === null ? '—' : formatValue(high, 2)}</span>
    </div>}
    {rank !== null && <small className="mp-screen-extreme" data-new={signal === 'NEW' || undefined}>
      {signal === 'NEW' ? `New 52W ${extreme}` : signal === 'AT' ? `At 52W ${extreme}`
        : signal === 'NEAR' ? `Near ${extreme} · ${formatValue(rank, 2)}%` : `${formatValue(rank, 2)}% from ${extreme}`}
    </small>}
  </>;
}

export function StockScreenerTable({ result, group, scan, selectedId, onSelect, onSort, collapsed, toggleGroup }: {
  result: ScreenerPage; group: Group; scan: Scan; selectedId?: string; onSelect: (row: ScreenerRow) => void;
  onSort: (field: Sort) => void; collapsed: Set<string>; toggleGroup: (name: string) => void;
}) {
  const { coverage, sort, direction } = result;
  const capSource = coverage.marketCapDate ? 'NSE close · ' + sessionDateLabel(coverage.marketCapDate) : null;
  const extra = scan === 'BREAKOUT' || sort === 'RELATIVE' ? 'RELATIVE'
    : (scan === 'ACTIVE' && coverage.activeSort === 'VALUE') || sort === 'VALUE' ? 'VALUE' : null;
  const rangeSort = scan === 'LOW' || sort === 'LOW' ? 'LOW' : 'HIGH';
  const columnCount = extra ? 8 : 7;
  const sections = new Map<string, ScreenerRow[]>();
  for (const row of result.rows) {
    const key = rowGroup(row, group);
    const rows = sections.get(key);
    if (rows) rows.push(row);
    else sections.set(key, [row]);
  }
  const heading = (title: string, field: Sort, label?: string) =>
    <th scope="col" aria-sort={sort === field ? direction === 'ASC' ? 'ascending' : 'descending' : undefined}>
      {coverage.sorts.has(field) ? <button type="button" aria-label={label} onClick={() => onSort(field)}>
        {title}{sort === field && (direction === 'ASC' ? <ArrowUp size={12} /> : <ArrowDown size={12} />)}
      </button> : title}
    </th>;
  return <div className="mp-screen-grid-scroll" role="region" aria-label="Stock comparison" tabIndex={0}>
    <table className="mp-screen-table">
      <thead><tr>
        {heading('Stock', 'STOCK')}{heading('LTP', 'PRICE')}{heading('Day %', 'CHANGE')}
        {heading('Volume', 'VOLUME')}{heading('Mkt Cap', 'CAP', 'Market cap')}
        {extra && heading(extra === 'VALUE' ? 'Traded Value' : 'Rel. Volume', extra)}
        {heading('52W Range', rangeSort, `Sort by distance to the 52-week ${rangeSort === 'HIGH' ? 'high' : 'low'}`)}
        <th scope="col" title="Last five completed sessions">5D</th>
      </tr></thead>
      {Array.from(sections, ([key, rows]) => <tbody key={key}>
        {key && <tr className="mp-screen-group"><th scope="rowgroup" colSpan={columnCount}>
          <button type="button" onClick={() => toggleGroup(key)} aria-expanded={!collapsed.has(key)}>
            {collapsed.has(key) ? <CaretRight size={15} /> : <CaretDown size={15} />}
            {key} <span>({result.groups.get(key) ?? rows.length})</span>
          </button>
        </th></tr>}
        {!collapsed.has(key) && rows.map((row) => {
          const { stock } = row;
          const selected = selectedId === stock.id;
          return <tr key={stock.id} className="mp-screen-row" data-selected={selected || undefined}
            onClick={(event) => { if (!(event.target as Element).closest('button')) onSelect(row); }}>
            <th scope="row">
              <button type="button" className="mp-screen-stock" aria-pressed={selected} onClick={() => onSelect(row)}
                aria-label={`Preview ${stock.symbol} on ${stock.exchange}`} aria-description={stock.name ?? undefined}
                title={stock.name ?? undefined}>
                <EquityMark row={row} />
                <span><strong>{stock.symbol}</strong><small>{stock.name ?? '—'}</small></span>
              </button>
            </th>
            <td>{inr(row.ltp)}</td>
            <td><ChangeIndicator percent={row.change} arrows={false} /></td>
            <td>{compactNumber(row.volume)}</td>
            <td title={row.marketCap !== null && capSource
              ? `${inr(row.marketCap / 1e7)} Cr · ${capSource}` : undefined}>{compactNumber(row.marketCap, true)}</td>
            {extra && <td>{extra === 'VALUE' ? compactNumber(row.tradedValue, true)
              : row.relativeVolume === null ? '—' : formatValue(row.relativeVolume, 2) + '×'}</td>}
            <td><YearRange row={row} scan={scan} /></td>
            <td>{row.sparkline.length === 5 ? <span className="mp-screen-spark" role="img"
              aria-label={`${stock.symbol} five-session closing prices`}><Sparkline points={row.sparkline} /></span> : '—'}</td>
          </tr>;
        })}
      </tbody>)}
    </table>
  </div>;
}
