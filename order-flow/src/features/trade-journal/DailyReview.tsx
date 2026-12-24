import { Dropdown } from '@/components/common/Dropdown';
import { GrowwTrades } from './GrowwTrades';
import { memo, useState } from 'react';
import { CaretLeft, CaretRight, CheckCircle, TrendDown, TrendUp } from '@phosphor-icons/react';
import {
  today,
  shift,
  label,
  fmt,
  tone,
  clock,
  detail,
  useData,
  type Calendar,
  type Metrics,
  type Trade,
  type Page,
  type Day,
} from './journal';
import { TradeEntry } from './TradeEntry';
import { JournalTradeChart } from './JournalTradeChart';
import { JournalDailyChecklist, JournalTradeReflection, useReview } from './Review';

type MonthProps = { date: string; calendar: Calendar; go: Page['go'] };
export function JournalMonthSummary({ date, calendar, go }: MonthProps) {
  const first = date.slice(0, 7) + '-01';
  const next = shift(first, 0, 1);
  const values = Object.entries(calendar);
  const beforeFees = values.some(([, m]) => m.beforeFees);
  const cumulative = beforeFees ? 'cumulativeGross' : 'cumulative';
  const net = values.length ? values.at(-1)![1][cumulative] : 0;
  const series = [0, ...values.map(([, m]) => m[cumulative] ?? 0)];
  const min = Math.min(...series),
    span = Math.max(...series) - min || 1;
  const points = series.map((n, i) => [(i * 120) / (series.length - 1 || 1), 40 - ((n - min) * 35) / span]);
  return (
    <>
      <div className="j-line">
        <button aria-label="Previous month" onClick={() => go(shift(first, 0, -1))}>
          <CaretLeft />
        </button>
        <h2>{label(first, { month: 'long', year: 'numeric' })}</h2>
        <button aria-label="Next month" disabled={next > today()} onClick={() => go(next)}>
          <CaretRight />
        </button>
      </div>
      <div className="j-line j-month">
        <div>
          <b key={date.slice(0, 7)} className={tone(net)}>
            {fmt(net)}
          </b>
          <small>
            {next > today() ? 'Month to date' : 'Month total'}
            {beforeFees ? ' · Before fees' : net == null ? ' · Charges missing' : ''}
          </small>
        </div>
        {net != null && values.length > 0 && (
          <svg viewBox="-3 0 126 46" width="38%" className={tone(net)}>
            <polyline points={points.join(' ')} stroke="currentColor" strokeWidth="2" fill="none" />
            {values.map(([d, m], i) => (
              <circle key={d} cx={points[i + 1][0]} cy={points[i + 1][1]} r="5" fill="transparent">
                <title>
                  {d} · {fmt(m[cumulative])}
                </title>
              </circle>
            ))}
          </svg>
        )}
      </div>
    </>
  );
}

export function intensity(value: number, values: number[]) {
  const sorted = values
    .map(Math.abs)
    .filter(Boolean)
    .sort((a, b) => a - b);
  const cap = sorted[Math.floor((sorted.length - 1) * 0.85)] || 1;
  return 10 + Math.round(27 * Math.sqrt(Math.min(1, Math.abs(value) / cap)));
}
function dailyPnl(m?: Metrics) {
  return m?.beforeFees ? m.gross : m?.net;
}

export const JournalPnlCalendar = memo(function JournalPnlCalendar({ date, calendar, go }: MonthProps) {
  const first = date.slice(0, 7) + '-01',
    next = shift(first, 0, 1);
  const offset = (new Date(first).getUTCDay() + 6) % 7;
  const count = Number(shift(next, -1).slice(-2));
  const [hover, setHover] = useState('');
  const values = Object.values(calendar).map((m) => dailyPnl(m) || 0);
  return (
    <div className="j-grid" onMouseLeave={() => setHover('')}>
      {'Mon Tue Wed Thu Fri Sat Sun'.split(' ').map((d) => (
        <small key={d}>{d}</small>
      ))}
      {Array.from({ length: Math.max(35, Math.ceil((count + offset) / 7) * 7) }, (_, i) => {
        const d = shift(first, i - offset);
        if (d < first || d >= next) return <span key={d} />;
        const m = calendar[d],
          n = dailyPnl(m);
        return (
          <button
            key={d}
            aria-label={d}
            aria-pressed={d === date}
            data-today={d === today()}
            disabled={d > today()}
            style={
              m?.count && n != null
                ? {
                    background:
                      'color-mix(in srgb, ' +
                      (n > 0 ? 'var(--pf-accent)' : n < 0 ? 'var(--pf-red)' : 'var(--pf-warning)') +
                      ' ' +
                      intensity(n, values) +
                      '%,var(--pf-subtle))',
                  }
                : {}
            }
            onMouseEnter={() => setHover(d)}
            onFocus={(e) => {
              if (e.target.matches(':focus-visible')) setHover(d);
            }}
            onBlur={() => setHover('')}
            onKeyDown={(e) => {
              if (e.key === 'Escape') setHover('');
              const delta: Record<string, number> = {
                ArrowLeft: -1,
                ArrowRight: 1,
                ArrowDown: 7,
                ArrowUp: -7,
              };
              if (delta[e.key]) {
                e.preventDefault();
                const target = shift(d, delta[e.key]);
                if (target <= today()) {
                  go(target);
                  requestAnimationFrame(() =>
                    document.querySelector<HTMLButtonElement>('.j-grid [aria-pressed=true]')?.focus(),
                  );
                }
              }
            }}
            onClick={() => {
              setHover('');
              go(d);
            }}
            onDoubleClick={() => go(d, '', 'trades')}
          >
            {i - offset + 1}
          </button>
        );
      })}
      {hover && (
        <div role="tooltip" className="j-tip">
          {hover}
          {'\n'}
          {calendar[hover]
            ? ['gross', 'net', 'count', 'wins', 'losses', 'winRate', 'charges', 'r']
                .map(
                  (k) =>
                    k +
                    '  ' +
                    (calendar[hover][k]?.toLocaleString('en-IN', { maximumFractionDigits: 2 }) ?? '—'),
                )
                .join('\n')
            : 'No trades'}
          {'\n'}
          {calendar[hover]?.reviewed ? 'Reviewed' : 'Pending review'}
        </div>
      )}
    </div>
  );
});

