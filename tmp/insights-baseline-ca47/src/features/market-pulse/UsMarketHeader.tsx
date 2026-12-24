import { memo, useEffect, useState } from 'react';
import { Moon, Sun } from '@phosphor-icons/react';
import { MarketLink } from '@/components/chrome/MarketLink';
import { Sparkline } from '@/components/market-pulse/QuotePanel';
import { watchlistDataService } from './watchlistDataService';
import { indexUrl, parseBars, parseSummary } from './indexDataService';
import { upstoxDataService } from './upstoxDataService';
import { getSpotJson } from './spotMarketTransport';
import { formatValue } from './marketFormat';
import { etDate, getUs, overlay, signed, stockPath, tone, type Stock } from './usExplorer';
import { useUsPrices } from './usMarket';

const sessions: Record<string, string> = { CLOSED: 'Market closed', REGULAR: 'Market open',
  PRE_MARKET: 'Pre-market', AFTER_HOURS: 'After hours', HOLIDAY: 'Market holiday' };
export type Clock = { session: string; feed: string; enabled: boolean; calendar: boolean; date: string;
  regularClose: string; nextMidnight: string; nextOpen: string; nextClose: string; now: string; connection: string; lastEvent?: string };
export const closed = (clock?: Clock | null) => clock?.session === 'CLOSED' || clock?.session === 'HOLIDAY';
function time(at: string | number, date = false, timeZone = 'America/New_York') {
  return new Date(at).toLocaleString('en-US', { timeZone, hour: 'numeric', minute: '2-digit',
    ...(date && { month: 'short', day: 'numeric' }) });
}

export function useMarketClock(enabled: boolean) {
  const [clock, setClock] = useState<Clock | null>();
  useEffect(() => {
    if (!enabled) { setClock(undefined); return; }
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      let delay = 60000;
      try {
        const data = await getUs<Clock>('/market-status', controller.signal);
        if (controller.signal.aborted) return;
        if (!data.session || !data.feed) throw new Error('Unavailable clock');
        setClock(data);
        if (closed(data) && data.nextOpen && data.nextMidnight) {
          const premarket = Date.parse(data.nextOpen) - 330 * 60000;
          delay = Math.max(1000, Math.min(Date.parse(data.nextMidnight), premarket) - Date.now() + 500);
        }
      } catch { if (!controller.signal.aborted) setClock(null); }
      if (!controller.signal.aborted) timer = setTimeout(load, delay);
    }
    void load();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [enabled]);
  return enabled ? clock : null;
}

export function UsMarketStatus({ clock }: { clock?: Clock | null }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 10000);
    return () => clearInterval(timer);
  }, []);
  const label = clock ? sessions[clock.session] : clock === null ? 'Session unavailable' : 'Checking session…';
  const Icon = closed(clock) ? Moon : Sun;
  const freshness = !clock?.enabled ? 'Unavailable' : closed(clock) ? 'Last session'
    : clock.feed.includes('delayed') ? 'Delayed' : clock.lastEvent && now - Date.parse(clock.lastEvent) < 120000
      ? 'Real-time' : 'Snapshot or stale';
  return <div className="us-clock" tabIndex={0}><Icon size={17} weight="fill" />
    {label} · {time(now)} ET
    {clock && <div role="tooltip">
      <strong>{label}</strong>
      <span>{time(now, true)} ET · {time(now, true, 'Asia/Kolkata')} IST</span>
      <span>Next open {time(clock.nextOpen, true)} ET</span>
      <span>Next close {time(clock.nextClose, true)} ET</span>
      {!clock.calendar && <span>Estimated schedule · calendar unavailable</span>}
      <span>Alpaca · {clock.feed.toUpperCase()} · {freshness}</span>
      <span>Updated {time(clock.lastEvent || clock.now, true)} ET</span>
    </div>}
  </div>;
}

export const Trend = memo(function Trend({ values, price, percent }: {
  values?: number[]; price?: number | null; percent?: number | null;
}) {
  if (!values || values.length < 2) return <span className="us-missing" title="Intraday history unavailable">—</span>;
  const points = values.map((value, i) => ({ value: i === values.length - 1 ? price ?? value : value, timestamp: String(i) }));
  return <span className={'us-trend ' + tone(percent)}><Sparkline points={points} /></span>;
});

const proxies = [
  ['S&P 500', 'SPY', 'SPDR S&P 500 ETF Trust'],
  ['Nasdaq Composite', 'ONEQ', 'Fidelity Nasdaq Composite Index ETF'],
  ['Dow Jones Industrial Average', 'DIA', 'SPDR Dow Jones Industrial Average ETF Trust'],
  ['Russell 2000', 'IWM', 'iShares Russell 2000 ETF'],
];
const symbols = proxies.map(([, symbol]) => symbol);

