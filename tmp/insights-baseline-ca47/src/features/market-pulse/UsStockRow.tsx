import { memo, useEffect, useMemo, useRef, type MouseEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { Star } from '@phosphor-icons/react';
import { MarketLink } from '@/components/chrome/MarketLink';
import { SymbolMark } from '@/components/common/SymbolMark';
import { type UsPrice, iexNotice } from './usMarket';
import { columns, display, overlay, signed, stockPath, tone, unavailable, unsupported, usd, type Field, type Stock } from './usExplorer';
import { Trend } from './UsMarketHeader';

export function DayRange({ row }: { row: Stock }) {
  const { price, low, high, open, previous } = row;
  if (price == null || low == null || high == null || low > high) return <>—</>;
  const position = high === low ? 50 : Math.min(100, Math.max(0, 100 * (price - low) / (high - low)));
  const title = ['Low ' + usd(low), 'High ' + usd(high), 'Price ' + usd(price), 'Open ' + usd(open),
    'Previous close ' + usd(previous), 'Position ' + position.toFixed(1) + '%'].join('\n');
  return <span className="us-range" title={title}>{usd(low)}<i><b style={{ left: position + '%' }} /></i>{usd(high)}</span>;
}

function Price({ row }: { row: Stock }) {
  const ref = useRef<HTMLSpanElement>(null);
  const previous = useRef(row.price);
  useEffect(() => {
    const last = previous.current;
    previous.current = row.price;
    if (row.price == null || last == null || last === row.price || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    ref.current?.animate?.([{ backgroundColor: row.price > last ? '#00ed6844' : '#ff545b44' },
      { backgroundColor: 'transparent' }], 420);
  }, [row.price]);
  return <span ref={ref} className="us-price" title={'Regular session · ' + row.date + (row.lastTrade
    ? '\nLast trade ' + new Date(row.lastTrade).toLocaleString() : '')}>
    {usd(row.price)}
    {row.source !== 'MARKET CLOSED' && row.pre != null && <small>Pre {usd(row.pre)}</small>}
    {row.source !== 'MARKET CLOSED' && row.after != null && <small>AH {usd(row.after)}</small>}
  </span>;
}

function tip(row: Stock, field: Field) {
  if (field === 'percent') return 'Regular session change ' + signed(row.change, ' USD');
  if (field === 'volume') return [row.volume?.toLocaleString('en-US') ?? '—', '20D average ' + display(row,'avg'),
    'RVOL ' + display(row,'rvol'), row.feed === 'iex' ? iexNotice : row.feed].join('\n');
  if (field === 'ytd') return 'Split-adjusted price return since the prior year’s final session. Excludes dividends.';
  if (field === 'pe' && row.eps != null) return 'TTM EPS ' + usd(row.eps) + ' · P/E ' + display(row,'pe') + ' · Forward P/E ' + display(row,'forward');
  if (unsupported.includes(field)) return unavailable;
  if (field.startsWith('sma') || field === 'atr' || field === 'rsi') return 'Through the previous completed session';
}

type FavoriteProps = { selected: boolean; disabled: boolean; toggle: (symbol: string, selected: boolean) => void };
export function Favorite({ symbol, selected, disabled, toggle }: FavoriteProps & { symbol: string }) {
  return <button type="button" className="us-star" aria-pressed={selected} disabled={disabled}
    aria-label={(selected ? 'Remove ' : 'Add ') + symbol + (selected ? ' from watchlist' : ' to watchlist')}
    onClick={e => { e.stopPropagation(); toggle(symbol,!selected); }} onDoubleClick={e => e.stopPropagation()}>
    <Star weight={selected ? 'fill' : 'regular'} size={18} />
  </button>;
}

function Identity({ row }: { row: Stock }) {
  return <><SymbolMark symbol={row.symbol} size={30} contained showTitle={false} />
    <span><strong>{row.symbol}</strong><small title={row.name}>{row.name === row.symbol ? '—' : row.name}</small></span></>;
}

export const UsStockRow = memo(function UsStockRow({ stock, live, visible, preview, ...favorite }: FavoriteProps & {
  stock: Stock; live?: UsPrice; visible: Field[]; preview: (symbol: string) => void;
}) {
  const row = useMemo(() => overlay(stock,live), [stock,live]);
  const navigate = useNavigate();
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const href = stockPath(row.symbol);
  function click(event: MouseEvent) {
    event.preventDefault();
    clearTimeout(timer.current);
    if (event.ctrlKey || event.metaKey) window.open(href,'_blank','noopener,noreferrer');
    else if (event.detail === 0) preview(row.symbol);
    else if (event.detail === 1) timer.current = setTimeout(() => preview(row.symbol), 300);
  }
  return <tr onClick={click} onDoubleClick={() => { clearTimeout(timer.current); navigate(href); }}>
    <td><Favorite symbol={row.symbol} {...favorite} /></td>
    <td><a href={href} className="us-identity" aria-label={row.symbol + ' ' + row.name}><Identity row={row} /></a></td>
    {visible.map(field => {
      const signedValue = columns[field].endsWith('%') || field === 'change';
      return <td key={field} data-field={field} title={tip(row,field)}
        className={signedValue ? tone(row[field as 'percent']) : unsupported.includes(field) ? 'us-missing' : ''}>
        {field === 'price' ? <Price row={row} /> : field === 'trend'
          ? <Trend values={row.trend} price={row.price} percent={row.percent} />
          : field === 'range' ? <DayRange row={row} /> : display(row, field)}
      </td>;
    })}
  </tr>;
});

export function QuickView({ row, ...favorite }: FavoriteProps & { row: Stock }) {
  const href = stockPath(row.symbol);
  return <div className="us-quick">
    <div className="us-actions"><div className="us-identity"><Identity row={row} /></div>
      <Favorite symbol={row.symbol} {...favorite} /></div>
    <h2>{usd(row.price)} <span className={tone(row.percent)}>{signed(row.percent)}</span></h2>
    <Trend values={row.trend} price={row.price} percent={row.percent} />
    <dl>{(['open','high','low','previous','volume','cap','pe','yearRange','sector','exchange'] as const).map(k =>
      <div key={k}><dt>{columns[k]}</dt><dd>{display(row,k)}</dd></div>)}</dl>
    <div className="us-actions"><MarketLink href={href + '#us-chart'}>Open full chart</MarketLink>
      <MarketLink className="us-primary" href={href}>View stock details</MarketLink></div>
  </div>;
}