export function JournalSessionTrades({
  trades,
  selected,
  select,
}: {
  trades: Trade[];
  selected?: Trade;
  select: (t: Trade) => void;
}) {
  return (
    <div className="j-list">
      {trades.map((t) => {
        const f = t.position.fills[0],
          Icon = f.units > 0 ? TrendUp : TrendDown;
        return (
          <button key={t.key} aria-pressed={selected?.key === t.key} onClick={() => select(t)}>
            <Icon size={20} className={tone(f.units)} />
            <span title={t.position.symbol}>
              {t.position.symbol}
              <small>
                {clock(f.time)} · {t.fields.setup || t.fields.strategy || t.position.broker}
              </small>
            </span>
            <span className={tone(t.result.net)}>
              {fmt(t.result.net)}
              <small>
                {!t.result.complete ? 'OPEN · ' : ''}
                {fmt(t.result.r, 'R')}
              </small>
            </span>
          </button>
        );
      })}
      {!trades.length && <p>No journal entries on this date.</p>}
    </div>
  );
}

export function JournalDailySummary({
  holidays,
  date,
  go,
  m,
  reviewed,
  toggle,
}: Pick<Page, 'date' | 'go'> & { holidays: string[]; m: Metrics; reviewed: boolean; toggle: () => void }) {
  const [open, setOpen] = useState('');
  function adjacent(n: number) {
    let d = shift(date, n);
    while ([0, 6].includes(new Date(d).getUTCDay()) || holidays.includes(d)) d = shift(d, n);
    return d;
  }
  const metrics = {
    [m.beforeFees ? 'Gross P&L' : 'Net P&L']: fmt(dailyPnl(m)),
    'Win rate': m.winRate == null ? '—' : m.winRate.toFixed(1) + '%',
    Trades: m.wins + 'W  ' + m.losses + 'L' + (m.flat ? '  ' + m.flat + 'BE' : ''),
    'Net R': fmt(m.r, 'R') + (m.r != null && m.missingR ? ' *' : ''),
  };
  return (
    <header>
      <div className="j-line">
        <button aria-label="Previous day" onClick={() => go(adjacent(-1))}>
          <CaretLeft />
        </button>
        <h1>{label(date, { weekday: 'long', day: 'numeric', month: 'long' })}</h1>
        <button aria-label="Next day" disabled={adjacent(1) > today()} onClick={() => go(adjacent(1))}>
          <CaretRight />
        </button>
        <button className="j-end" onClick={toggle}>
          <CheckCircle className={reviewed ? 'j-up' : ''} size={18} />
          {reviewed ? 'Reviewed' : 'Pending review'}
        </button>
      </div>
      <div className="j-metrics">
        {Object.entries(metrics).map(([key, value], i) => (
          <button
            key={key}
            onClick={() => setOpen(open === key ? '' : key)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') setOpen('');
            }}
          >
            <small>
              {key}
              {i === 0 && m.beforeFees ? ' · Before fees' : i === 0 && m.net == null ? ' · Missing charges' : ''}
              {i === 3 && !!m.missingR ? (m.r == null ? ' · Stop or fees missing' : ' · Partial coverage') : ''}
            </small>
            <b className={tone(i === 0 ? dailyPnl(m) : i === 3 ? m.r : 0)}>{value}</b>
            {i === 1 && m.winRate != null && (
              <i
                style={{
                  background: 'linear-gradient(to right,var(--pf-accent) ' + m.winRate + '%,var(--pf-red) 0)',
                }}
              />
            )}
          </button>
        ))}
      </div>
      {open && (
        <button className="j-tip" onClick={() => setOpen('')}>
          {detail(m)}
        </button>
      )}
    </header>
  );
}

