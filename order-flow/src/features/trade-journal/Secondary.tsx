import { Dropdown } from '@/components/common/Dropdown';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  clock,
  detail,
  fmt,
  request,
  shift,
  today,
  tone,
  useData,
  type Edit,
  type Fields,
  type Metrics,
  type Page,
  type Trade,
} from './journal';
import { Editor } from './Review';
import { TradeEntry, AddExecution } from './TradeEntry';

const strategy = {
  name: 'Strategy name',
  description: 'Description',
  entry: 'Entry conditions',
  exit: 'Exit conditions',
  risk: 'Risk management',
  timeframe: 'Preferred timeframe',
  instruments: 'Instruments',
  checklist: 'Checklist',
};
const notes = {
  notes: 'Daily notes',
  plan: 'Pre-market plan',
  bias: 'Market bias',
  levels: 'Support and resistance',
  events: 'Upcoming events',
  post: 'Post-market review',
  lessons: 'Lessons learned',
  goals: 'Tomorrow’s improvement goals',
};
type Report = { summary: Metrics; charts: Record<string, Record<string, Metrics>> };
type Log = { total: number; rows: Trade[]; reviewed: string[] };
type Range = Page & { range: string };
function columns(t: Trade, reviewed: string[]) {
  const { position: p, result: r, fields: f } = t;
  const first = p.fills[0];
  return {
    Date: r.date,
    Instrument: p.symbol,
    Broker: p.broker,
    Exchange: p.exchange,
    Segment: p.segment,
    Direction: first.units > 0 ? 'LONG' : 'SHORT',
    Units: r.quantity,
    Entry: clock(first.time),
    'Entry price': r.entry,
    Exit: r.complete ? clock(p.fills.at(-1)!.time) : 'OPEN',
    'Exit price': r.exit,
    Minutes: r.minutes,
    Gross: r.gross,
    Charges: r.charges,
    Net: r.net,
    R: r.r,
    Strategy: f.strategy,
    Setup: f.setup,
    Mistakes: f.mistakes,
    Rating: f.rating,
    Reviewed: reviewed.includes(r.date) ? 'Yes' : 'No',
  };
}
function csv(value: unknown) {
  const text = String(value ?? '');
  return (
    '"' + (typeof value === 'string' && /^\s*[=+@-]/.test(text) ? "'" : '') + text.replaceAll('"', '""') + '"'
  );
}
function TradeLog(props: Range) {
  const { session, range, go } = props;
  const [page, setPage] = useState(0);
  const [params] = useSearchParams();
  const [filters, setFilters] = useState<Fields>({ strategy: params.get('strategy') || '' });
  const [hide, setHide] = useState<string[]>([]);
  const [error, setError] = useState('');
  const [selected, select] = useState<Trade>();
  const url = 'trades?' + range + '&' + new URLSearchParams(filters);
  const { data, error: failure, reload } = useData<Log>(session, url + '&page=' + page);
  const names = data?.rows.length ? Object.keys(columns(data.rows[0], data.reviewed)) : [];
  function filter(k: string, v: string) {
    setFilters({ ...filters, [k]: v });
    setPage(0);
  }
  async function download() {
    if (!data?.total) return;
    const lines = [names.map(csv).join(',')];
    try {
      for (let i = 0; i * 500 < data.total; i++) {
        const chunk = await request<Log>(session, url + '&size=500&page=' + i);
        chunk.rows.forEach((t) => lines.push(Object.values(columns(t, chunk.reviewed)).map(csv).join(',')));
      }
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([lines.join('\r\n')], { type: 'text/csv' }));
      a.download = 'journal.csv';
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    } catch (e) {
      setError((e as Error).message);
    }
  }
  return (
    <>
      <div className="j-line j-wrap">
        {Object.entries({ q: 'Search', broker: 'Broker', symbol: 'Instrument', strategy: 'Strategy' }).map(
          ([k, label]) => (
            <input
              key={k}
              placeholder={label}
              aria-label={label}
              value={filters[k] || ''}
              onChange={(e) => filter(k, e.target.value)}
            />
          ),
        )}
        <Dropdown aria-label="Outcome" onChange={(e) => filter('outcome', e.target.value)}>
          <option value="">All outcomes</option>
          <option value="1">Winners</option>
          <option value="-1">Losers</option>
          <option value="0">Break-even</option>
        </Dropdown>
        <Dropdown aria-label="Review status" onChange={(e) => filter('reviewed', e.target.value)}>
          <option value="">All reviews</option>
          <option value="true">Reviewed</option>
          <option value="false">Pending</option>
        </Dropdown>
        <Dropdown aria-label="Sort" onChange={(e) => filter('sort', e.target.value)}>
          <option value="date">Date</option>
          <option value="net">Net P&L</option>
          <option value="symbol">Instrument</option>
        </Dropdown>
        <button onClick={() => filter('desc', String(filters.desc === 'false'))}>
          {filters.desc === 'false' ? '↑' : '↓'}
        </button>
        <TradeEntry {...props} refresh={reload} />
        <TradeEntry {...props} refresh={reload} imports />
        <button disabled={!data?.total} onClick={download}>
          Export CSV
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
      {failure ? (
        <button onClick={reload}>{failure} · Retry</button>
      ) : !data ? (
        <div className="j-loading" />
      ) : !data.total ? (
        <p>No trades match these filters.</p>
      ) : (
        <>
          <details>
            <summary>Columns</summary>
            {names.map((k) => (
              <label key={k}>
                <input
                  type="checkbox"
                  checked={!hide.includes(k)}
                  onChange={(e) => setHide(e.target.checked ? hide.filter((v) => v !== k) : [...hide, k])}
                />
                {k}{' '}
              </label>
            ))}
          </details>
          <div className="j-table">
            <table>
              <thead>
                <tr>
                  <th />{' '}
                  {names
                    .filter((k) => !hide.includes(k))
                    .map((k) => (
                      <th key={k}>{k}</th>
                    ))}
                </tr>
              </thead>
              <tbody>
                {data.rows.map((t) => (
                  <tr key={t.key} onClick={() => go(t.result.date, t.key)}>
                    <td>
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          select(t);
                        }}
                      >
                        Details
                      </button>
                    </td>
                    {Object.entries(columns(t, data.reviewed))
                      .filter(([k]) => !hide.includes(k))
                      .map(([k, v]) => (
                        <td key={k} className={k === 'Net' ? tone(t.result.net) : ''}>
                          {typeof v === 'number'
                            ? v.toLocaleString('en-IN', { maximumFractionDigits: 4 })
                            : v || '—'}
                        </td>
                      ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="j-line">
            <button disabled={!page} onClick={() => setPage(page - 1)}>
              Previous
            </button>
            {page + 1} / {Math.ceil(data.total / 50)}
            <button disabled={(page + 1) * 50 >= data.total} onClick={() => setPage(page + 1)}>
              Next
            </button>
          </div>
        </>
      )}
      {selected && (
        <aside className="j-card j-drawer">
          <button onClick={() => select(undefined)}>Close</button>
          <h2>{selected.position.symbol}</h2>
          {selected.position.fills.map((f) => (
            <p key={f.id}>
              {f.time} · {f.units} × ₹{f.price}
            </p>
          ))}
          <p>{selected.fields.notes}</p>
          <AddExecution
            key={selected.key}
            trade={selected}
            session={session}
            done={() => {
              select(undefined);
              reload();
            }}
          />
          <button onClick={() => go(selected.result.date, selected.key)}>Open daily review</button>
        </aside>
      )}
    </>
  );
}

function Analysis({ session, range }: Range) {
  const { data, error, reload } = useData<Report>(session, 'analytics?' + range);
  if (error) return <button onClick={reload}>{error} · Retry</button>;
  if (!data) return <div className="j-loading" />;
  if (!data.summary.count) return <p>No trades in this period.</p>;
  return (
    <>
      <div className="j-wrap j-line">
        {detail(data.summary)
          .split('\n')
          .map((line) => (
            <span key={line} className="j-tag">
              {line}
            </span>
          ))}
      </div>
      <div className="j-reports">
        {Object.entries(data.charts).map(([title, groups]) => {
          const max = Math.max(1, ...Object.values(groups).map((m) => Math.abs(m.net || 0)));
          return (
            <article key={title} className="j-card">
              <h2>{title}</h2>
              {Object.entries(groups).map(([key, m]) => (
                <div key={key} className="j-bar" title={detail(m)}>
                  <span>
                    {key} {m.count ? '· ' + m.count : ''}
                  </span>
                  <i className={tone(m.net)} style={{ width: (100 * Math.abs(m.net || 0)) / max + '%' }} />
                  {title === 'Discipline %' ? m.net?.toFixed(1) + '%' : fmt(m.net)}
                </div>
              ))}
            </article>
          );
        })}
      </div>
    </>
  );
}

function Book({ session, date, range, tab, go }: Range & { tab: string }) {
  const plans = tab === 'playbook';
  const kind = plans ? 'strategy' : 'review';
  const { data, error, reload } = useData<Edit[]>(session, 'book?kind=' + kind + '&' + range);
  const stats = useData<Report>(session, plans ? 'analytics?' + range : '');
  const [q, search] = useState('');
  const [id, renew] = useState(() => crypto.randomUUID());
  if (error) return <button onClick={reload}>{error} · Retry</button>;
  if (!data) return <div className="j-loading" />;
  const rows = [...data].sort((a, b) => b.key.localeCompare(a.key));
  if (plans || !rows.some((r) => r.key === date))
    rows.unshift({ key: plans ? id : date, version: null, fields: {} });
  const labels: Fields = plans ? strategy : notes;
  return (
    <>
      <input placeholder="Search" value={q} onChange={(e) => search(e.target.value)} />
      <div className="j-reports">
        {rows
          .filter((r) => (r.key + Object.values(r.fields).join(' ')).toLowerCase().includes(q.toLowerCase()))
          .map((r) => {
            const m = stats.data?.charts.Strategy?.[r.fields.name];
            return (
              <article className="j-card" key={r.key}>
                <div className="j-line">
                  <h2>{plans ? r.fields.name || 'New strategy' : r.key}</h2>
                  <Editor
                    initial={r}
                    session={session}
                    action={kind}
                    labels={labels}
                    title={r.version == null ? 'Create' : 'Edit'}
                    done={() => {
                      renew(crypto.randomUUID());
                      reload();
                    }}
                  />
                </div>
                {Object.entries(labels).map(
                  ([k, title]) =>
                    r.fields[k] && (
                      <p key={k}>
                        <strong>{title}</strong> {r.fields[k]}
                      </p>
                    ),
                )}
                {plans ? (
                  m && (
                    <p title={detail(m)}>
                      <Link
                        className="j-link"
                        to={
                          '/trade-journal/trades?' +
                          range +
                          '&' +
                          new URLSearchParams({ date, account: session.account, strategy: r.fields.name })
                        }
                      >
                        {m.count} trades · {fmt(m.net)} · {m.winRate?.toFixed(1) ?? '—'}% wins &nearr;
                      </Link>
                    </p>
                  )
                ) : (
                  <button onClick={() => go(r.key)}>Review day ↗</button>
                )}
              </article>
            );
          })}
      </div>
    </>
  );
}

export default function Secondary(props: Page & { tab: string }) {
  const { tab, date } = props;
  const [params] = useSearchParams();
  function rangeValue(key: string) {
    const value = params.get(key);
    return value && /^\d{4}-\d\d-\d\d$/.test(value) && value <= now ? value : date;
  }
  const now = today();
  const presets: Fields = {
    Today: now,
    'This week': shift(now, -((new Date(now).getUTCDay() + 6) % 7)),
    'This month': now.slice(0, 7) + '-01',
    'Last 30 days': shift(now, -29),
    'Last 90 days': shift(now, -89),
    'This year': now.slice(0, 4) + '-01-01',
  };
  const [from, start] = useState(
    tab === 'trades' ? rangeValue('from') : tab === 'analytics' ? presets['This month'] : '2000-01-01',
  );
  const [to, end] = useState(tab === 'trades' ? rangeValue('to') : now);
  const page = { ...props, range: 'from=' + from + '&to=' + to };
  return (
    <section className="j-secondary">
      <div className="j-line j-wrap">
        <input aria-label="From" type="date" value={from} max={to} onChange={(e) => start(e.target.value)} />
        <input aria-label="To" type="date" value={to} min={from} max={now} onChange={(e) => end(e.target.value)} />
        {Object.entries(presets).map(([name, value]) => (
          <button
            key={name}
            onClick={() => {
              start(value);
              end(now);
            }}
          >
            {name}
          </button>
        ))}
      </div>
      {from &&
        to &&
        from <= to &&
        (tab === 'trades' ? (
          <TradeLog key={page.range} {...page} />
        ) : tab === 'analytics' ? (
          <Analysis {...page} />
        ) : (
          <Book {...page} />
        ))}
    </section>
  );
}