async function benchmark(signal: AbortSignal, date?: string): Promise<Stock | undefined> {
  const snapshot = await upstoxDataService.loadQuotes(signal).catch(() => null);
  const spx = snapshot?.quotes.find(row => row.id === 'spx');
  if (spx?.value != null && spx.timestamp && (!date || etDate(new Date(spx.timestamp).toISOString()) === date)) {
    const base = '/api/v1/market/upstox/indices/spx/';
    const [summary, bars] = await Promise.all([
      getSpotJson(base + 'summary',signal).then(parseSummary).catch(() => null),
      getSpotJson(base + 'minute',signal).then(parseBars).catch(() => []),
    ]);
    const lastTrade = new Date(spx.timestamp).toISOString();
    const day = etDate(lastTrade);
    const same = summary?.timestamp && etDate(new Date(summary.timestamp).toISOString()) === day;
    const formatter = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/New_York' });
    const points = bars.filter(b => formatter.format(b.start) === day);
    return { symbol: 'spx', name: 'S&P 500', price: spx.value, feed: 'Upstox', percent: spx.sessionChangePercent,
      change: spx.sessionChange, lastTrade, source: spx.freshness, open: same ? summary.open : null,
      low: same ? summary.low : null, high: same ? summary.high : null,
      trend: points.filter((_,i) => i % 5 === 0 || i === points.length - 1).map(b => b.close) };
  }
  const watch = await watchlistDataService.load(signal).catch(() => null);
  const index = watch?.rows.find(row => row.id === 'spx' && row.group === 'global' && row.quote);
  const quote = index?.quote;
  if (!quote || (date && quote.timestamp && etDate(quote.timestamp) !== date)) return;
  const history = await watchlistDataService.history('spx', '1D', signal).catch(() => []);
  const pct = quote.sessionChangePercent;
  return { symbol: 'spx', name: 'S&P 500', price: quote.value, feed: 'Twelve Data', percent: pct,
    change: pct > -100 ? quote.value * pct / (100 + pct) : null, high: quote.high, low: quote.low,
    lastTrade: quote.timestamp ?? undefined, source: index?.status, trend: history.map(p => p.value) };
}

export function UsMarketCards({ clock, revision, waiting }: { clock?: Clock; revision: number; waiting: boolean }) {
  const [cards, setCards] = useState<Stock[]>();
  const [failed, setFailed] = useState(false);
  const { prices, disconnected } = useUsPrices(clock?.enabled && !closed(clock) ? symbols : [], 3);
  useEffect(() => {
    if (waiting) return;
    const controller = new AbortController();
    const { signal } = controller;
    const load = async () => {
      const [rows, index] = await Promise.all([
        getUs<Stock[]>('/series?indices=true&symbols=' + symbols.join(','), signal).catch(() => null),
        benchmark(signal, clock?.date),
      ]);
      const next = Array.isArray(rows) ? [...rows] : [];
      if (index) next.unshift(index);
      if (signal.aborted) return;
      setFailed(!rows);
      setCards(prev => rows ? next : [...next, ...(prev ?? []).filter(r => r.symbol !== 'spx')]);
    };
    void load();
    const timer = clock && !closed(clock) ? setInterval(load, 180000) : undefined;
    return () => { controller.abort(); clearInterval(timer); };
  }, [clock?.date, clock?.session, revision, waiting]);
  return <section className="us-cards" aria-label="US market benchmarks">
    {proxies.map(([name, symbol, fund]) => {
      const data = cards?.find(r => r.symbol === symbol || (symbol === 'SPY' && r.symbol === 'spx'));
      if (!data || data.price == null) return <div className={'us-card' + (!cards ? ' us-skeleton' : '')} key={symbol}>
        <strong>{name}</strong><span>{cards ? 'Unavailable' : 'Loading…'}</span></div>;
      const actual = data.symbol === 'spx';
      const row = overlay(data, actual ? undefined : prices[symbol]);
      const value = (n?: number | null) => n == null ? '—' : formatValue(n, 2);
      const stale = row.source?.toUpperCase() === 'STALE' || (!actual && (failed || disconnected))
        || (actual && row.lastTrade && Math.min(Date.now(), Date.parse(clock?.regularClose ?? '') || Date.now())
          - Date.parse(row.lastTrade) > 180000);
      const status = row.source?.toUpperCase() === 'DELAYED' ? 'Delayed' : stale ? 'Stale' : '';
      const title = [actual ? name : fund, 'Open ' + value(row.open) + ' · High ' + value(row.high),
        'Low ' + value(row.low) + ' · Close ' + value(row.price), row.feed + ' · ' + (row.source ?? ''),
        row.lastTrade ? time(row.lastTrade, true) + ' ET' : 'Update time unavailable'].join('\n');
      const body = <><strong>{name}{status && <small> · {status}</small>}</strong>
        {!actual && <small>{symbol} · {fund}</small>}
        <b>{actual ? '' : '$'}{value(row.price)}</b>
        <span className={tone(row.percent)}>{signed(row.percent)} <small>{signed(row.change, '')}</small></span>
        <Trend values={row.trend} price={row.price} percent={row.percent} /></>;
      return <MarketLink className="us-card" key={symbol} href={actual ? indexUrl('spx') : stockPath(symbol)}
        title={title}>{body}</MarketLink>;
    })}
  </section>;
}
