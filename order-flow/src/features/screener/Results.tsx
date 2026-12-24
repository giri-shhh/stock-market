import { useEffect, useRef, useState } from 'react';
import { Dropdown } from '@/components/common/Dropdown';
import { ArrowUp, ArrowDown, ChartBar, SlidersHorizontal } from '@phosphor-icons/react';
import { MarketLink } from '@/components/chrome/MarketLink';
import { stockUrl } from '../market-pulse/stockDataService';
import { display, tone, type Stock, type Config, type Update } from './model';

const columns: [string, string, number][] = [
  ['symbol', 'Symbol', 111], ['company', 'Company', 200], ['sector', 'Sector', 125],
  ['price', 'Price (₹)', 96], ['change', 'Day Chg', 83], ['changePct', 'Day Chg %', 92],
  ['marketCap', 'Mkt Cap (₹ Cr)', 121], ['pe', 'P/E', 66], ['pb', 'P/B', 66], ['roce', 'ROCE', 78],
  ['roe', 'ROE', 78], ['revenue', 'Rev. Gr.', 88], ['eps', 'EPS Gr.', 88], ['rsi', 'RSI', 65], ['volume', 'Volume', 104],
  ['month', '1M Return', 95], ['quarter', '3M Return', 95], ['year', '1Y Return', 95], ['spark', 'Trend (1M)', 111],
];

function Trend({ values }: { values?: number[] }) {
  if (!values || values.length < 2) return <>—</>;
  const low = Math.min(...values), span = Math.max(...values) - low;
  return <svg className={values.at(-1)! >= values[0] ? 'sc-up' : 'sc-down'} width="86" height="22" viewBox="0 0 86 22">
    <polyline fill="none" stroke="currentColor" strokeWidth="1.5"
      points={values.map((value, i) => (i * 84 / (values.length - 1)) + ',' + (span ? 20 - (value - low) * 18 / span : 11)).join(' ')} />
  </svg>;
}

const height = 30;
export function Results({ rows, config: { hidden, widths, sort, search }, update, select, selected, pending }: {
  rows: Stock[]; config: Config; update: Update; select: (stock: Stock) => void; selected?: string; pending?: boolean;
}) {
  const scroll = useRef<HTMLDivElement>(null);
  const [offset, setOffset] = useState(0);
  const [limit, setLimit] = useState(40);
  const [menu, showMenu] = useState(false);
  useEffect(() => {
    const el = scroll.current!;
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => setLimit(Math.ceil(el.clientHeight / height) + 10));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const index = selected ? rows.findIndex(row => row.id === selected) : -1;
  useEffect(() => {
    const el = scroll.current!;
    if (index >= 0 && (index * height < el.scrollTop || (index + 2) * height > el.scrollTop + el.clientHeight))
      el.scrollTop = Math.max(0, index * height - el.clientHeight / 2);
  }, [selected, index]);
  const start = Math.max(0, Math.min(Math.floor(offset / height) - 4, rows.length - limit));
  const visible = columns.filter(([key]) => !hidden.includes(key));
  const template = '40px ' + visible.map(([key,, width]) => widths[key] ? widths[key] + 'px' : 'minmax(' + width + 'px,1fr)').join(' ');
  return <section className="sc-card sc-results">
    <header><ChartBar size={18} /><strong>Results</strong><small>{rows.length.toLocaleString('en-IN')} stocks</small>
      {pending && <small>Updating…</small>}
      <input className="sc-push" type="search" aria-label="Search" placeholder="Search results" value={search}
        onChange={e => update({ search: e.target.value })} />
      <div className="sc-sort">
        Sort by
        <Dropdown aria-label="Sort results by" value={sort[0]?.metric} onChange={e =>
          update({ sort: [{ metric: e.target.value, direction: sort[0]?.direction ?? 'DESC' }] })}>
          {columns.filter(([key]) => key !== 'spark').map(([key,label]) => <option key={key} value={key}>{label}</option>)}
        </Dropdown>
        <button aria-label="Reverse ordering" disabled={!sort.length} onClick={() => update({ sort: sort.map(item =>
          ({ ...item, direction: item.direction === 'ASC' ? 'DESC' : 'ASC' })) })}>
          {sort[0]?.direction === 'ASC' ? <ArrowUp /> : <ArrowDown />}
        </button>
      </div>
      <button aria-label="Columns" aria-expanded={menu} onClick={() => showMenu(!menu)}><SlidersHorizontal size={18} /></button>
      {menu && <div className="sc-pop sc-columns">{columns.slice(1).map(([key, label]) => <label key={key}>
        <input type="checkbox" checked={!hidden.includes(key)} onChange={e => update({
          hidden: e.target.checked ? hidden.filter(k => k !== key) : [...hidden, key],
        })} />{label}</label>)}<button onClick={() => showMenu(false)}>Done</button></div>}
    </header>
    <div ref={scroll} className="sc-scroll" role="table" aria-label="Screening results"
      onScroll={e => setOffset(e.currentTarget.scrollTop)}>
      <div style={{ minWidth: 40 + visible.reduce((sum, [k,, w]) => sum + (widths[k] ?? w), 0) }}>
        <div role="row" className="sc-row sc-head" style={{ gridTemplateColumns: template }}><span>#</span>
          {visible.map(([key, label, width]) => {
            const position = sort.findIndex(s => s.metric === key);
            const current = sort[position];
            return <span key={key} role="columnheader">
              <button disabled={key === 'spark'} title={label + ' · Shift-click to add sort'}
                onClick={e => update({ sort: [...(e.shiftKey ? sort.filter(s => s.metric !== key) : []),
                  { metric: key, direction: current?.direction === 'DESC' ? 'ASC' : 'DESC' }] })}>
                {label}{current && (current.direction === 'ASC' ? ' ↑' : ' ↓')}{current && sort.length > 1 && position + 1}
              </button>
              <i onPointerDown={e => {
                e.currentTarget.setPointerCapture(e.pointerId);
                e.currentTarget.dataset.origin = String(e.clientX - (e.currentTarget.parentElement?.offsetWidth ?? width));
              }} onPointerMove={e => {
                if (e.currentTarget.hasPointerCapture(e.pointerId))
                  update({ widths: { ...widths, [key]: Math.max(60, e.clientX - Number(e.currentTarget.dataset.origin)) } });
              }} />
            </span>;
          })}
        </div>
        <div style={{ height: start * height }} />
        {rows.slice(start, start + limit).map((row, i) => <div role="row" aria-selected={selected === row.id} tabIndex={0}
          onKeyDown={e => { if (e.key === 'Enter') select(row); }}
          key={row.id} className="sc-row" style={{ gridTemplateColumns: template }} onClick={() => select(row)}>
          <span>{start + i + 1}</span>
          {visible.map(([key]) => <span key={key} role="cell" className={tone(key, row[key])} title={key === 'price' && row.stale
            ? 'Stale · ' + new Date(row.timestamp!).toLocaleString('en-IN') : String(row[key] ?? '')}>
            {key === 'symbol' ? <MarketLink href={stockUrl(row.id)}>{row.symbol}</MarketLink>
              : key === 'spark' ? <Trend values={row.spark} /> : display(row, key)}
          </span>)}
        </div>)}
        <div style={{ height: Math.max(0, rows.length - start - limit) * height }} />
      </div>
    </div>
    {!rows.length && <p className="sc-empty">{pending ? 'Loading stocks…' : 'No matching stocks'}</p>}
  </section>;
}
