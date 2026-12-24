import { useId, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowRight, X } from '@phosphor-icons/react';
import { MarketLink } from '@/components/chrome/MarketLink';
import { useDialog } from '@/components/common/useDialog';
import { RangeSelector } from '@/components/market-pulse/DashboardHeader';
import { ChangeIndicator, Sparkline } from '@/components/market-pulse/QuotePanel';
import { IndexTime } from './IndexPanels';
import { parseBars } from './indexDataService';
import { clock, eventDate, formatValue, istDate, sessionDateLabel } from './marketFormat';
import type { ChartPoint, MarketRange } from './marketTypes';
import { equityBars, parseMetrics, stockUrl, useStockFeed, useStockResource } from './stockDataService';
import { compactNumber, EquityMark, inr, rangeText } from './StockScreenerTable';
import type { ScreenerRow } from './stockScreenerModel';

const ranges = ['1D', '1W', '1M', '1Y'] as const satisfies readonly MarketRange[];
const lookback = { '1W': 7, '1M': 30, '1Y': 365 } as const;
const dayMs = 86_400_000;

function PreviewChart({ points, symbol, range }: { points: ChartPoint[]; symbol: string; range: MarketRange }) {
  const values = points.map((point) => point.value);
  const high = Math.max(...values), low = Math.min(...values);
  const steps = high === low ? [high] : [high, high - (high - low) / 3, (low + (high - low) / 3), low];
  const marks = Math.min(4, points.length);
  const date = range === '1D' ? clock : eventDate;
  return <figure className="mp-screen-chart" role="img" aria-label={`${symbol} ${range} price chart`}>
    <div className="mp-screen-chart-axis" data-flat={high === low || undefined}>
      {steps.map((value) => <span key={value}>{formatValue(value, 2)}</span>)}
    </div>
    <div className="mp-screen-chart-plot"><Sparkline points={points} /></div>
    <figcaption>{Array.from({ length: marks }, (_, index) => {
      const point = points[Math.round(index * (points.length - 1) / (marks - 1))];
      return <span key={point.timestamp}>{date.format(Date.parse(point.timestamp))}
        {range === '1D' && index === marks - 1 ? ' IST' : ''}</span>;
    })}</figcaption>
  </figure>;
}

function PreviewBody({ row, now, headingId }: { row: ScreenerRow; now: number; headingId?: string }) {
  const [range, setRange] = useState<MarketRange>('1D');
  const { stock } = row;
  const supported = stock.status === 'SUPPORTED';
  const intraday = range === '1D';
  const feed = useStockFeed(stock, now, supported, supported && intraday, false);
  const daily = useStockResource(supported && !intraday ? stock.id : null, 'daily', parseBars, 300_000);
  const ratios = useStockResource(supported ? stock.id : null, 'fundamentals', parseMetrics, 300_000);
  const pe = ratios.value?.find(({ label }) => label === 'P/E')?.value;
  const quote = feed.quote;
  const newer = quote?.value != null && quote.timestamp != null && quote.timestamp >= (row.timestamp ?? 0);
  const timestamp = newer ? quote.timestamp : row.timestamp;
  const sameSession = !newer || row.timestamp !== null && istDate.format(row.timestamp) === istDate.format(timestamp!);
  const stale = newer && timestamp !== row.timestamp ? feed.status === 'Stale' || feed.status === 'Reconnecting' : row.stale;
  const previous = daily.value?.at(-1)?.start;
  const days = range in lookback ? lookback[range as keyof typeof lookback] : 0;
  const bars = intraday ? equityBars(feed.history, '5m') : (daily.value ?? [])
    .filter(({ start }) => previous != null && start > previous - dayMs * days);
  const points = bars.map(({ start, close }) => ({ timestamp: new Date(start).toISOString(), value: close }));
  const pending = supported && (intraday ? feed.chartPending : daily.loading);
  return <>
    <div className="mp-screen-preview-identity">
      <EquityMark row={row} />
      <div><h2 id={headingId}>{stock.symbol}</h2><p>{stock.name ? `${stock.name} · ` : ''}{stock.exchange}</p></div>
    </div>
    <div className="mp-screen-preview-price">
      <strong>{inr(newer ? quote.value : row.ltp)}</strong>
      <ChangeIndicator percent={newer ? quote.sessionChangePercent : row.change} arrows={false} />
    </div>
    <div className="mp-screen-preview-time">
      {timestamp ? <><IndexTime timestamp={timestamp} />{stale && <span className="mp-screen-warning"> · Stale quote</span>}</>
        : 'Quote unavailable'}
    </div>
    {supported && <RangeSelector range={range} onRangeChange={setRange} options={ranges} />}
    {points.length > 1 ? <>
      <PreviewChart points={points} symbol={stock.symbol} range={range} />
      {intraday && feed.history.session && <p className="mp-screen-chart-session">
        Chart session {sessionDateLabel(feed.history.session)}</p>}
    </> : <p className="mp-screen-chart-empty" role="status">{pending ? 'Loading price history…' : 'Price history unavailable.'}</p>}
    <dl className="mp-screen-stats">
      <div><dt>Day Range</dt><dd>{sameSession ? rangeText(row.dayLow, row.dayHigh) : '—'}</dd></div>
      <div><dt>52W Range</dt><dd>{rangeText(row.yearLow, row.yearHigh)}</dd></div>
      <div><dt>P/E</dt><dd>{pe ?? '—'}</dd></div>
      <div><dt title="Average over the 20 completed sessions before the quote session">Avg. Volume</dt>
        <dd>{sameSession ? compactNumber(row.averageVolume) : '—'}</dd></div>
    </dl>
    <MarketLink href={stockUrl(stock.id)} className="mp-screen-detail-link">
      Open stock details <ArrowRight size={17} aria-hidden="true" />
    </MarketLink>
  </>;
}

function PreviewDrawer({ row, now, onClose }: { row: ScreenerRow; now: number; onClose: () => void }) {
  const id = useId();
  const dialog = useDialog<HTMLElement>(true, onClose);
  return createPortal(<div className="mp-screen-theme mp-screen-drawer">
    <div className="mp-screen-scrim" aria-hidden="true" onClick={onClose} />
    <section ref={dialog} role="dialog" aria-modal="true" aria-labelledby={id} tabIndex={-1} className="mp-screen-preview">
      <button type="button" className="mp-screen-close" aria-label="Close stock preview" onClick={onClose}><X size={19} /></button>
      <PreviewBody row={row} now={now} headingId={id} />
    </section>
  </div>, document.body);
}

export function StockScreenerPreview({ row, now, narrow, open, onClose }: {
  row: ScreenerRow | null; now: number; narrow: boolean; open: boolean; onClose: () => void;
}) {
  if (narrow) return open && row ? <PreviewDrawer key={row.stock.id} {...{ row, now, onClose }} /> : null;
  return <aside className="mp-screen-preview" aria-label="Stock preview">
    {row ? <PreviewBody key={row.stock.id} {...{ row, now }} />
      : <p className="mp-screen-chart-empty">Select a stock to preview it.</p>}
  </aside>;
}
