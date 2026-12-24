import { Dropdown } from '@/components/common/Dropdown';
import { lazy, Suspense, useMemo } from 'react';
import { Navigate, Link, useLocation, useNavigate } from 'react-router-dom';
import { LockSimple } from '@phosphor-icons/react';
import { PortfolioUnlock, usePortfolioSession } from '../portfolio/PortfolioUnlock';
import { today, useData, type Session } from './journal';
import { DailyReview } from './DailyReview';
import './journal.css';

const Secondary = lazy(() => import('./Secondary'));
const tabs = {
  '': 'Daily Review',
  trades: 'Trade Log',
  analytics: 'Analytics',
  playbook: 'Playbook',
  notes: 'Notes',
};
export function TradeJournalPage() {
  const auth = usePortfolioSession();
  const { search } = useLocation();
  const account = new URLSearchParams(search).get('account') || 'Manual';
  return (
    <div className="pf-layout">
      <main className="mp-app journal">
        {auth.token ? (
          <Journal
            key={account}
            token={auth.token}
            account={account}
            expire={auth.onExpired}
            lock={auth.signOut}
          />
        ) : (
          <>
            <PortfolioUnlock
              {...auth}
              title="Unlock journal"
              buttonLabel="Unlock"
              description="Use your portfolio PIN to review your private trading history."
            />
          </>
        )}
      </main>
    </div>
  );
}

function Journal({ token, account, expire, lock }: Omit<Session, 'cache'> & { lock: () => void }) {
  const session = useMemo(() => ({ token, account, expire, cache: new Map() }), [token, account, expire]);
  const accounts = useData<string[]>(
    useMemo(() => ({ ...session, account: 'Manual' }), [session]),
    'accounts',
  );
  const { pathname, search } = useLocation();
  const navigate = useNavigate();
  const params = new URLSearchParams(search);
  const raw = params.get('date') || today();
  const date =
    /^\d{4}-\d\d-\d\d$/.test(raw) &&
    Number.isFinite(Date.parse(raw)) &&
    new Date(raw).toISOString().slice(0, 10) === raw &&
    raw <= today()
      ? raw
      : today();
  const tradeId = params.get('tradeId') || '';
  const tab = pathname.split('/')[2] || '';
  function url(day: string, id: string, part: string, scope = account) {
    return (
      '/trade-journal' +
      (part ? '/' + part : '') +
      '?' +
      new URLSearchParams({ date: day, account: scope, ...(id ? { tradeId: id } : {}) })
    );
  }
  const groww = accounts.data?.find((a) => a.startsWith('GROWW:'));
  if (!params.has('account') && !tradeId && groww) {
    return <Navigate replace to={url(date, '', tab, groww)} />;
  }
  const page = { session, date, tradeId, go: (day: string, id = '', part = '') => navigate(url(day, id, part)) };
  return (
    <>
      <nav className="j-line j-tabs">
        {Object.entries(tabs).map(([key, name]) => (
          <Link key={key} aria-current={tab === key ? 'page' : undefined} to={url(date, tradeId, key)}>
            {name}
          </Link>
        ))}
        <Dropdown
          aria-label="Account"
          value={account}
          onChange={(e) => navigate(url(date, '', tab, e.target.value))}
        >
          {accounts.data && !accounts.data.includes(account) && (
            <option disabled value={account}>
              Unavailable account
            </option>
          )}
          {(accounts.data ?? [account]).map((a) => (
            <option key={a}>{a}</option>
          ))}
        </Dropdown>
        <button onClick={lock} title="Lock journal">
          <LockSimple size={18} />
        </button>
      </nav>
      {accounts.error && <button onClick={accounts.reload}>{accounts.error} · Retry</button>}
      <Suspense fallback={<div className="j-loading" />}>
        {tab && Object.hasOwn(tabs, tab) ? <Secondary key={tab} {...page} tab={tab} /> : <DailyReview {...page} />}
      </Suspense>
    </>
  );
}
