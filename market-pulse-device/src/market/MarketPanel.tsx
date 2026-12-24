import { Radio, RadioTower, Unplug, Wifi, WifiOff } from 'lucide-react';
import { memo, useLayoutEffect, useRef, useState } from 'react';
import { useMarketStore } from '../stores/marketStore';
import { useSettingsStore } from '../stores/settingsStore';
import { direction, formatPercent, formatPrice } from './quotes';
import { SparklineChart } from './SparklineChart';
import {empty} from './catalog';
import {prefs,row} from '../core/preferences';
import {chart} from '../core/navigation';
import type { MarketInstrument } from './types';

const labels = {
  DEMO: 'DEMO', CONNECTING: 'CONNECTING', CONNECTED: 'LIVE', DISCONNECTED: 'OFFLINE',
  RECONNECTING: 'RECONNECTING', UNAVAILABLE: 'UNAVAILABLE', PARTIAL: 'PARTIAL', CACHED: 'CACHED',
  MARKET_CLOSED: 'MARKET CLOSED', DELAYED: 'DELAYED', LOCKED: 'LOCKED', STALE: 'STALE',
};

export function Unlock() {
  const live = useMarketStore(s => s.live);
  const [error, setError] = useState('');
  return (
    <form className="unlock flex items-center" onSubmit={async e => {
      e.preventDefault();
      const form = e.currentTarget;
      const pin = String(new FormData(form).get('pin'));
      form.reset();
      try { await live?.unlock(pin); }
      catch { setError('Check PIN or retry later'); }
    }}>
      <input type="password" name="pin" required pattern="[0-9]{4}" maxLength={4}
        inputMode="numeric" autoComplete="off" placeholder="PIN" aria-label="Market Pulse PIN" />
      <button>Unlock</button>
      {error && <small>{error}</small>}
    </form>
  );
}

function MarketHeader() {
  const status = useMarketStore(s => s.status);
  const paused = useMarketStore(s => s.paused);
  const timezone = useSettingsStore(s => s.timezone);
  const offline = status === 'DISCONNECTED' || status === 'RECONNECTING';
  const updated = useMarketStore(s => offline ? s.lastUpdated : 0);
  const Icon = offline ? WifiOff : status === 'UNAVAILABLE' ? Unplug : status === 'DEMO' ? Wifi
    : status === 'CONNECTED' ? RadioTower : Radio;
  return (
    <header className="flex items-center justify-between">
      <div className="feed-state flex items-center" data-status={status} role="status">
        {labels[status]}
        {paused && status === 'DEMO' && <small>PAUSED</small>}
        {!!updated && <small>Last updated {new Date(updated).toLocaleTimeString('en-GB', { timeZone: timezone })}</small>}
      </div>
      {status === 'LOCKED' && <Unlock />}
      <Icon aria-label={offline ? 'Backend offline' : 'Market feed'} strokeWidth={2.4} />
    </header>
  );
}

function Price({ quote }: { quote: MarketInstrument }) {
  const motion=prefs(p=>p.motion);
  const ref = useRef<HTMLSpanElement>(null);
  const previous = useRef(quote.currentPrice);
  useLayoutEffect(() => {
    const delta = quote.currentPrice === null || previous.current === null ? 0 : quote.currentPrice - previous.current;
    previous.current = quote.currentPrice;
    if (!motion || !delta || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const animation = ref.current?.animate(
      [{ color: `var(--${direction(delta)})` }, { color: 'var(--text-primary)' }],
      { duration: 350, easing: 'ease-out' },
    );
    return () => animation?.cancel();
  }, [quote.currentPrice,motion]);
  return <span className="price" ref={ref}>{formatPrice(quote)}</span>;
}

const clock = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', timeStyle: 'medium' });

function Details({ quote }: { quote: MarketInstrument }) {
  const change = quote.change;
  return (
    <span className="details">
      <span>Prev {formatPrice({ ...quote, currentPrice: quote.previousClose })}</span>
      <span>Δ {change === null ? '—' : (change > 0 ? '+' : '') + change.toFixed(quote.decimalPlaces)}</span>
      <span>{quote.lastUpdated ? clock.format(quote.lastUpdated) + ' IST' : '—'}</span>
      <span>{quote.marketStatus} · {quote.dataStatus}</span>
    </span>
  );
}

const MarketRow = memo(function MarketRow({ symbol,screen,index }: { symbol:string;screen:string;index:number }) {
  const base = empty(symbol);
  const {precision,absolute,sparks}=prefs();
  const quote = useMarketStore(s => s.instruments[base.id]) ?? base;
  const [details, show] = useState(false);
  const live = quote.source === 'UPSTOX';
  const state = quote.dataStatus;
  const badge = state && state !== 'FRESH' && (quote.marketStatus === 'OPEN' || state !== 'CACHED')
    ? state : quote.marketStatus === 'OPEN' || quote.marketStatus === 'UNKNOWN' ? '' : quote.marketStatus;
  return (
    <li data-slot={index} data-screen={screen} onClick={()=>chart(symbol)} className="market-row grid items-center" data-instrument={quote.id} data-freshness={state}>
      <div>
        <h2 title={quote.displayName}>{quote.displayName}</h2>
        <div className="row-caption flex items-center">
          {quote.unit && <span className="unit">{live && 'MCX FUT · '}{quote.unit}</span>}
          {badge && <span className="closed">{badge}</span>}
        </div>
      </div>
      <div className="flex flex-col items-start">
        <Price key={quote.contract?.instrumentKey ?? quote.source ?? quote.id} quote={precision==='Auto'?quote:{...quote,decimalPlaces:Number(precision)}} />
        <span className={`change ${direction(quote.changePercent ?? 0)}`}>{absolute?quote.change?.toFixed(quote.decimalPlaces)??"—":formatPercent(quote.changePercent)}</span>
      </div>
      <button className="chart-slot" data-market="" aria-pressed={details}
        aria-label={quote.displayName + ' quote details'} onClick={e=>{if(live){e.stopPropagation();show(!details)}}}>
        {details && live ? <Details quote={quote} />
          : live && quote.currentPrice !== null && quote.historicalPrices.length < 2
            ? <span className="history-pending">History pending</span>
            : sparks&&<SparklineChart prices={quote.historicalPrices} percent={quote.changePercent ?? 0} />}
      </button>
    </li>
  );
});

export const MarketPanel = memo(function MarketPanel({screen='CLASSIC'}:{screen?:'CLASSIC'|'DIGITAL'}) {
  const slots=prefs(p=>row(p,screen).slots);
  return (
    <section className="market-panel grid" aria-label="Markets">
      <MarketHeader />
      <ul className="grid grid-rows-4">
        {slots.map((symbol,index) => <MarketRow screen={screen} index={index} key={symbol} symbol={symbol} />)}
      </ul>
    </section>
  );
});