export function DailyReview(page: Page) {
  const { session, date, tradeId, go } = page;
  const [revision, setRevision] = useState('');
  const cal = useData<Calendar>(
    session,
    'calendar?month=' + date.slice(0, 7),
    !session.account.startsWith('GROWW:'),
    revision,
  );
  const day = useData<Day>(session, 'daily?date=' + date, false, revision);
  const [replayId, setReplayId] = useState('');
  const [collapsed, collapse] = useState(false);
  const selected = day.data?.trades.find((t) => t.key === tradeId) ?? day.data?.trades[0];
  const replay = !!selected && replayId === date + selected.key;
  const setReplay = (active: boolean) => setReplayId(active && selected ? date + selected.key : '');
  const month = { date, go, calendar: cal.data ?? {} };
  function refresh() {
    cal.reload();
    day.reload();
  }
  return (
    <div className="j-daily" data-replay={replay} data-collapsed={collapsed}>
      <button className="j-collapse" onClick={() => collapse(!collapsed)}>
        {collapsed ? 'Show' : 'Hide'} calendar
      </button>
      <aside className="j-card">
        {cal.error ? (
          <button onClick={cal.reload}>{cal.error} · Retry</button>
        ) : !cal.data ? (
          <div className="j-loading" />
        ) : (
          <>
            <JournalMonthSummary {...month} />
            <JournalPnlCalendar {...month} />
          </>
        )}
        <div className="j-line j-heading">
          <h2>{session.account.startsWith('GROWW:') ? 'Logged trades' : 'Session trades'}</h2>
          <span>{day.data?.trades.length ?? '—'}</span>
          <TradeEntry {...page} refresh={refresh} />
        </div>
        <JournalSessionTrades
          trades={day.data?.trades ?? []}
          selected={selected}
          select={(t) => go(date, t.key)}
        />
        <button className="j-link" onClick={() => go(date, tradeId, 'trades')}>
          View trade log ↗
        </button>
      </aside>
      {day.error ? (
        <button onClick={day.reload}>{day.error} · Retry</button>
      ) : day.data ? (
        <SessionDay
          key={date}
          {...page}
          day={day.data}
          selected={selected}
          replay={replay}
          setReplay={setReplay}
          refresh={refresh}
          onSync={setRevision}
          refreshMonth={cal.reload}
        />
      ) : (
        <div className="j-loading" />
      )}
    </div>
  );
}

function SessionDay({
  session,
  tradeId,
  date,
  go,
  day,
  selected,
  replay,
  setReplay,
  refresh,
  onSync,
  refreshMonth,
}: Page & {
  day: Day;
  selected?: Trade;
  replay: boolean;
  setReplay: (r: boolean) => void;
  refresh: () => void;
  onSync: (revision: string) => void;
  refreshMonth: () => void;
}) {
  const chart = !!tradeId;
  const groww = session.account.startsWith('GROWW:');
  const review = useReview(session, day.review, day.preferences, refreshMonth);
  return (
    <section className="j-right">
      <div hidden={replay}>
        {groww && chart && selected && <button onClick={() => go(date)}>Groww activity</button>}
        <JournalDailySummary
          holidays={day.holidays ?? []}
          date={date}
          go={go}
          m={day.summary}
          reviewed={review.fields.reviewed === 'true'}
          toggle={() => review.update({ reviewed: String(review.fields.reviewed !== 'true') })}
        />
      </div>
      <Dropdown
        className="j-collapse"
        aria-label="Trade"
        value={selected?.key}
        onChange={(e) => go(date, e.target.value)}
      >
        {day.trades.map((t) => (
          <option key={t.key} value={t.key}>
            {t.position.symbol}
          </option>
        ))}
      </Dropdown>
      {groww && (!selected || !chart) ? (
        <GrowwTrades
          key={date}
          session={session}
          date={date}
          onSync={onSync}
          openChart={selected ? () => go(date, selected.key) : undefined}
        />
      ) : selected ? (
        <JournalTradeChart
          key={selected.key}
          session={session}
          date={date}
          trade={selected}
          replay={replay}
          setReplay={setReplay}
        />
      ) : (
        <div className="j-card j-empty">
          <h2>No trades for this session</h2>
          <p>Select a trading day or add a trade to review its executions.</p>
        </div>
      )}
      <div className="j-bottom">
        <JournalTradeReflection key={selected?.key} session={session} trade={selected} refresh={refresh} />
        <JournalDailyChecklist review={review} />
      </div>
    </section>
  );
}
