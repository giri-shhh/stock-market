import { useEffect, useId, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { ArrowClockwise, CalendarBlank, ChartBar, Clock, Heartbeat, Info, Play, Sword, TrendUp, Trophy } from '@phosphor-icons/react';
import { parseConstituents, useIndexResource } from '@/features/market-pulse/indexDataService';
import { breadth } from '@/features/market-pulse/indexModel';
import { sessionDateLabel } from '@/features/market-pulse/marketFormat';
import { upstoxDataService, type UpstoxQuote } from '@/features/market-pulse/upstoxDataService';
import { useUpstoxMarket } from '@/features/market-pulse/useUpstoxMarket';
import { BattleChart } from './BattleChart';
import { BattleFighters } from './BattleFighters';
import { minuteLabel, moveLabel, priceLabel, secondLabel, signedPoints, useBattleFeed } from './battleFeed';
import type { BattleCandle, BattleEvent, BattleFrame, BattleState, Side } from './battleFeed';
import './market-wars.css';

const noCandles: BattleCandle[] = [];
const powerHint = 'Power is each side’s share of absolute NIFTY 50 movement from valid one-second deltas in the last 60 seconds. Buy and sell volume is a separate measure.';
const leaderHint = 'The leader is determined by NIFTY 50 versus its previous official close. Attack counts measure how many seconds moved in each direction, so they can favor the other side.';
const phaseLabels = {
  LOADING: 'Loading session', PRE_OPEN: 'Pre-open', LIVE: 'Live battle', PAUSED: 'Session paused',
  AWAITING_CLOSE: 'Awaiting official close', CLOSED: 'Market closed', HOLIDAY: 'Exchange holiday',
} as const;

function useClock() {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

function Hint({ label, children }: { label: string; children: string }) {
  const id = useId();
  return <span className="mw-hint">
    <button type="button" aria-label={label} aria-describedby={id}><Info aria-hidden="true" /></button>
    <span id={id} role="tooltip">{children}</span>
  </span>;
}

function Leader({ frame, replay }: { frame: BattleFrame | undefined; replay: boolean }) {
  const complete = (frame?.phase === 'CLOSED' || frame?.phase === 'HOLIDAY') && frame.leader !== null;
  const leader = frame?.leader;
  return <div className="mw-stat mw-stat-leader">
    <Trophy aria-hidden="true" weight="duotone" />
    <div><span className="mw-stat-label">{complete ? (replay ? 'Replay result' : 'Session result') : 'Current leader'}
      <Hint label="How the leader is determined">{leaderHint}</Hint></span>
      <strong>{complete ? leader === 'TIED' ? 'Draw' : leader === 'BULLS' ? 'Bulls win' : 'Bears win'
        : leader === 'TIED' ? 'Tied' : leader === 'BULLS' ? 'Bulls' : leader === 'BEARS' ? 'Bears' : '—'}</strong>
      <small>{complete ? priceLabel(frame.price) + ' close' : 'Vs. previous close'}</small>
    </div>
  </div>;
}

function Power({ side, value }: { side: Side; value?: number }) {
  const isBull = side === 'BULL';
  return <div className={isBull ? 'mw-power mw-power--bull' : 'mw-power mw-power--bear'}>
    <div><span>{isBull ? 'Bull power' : 'Bear power'} <Hint label={isBull ? 'How Bull power is calculated' : 'How Bear power is calculated'}>{powerHint}</Hint></span>
      <strong>{value === undefined ? '—' : value + '%'}</strong></div>
    <div className="mw-power-track" role="meter" aria-label={isBull ? 'Bull power' : 'Bear power'} aria-valuemin={0}
      aria-valuemax={100} aria-valuenow={value} aria-valuetext={value === undefined ? 'Unavailable' : value + '%'}>
      <span style={{ width: (value ?? 0) + '%' }} />
    </div>
  </div>;
}

function sessionChange(frame?: BattleFrame) {
  const change = frame?.change ?? null, percentage = frame?.changePercent ?? null;
  return {
    points: change === null ? '—' : signedPoints(change) + ' pts',
    percent: percentage === null ? '—' : signedPoints(percentage) + '%',
    color: change === null || change === 0 ? '' : change > 0 ? 'mw-positive' : 'mw-negative',
  };
}

function Arena({ frame, action }: { frame: BattleFrame | undefined; action: BattleEvent | null }) {
  const change = sessionChange(frame);
  const checkpoint = frame?.phase === 'AWAITING_CLOSE' ? 'Awaiting official close'
    : frame?.phase === 'PRE_OPEN' ? 'Waiting for market open' : null;
  return <section className="mw-arena" aria-label="Battle arena">
    <BattleFighters event={action} />
    <dl className="mw-market-stat mw-market-stat--left">
      <div><dt>Prev. close</dt><dd>{priceLabel(frame?.previousClose)}</dd></div>
      <div><dt>Open</dt><dd>{priceLabel(frame?.open)}</dd></div>
    </dl>
    <div className="mw-price">
      <div className="mw-price-inner">
        <span>NIFTY 50</span>
        <strong className={change.color}>{priceLabel(frame?.price)}</strong>
        <small className={change.color}>{frame?.change != null ? change.points + ' (' + change.percent + ')' : checkpoint ?? 'Spot index'}</small>
      </div>
    </div>
    <dl className="mw-market-stat mw-market-stat--right">
      <div><dt>Day high</dt><dd className="mw-positive">{priceLabel(frame?.high)}</dd></div>
      <div><dt>Day low</dt><dd className="mw-negative">{priceLabel(frame?.low)}</dd></div>
    </dl>
    <div className="mw-team mw-team--bull"><strong>BULLS</strong><span>BUYERS</span></div>
    <div className="mw-team mw-team--bear"><strong>BEARS</strong><span>SELLERS</span></div>
    <Power side="BULL" value={frame?.power?.bull} />
    <Power side="BEAR" value={frame?.power?.bear} />
  </section>;
}

function Events({ events, selected, onSelect }: {
  events: BattleEvent[]; selected?: string; onSelect: (event: BattleEvent) => void;
}) {
  return <section className="mw-panel mw-events" aria-label="Battle events">
    <header className="mw-panel-heading"><h2><Sword aria-hidden="true" /> Battle events</h2><span>IST</span></header>
    {events.length
      ? <ol>{[...events].reverse().map((event) => <li key={event.id}>
        <button type="button" onClick={() => onSelect(event)} aria-pressed={event.id === selected}
          className={event.side === 'BULL' ? 'mw-event--bull' : 'mw-event--bear'}>
          <time dateTime={new Date(event.timestamp).toISOString()}>{secondLabel(event.timestamp)}</time>
          <span className="mw-event-icon" aria-hidden="true">{event.side === 'BULL' ? '▲' : '▼'}</span>
          <span className="mw-event-move"><strong>{moveLabel(event)}</strong><small>{priceLabel(event.price)}</small></span>
          <strong className="mw-event-points">{event.delta != null ? signedPoints(event.delta) : '—'} <small>pts</small></strong>
        </button>
      </li>)}</ol>
      : <p className="mw-event-empty">Scored moves will appear here.</p>}
  </section>;
}

function Scoreboard({ frame, coverage, vix, replay }: {
  frame?: BattleFrame; coverage?: { advancing: number; declining: number; flat: number; unpriced: number; total: number };
  vix?: UpstoxQuote; replay: boolean;
}) {
  const change = sessionChange(frame);
  return <section className="mw-scoreboard" aria-label="Session scoreboard">
    <div className="mw-stat"><TrendUp aria-hidden="true" weight="duotone" />
      <div><span className="mw-stat-label">Session change</span><strong className={change.color}>{change.percent}</strong>
        <small>{change.points}</small></div>
    </div>
    <div className="mw-stat"><Sword aria-hidden="true" weight="duotone" />
      <div><span className="mw-stat-label">Attacks</span>
        <strong><span className="mw-positive" aria-label={frame?.bulls == null ? 'Bull attacks unavailable' : frame.bulls + ' bull attacks'}>{frame?.bulls ?? '—'}</span>
          <span className="mw-divider"> / </span>
          <span className="mw-negative" aria-label={frame?.bears == null ? 'Bear attacks unavailable' : frame.bears + ' bear attacks'}>{frame?.bears ?? '—'}</span></strong>
        <small>{frame?.since ? 'Since ' + minuteLabel(frame.since) + ' IST' : replay ? 'Replay session'
          : frame?.bulls == null ? 'Unavailable' : 'Bull / Bear'}</small>
      </div>
    </div>
    <div className="mw-stat"><ChartBar aria-hidden="true" weight="duotone" />
      <div><span className="mw-stat-label">NIFTY 50 breadth</span>
        {coverage ? <>
          <strong className="mw-breadth"><span className="mw-positive" aria-label={coverage.advancing + ' advancing'}>▲ {coverage.advancing}</span>
            <span className="mw-negative" aria-label={coverage.declining + ' declining'}>▼ {coverage.declining}</span>
            <span aria-label={coverage.flat + ' unchanged'}>= {coverage.flat}</span></strong>
          <small>{coverage.total - coverage.unpriced}/{coverage.total} constituents quoted</small>
        </> : <><strong>—</strong><small>Unavailable</small></>}
      </div>
    </div>
    <div className="mw-stat"><Heartbeat aria-hidden="true" weight="duotone" />
      <div><span className="mw-stat-label">India VIX</span><strong>{priceLabel(vix?.value)}</strong>
        <small className={vix?.sessionChangePercent == null ? undefined : vix.sessionChangePercent < 0 ? 'mw-negative' : 'mw-positive'}>
          {vix?.sessionChangePercent != null ? signedPoints(vix.sessionChangePercent) + '%' : 'Unavailable'}</small></div>
    </div>
    <Leader frame={frame} replay={replay} />
  </section>;
}

function statusLabel(frame: BattleFrame | undefined, failed: boolean, replay: boolean) {
  if (failed) return frame ? 'Reconnecting' : 'Battle feed unavailable';
  if (!frame) return 'Connecting';
  if (replay) return frame.phase === 'CLOSED' ? 'Replay complete' : 'Fixture replay';
  if (frame.phase !== 'LIVE') return phaseLabels[frame.phase];
  if (frame.connection !== 'CONNECTED') return frame.connection === 'DISABLED' || frame.connection === 'UNAVAILABLE'
    ? 'Upstox unavailable' : 'Waiting for Upstox';
  return frame.asOf !== null && frame.clock - frame.asOf < 4_000 ? 'Live battle' : 'Waiting for index ticks';
}

function BattleScreen({ battle, failed, replay, now, candles, loading, coverage, vix, onMode, onRestart }: {
  battle?: BattleState; failed: boolean; replay: boolean; now: number; candles: BattleCandle[]; loading: boolean;
  coverage?: Parameters<typeof Scoreboard>[0]['coverage']; vix?: UpstoxQuote;
  onMode: (replay: boolean) => void; onRestart?: () => void;
}) {
  const [selected, select] = useState<BattleEvent>();
  const { frame } = battle ?? {};
  const activeSelection = frame && selected?.id.includes('/' + frame.session + '/') ? selected : undefined;
  const status = statusLabel(frame, failed, replay);
  const clock = replay ? frame?.clock : now;
  return <main className="mw-page">
    <div className="mw-dashboard">
      <header className="mw-header">
        <div className="mw-title"><Sword aria-hidden="true" weight="duotone" /><h1>Market <em>Wars</em></h1></div>
        <div className="mw-modes" role="group" aria-label="Battle mode">
          <button type="button" onClick={() => onMode(false)} aria-pressed={!replay}>Live</button>
          <button type="button" onClick={() => onMode(true)} aria-pressed={replay}><Play aria-hidden="true" size={12} /> Replay</button>
        </div>
        <div className="mw-header-meta">
          <span className={'mw-status' + (status === 'Live battle' ? ' mw-status--live' : replay ? ' mw-status--replay' : '')}
            role="status"><i />{status}</span>
          <span className="mw-session"><CalendarBlank aria-hidden="true" />
            <span>{frame?.session ? sessionDateLabel(frame.session) : 'NSE session'}
              {frame?.opensAt ? <small>{minuteLabel(frame.opensAt)} – {minuteLabel(frame.closesAt)} IST</small> : null}</span>
          </span>
          <span className="mw-clock"><Clock aria-hidden="true" />{clock === undefined ? '—' : secondLabel(clock) + ' IST'}</span>
          {onRestart && <button type="button" className="mw-restart" onClick={onRestart} title="Restart replay" aria-label="Restart replay">
            <ArrowClockwise aria-hidden="true" /></button>}
        </div>
      </header>
      <Arena frame={frame} action={failed ? null : battle?.action ?? null} />
      <BattleChart candles={candles} hits={battle?.hits ?? noHits} selected={activeSelection} loading={loading} />
      <Events events={battle?.events ?? noEvents} selected={activeSelection?.id} onSelect={select} />
      <Scoreboard {...{ frame, coverage, vix, replay }} />
    </div>
  </main>;
}

const noHits: BattleState['hits'] = [];
const noEvents: BattleEvent[] = [];

function LiveWars({ onMode }: { onMode: (replay: boolean) => void }) {
  const now = useClock();
  const feed = useBattleFeed(null);
  const market = useUpstoxMarket(upstoxDataService, 0, now, 'indices');
  const frame = feed.battle?.frame;
  const date = frame?.session ?? null;
  const allowLast = frame?.phase === 'HOLIDAY' || frame?.phase === 'CLOSED';
  const candles = date === market.history.session || allowLast && !frame?.price ? market.history.candles : noCandles;
  const members = useIndexResource(date && frame?.phase !== 'LOADING' ? '/nifty-50/constituents' : null, parseConstituents, 35_000);
  const coverage = useMemo(() => {
    if (!members.value?.length) return undefined;
    const counts = breadth(members.value, date, now);
    return counts.unpriced === members.value.length ? undefined : { ...counts, total: members.value.length };
  }, [members.value, date, now]);
  const risk = market.rows.find(({ id }) => id === 'india-vix');
  const vix = risk?.quote?.session === date && (risk.status === 'Live' || risk.status === 'Market closed'
    || risk.status === 'Snapshot') ? risk.quote : undefined;
  return <BattleScreen {...feed} {...{ now, onMode, candles, coverage, vix }} replay={false}
    loading={!market.historyLoaded || !frame} />;
}

function ReplayWars({ start, onMode, onRestart }: { start: number; onMode: (replay: boolean) => void; onRestart: () => void }) {
  const feed = useBattleFeed(start);
  return <BattleScreen {...feed} now={start} onMode={onMode} onRestart={onRestart} replay
    candles={feed.battle?.candles ?? noCandles} loading={!feed.battle && !feed.failed} />;
}

export default function MarketWarsPage() {
  const [params, setParams] = useSearchParams();
  const [started, setStarted] = useState(Date.now);
  useEffect(() => {
    const previous = document.title;
    document.title = 'Market Wars | Market Pulse';
    return () => { document.title = previous; };
  }, []);
  const onMode = (next: boolean) => {
    if (next === (params.get('mode') === 'replay')) return;
    if (next) setStarted(Date.now());
    setParams(next ? { mode: 'replay' } : {});
  };
  return params.get('mode') === 'replay'
    ? <ReplayWars key={started} start={started} onMode={onMode} onRestart={() => setStarted(Date.now())} />
    : <LiveWars onMode={onMode} />;
}
