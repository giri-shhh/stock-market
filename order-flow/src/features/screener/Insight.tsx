import { useEffect, useRef } from 'react';
import { ArrowSquareOut, ChartBar, Info, Star, X } from '@phosphor-icons/react';
import { MarketLink } from '@/components/chrome/MarketLink';
import { IndianStockMark } from '@/components/common/SymbolMark';
import { subscribeTheme } from '@/lib/applyTheme';
import { getSpotJson } from '../market-pulse/spotMarketTransport';
import { equityBars, stockUrl } from '../market-pulse/stockDataService';
import { parseHistory } from '../market-pulse/upstoxDataService';
import { parseBars, useMarketResource, type IndexBar } from '../market-pulse/indexDataService';
import { createTradingViewChart, tradingViewNotice } from '../market-pulse/tradingViewChart';
import type { UTCTimestamp } from 'lightweight-charts';
import { display, tone, type Stock } from './model';

const history = new Map<string, { at: number; bars: IndexBar[] }>();
async function candles(key: string, signal: AbortSignal) {
  const [id, quote, interval] = key.split('/');
  const cached = history.get(key);
  if (cached && Date.now() - cached.at < (interval === 'daily' ? 300000 : 55000)) return cached.bars;
  const data = await getSpotJson('/api/v1/market/upstox/stocks/' + id + '/' + interval, signal);
  const bars = interval === 'daily' ? parseBars(data) : equityBars(parseHistory(data, quote), '5m');
  if (history.size >= 60) history.delete(history.keys().next().value!);
  history.set(key, { bars, at: Date.now() });
  return bars;
}
const ranges: Record<string, number> = { '1D': 1, '5D': 5, '1M': 31, '3M': 92, '6M': 183, '1Y': 365 };
function Candles({ row, range }: { row: Stock; range: string }) {
  const host = useRef<HTMLDivElement>(null);
  const daily = range !== '1D';
  const key = row.id + '/' + row.quoteId + '/' + (daily ? 'daily' : 'minute');
  const { value, loading } = useMarketResource(row.supported ? key : null, candles, daily ? 300000 : 60000);
  useEffect(() => {
    if (!value?.length || !host.current) return;
    const { chart, series, applyColors } = createTradingViewChart(host.current, daily);
    applyColors();
    const unsubscribe = subscribeTheme(applyColors);
    chart.applyOptions({ rightPriceScale: { visible: false }, timeScale: { visible: false },
      grid: { vertLines: { visible: false }, horzLines: { visible: false } } });
    const bars = !daily ? value : range === '5D' ? value.slice(-5)
      : value.filter(b => b.start > value.at(-1)!.start - ranges[range] * 86400000);
    series.setData(bars.map(({ start, open, high, low, close }) =>
      ({ time: Math.floor(start / 1000) as UTCTimestamp, open, high, low, close })));
    chart.timeScale().fitContent();
    return () => { unsubscribe(); chart.remove(); };
  }, [value, daily, range]);
  return <div className="sc-candles" title={tradingViewNotice} ref={host}>
    {!value?.length && (loading ? 'Loading candles…' : 'No candles available')}
  </div>;
}
const formula = 'Percentile among same-sector stocks before filters, minimum five other observations. Ties use midrank. Valuation rewards lower positive P/E. Quality uses ROE, growth uses revenue YoY, momentum uses 1M return.';
const groups = {
  Valuation: { pe: 'P/E Ratio', pb: 'P/B Ratio', evEbitda: 'EV/EBITDA', yield: 'Dividend yield', marketCap: 'Mkt cap ₹ Cr' },
  Fundamentals: { roce: 'ROCE', roe: 'ROE', revenue: 'Revenue YoY', eps: 'EPS growth', de: 'Debt / equity' },
};
export function Insight({ row, close, watched, toggle, range, setRange }: {
  row?: Stock; close: () => void; watched: boolean; toggle: () => void; range: string; setRange: (range: string) => void;
}) {
  return <aside className="sc-card sc-insight">
    <header><ChartBar size={17} /><strong>Stock Insight</strong>
      {row && <><button className="sc-push" aria-label={watched ? 'Remove from watchlist' : 'Add to watchlist'} onClick={toggle}>
        <Star weight={watched ? 'fill' : 'regular'} size={17} /></button>
        <MarketLink href={stockUrl(row.id)} aria-label="Open stock details"><ArrowSquareOut size={17} /></MarketLink></>}
      <button onClick={close} aria-label="Close insight"><X /></button>
    </header>
    {!row ? <p className="sc-empty">Select a stock to see its details</p> : <div className="sc-body">
      <div className="sc-line sc-identity"><IndianStockMark symbol={row.symbol} exchange={row.exchange} isin={row.isin} />
        <div><strong>{row.symbol}</strong><small title={row.company}>{row.company}</small><small>{row.sector}</small></div>
        <div className={tone('changePct', row.changePct)}><strong>{display(row, 'price')}</strong>
          <b>{display(row, 'change')} ({display(row, 'changePct')})</b></div>
      </div>
      <Candles row={row} range={range} />
      <div className="sc-line sc-times">{Object.keys(ranges).map(r => <button key={r} aria-pressed={r === range}
        onClick={() => setRange(r)}>{r}</button>)}</div>
      <div className="sc-stats">{Object.entries(groups).map(([group, fields]) => <div key={group}>
        <strong>{group}</strong>
        {Object.entries(fields).map(([key, label]) => <div className="sc-line" key={key}>{label}
          <b className={tone(key, row[key])}>{display(row, key)}</b></div>)}
      </div>)}</div>
      <strong className="sc-score-title">Scores <button title={formula} aria-label={formula}><Info size={15} /></button></strong>
      <div className="sc-scores">{['Valuation', 'Quality', 'Growth', 'Momentum'].map(label => {
        const score = row[label.toLowerCase() + 'Score'];
        return <div key={label} title={formula}>{label}<b>{typeof score === 'number' ? <>{score}<small>/100</small></> : 'N/A'}</b></div>;
      })}</div>
      <small>{row.stale && 'Stale · '}{row.timestamp && new Date(row.timestamp).toLocaleString('en-IN')}
        {row.technicalDate && ' · Daily ' + row.technicalDate}
        {row.fundamentalsAt && ' · Ratios fetched ' + new Date(row.fundamentalsAt).toLocaleDateString('en-IN')}</small>
    </div>}
  </aside>;
}
