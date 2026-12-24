import { useMarketValuation } from './usValuation';
import { ArrowClockwise, ArrowDown, ArrowUp, DownloadSimple } from '@phosphor-icons/react';
import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { AllocationChart, ValueChart } from './PortfolioCharts';
import { PortfolioImport } from './PortfolioImport';
import { ConnectionsPreview, ConnectionsTable, HoldingsPreview, HoldingsTable, PositionsPreview, PositionsTable } from './PortfolioTables';
import { PortfolioUnlock, usePortfolioSession } from './PortfolioUnlock';
import { addDecimals, amount, changeClass, errorText, PortfolioError, portfolioRequest, ranges, timestamp,
  type Dashboard, type Range, type Summary } from './portfolioApi';
import '@/styles/portfolio.css';

const tabs = { overview: 'Overview', holdings: 'Holdings', positions: 'Open Positions', connections: 'Connections' } as const;
type Tab = keyof typeof tabs;

function Partial({ show }: { show: boolean }) {
  return show ? <span className="pf-flag">Partial</span> : null;
}

function Cards({ summary }: { summary: Summary }) {
  const cashCollateral = summary.cash !== null && summary.collateral !== null
    ? addDecimals([summary.cash, summary.collateral]) : summary.cash ?? summary.collateral;
  const sign = summary.dayPnl && !summary.dayPnl.startsWith('-') ? 'up' : 'down';
  return <div className="pf-metrics">
    <section className="pf-panel pf-metric">
      <h2>Portfolio equity</h2><strong>{amount(summary.equity, 'INR')}</strong>
      <div><Partial show={summary.equityPartial} />{summary.mtfLiability && summary.mtfLiability !== '0'
        ? <span>MTF liability {amount(summary.mtfLiability, 'INR')}</span> : <span>Holdings and cash</span>}</div>
    </section>
    <section className="pf-panel pf-metric">
      <h2>Day P&amp;L</h2><strong className={changeClass(summary.dayPnl)}>{amount(summary.dayPnl, 'INR', true)}</strong>
      <div><Partial show={summary.dayPartial} />
        {summary.dayPercent !== null && <span className={`pf-delta pf-delta--${sign}`}>
          {sign === 'up' ? <ArrowUp aria-hidden="true" /> : <ArrowDown aria-hidden="true" />}
          {Number(summary.dayPercent).toFixed(2)}%
        </span>}<span>{summary.dayPnlDate
          ? `${timestamp(summary.dayPnlDate, true)} vs. prior close` : 'Priced holdings vs. prior close'}</span></div>
    </section>
    <section className="pf-panel pf-metric">
      <h2>Cash &amp; collateral</h2><strong>{amount(cashCollateral, 'INR')}</strong>
      <div><Partial show={summary.fundsPartial} /><span>Cash <b>{amount(summary.cash, 'INR')}</b></span>
        <span>·</span><span>Collateral <b>{amount(summary.collateral, 'INR')}</b></span></div>
      {summary.buyingPower !== null && <small>Buying power {amount(summary.buyingPower, 'INR')}</small>}
    </section>
    <section className="pf-panel pf-metric">
      <h2>Gross open exposure</h2><strong>{amount(summary.exposure, 'INR')}</strong>
      <div><span className="pf-flag">Derivatives notional</span><Partial show={summary.exposurePartial} /></div>
    </section>
  </div>;
}

function PortfolioSession({ sessionToken, tab, range, updateQuery, signOut, onExpired }: {
  sessionToken: string; tab: Tab; range: Range; updateQuery: (name: string, value: string) => void;
  signOut: () => void; onExpired: () => void;
}) {
  const [broker, setDashboard] = useState<Dashboard | null>(null);
  const dashboard = useMarketValuation(broker, tab === 'overview' || tab === 'holdings');
  const [error, setError] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const [syncing, setSyncing] = useState(false);
  const refreshing = useRef(false);
  const [notice, setNotice] = useState('');
  const [actionError, setActionError] = useState('');
  const [openImport, setOpenImport] = useState(false);
  const [authorizing, setAuthorizing] = useState(false);
  const [authorization, setAuthorization] = useState<{ account: string; url: string } | null>(null);
  const reload = () => { setError(null); setRevision((value) => value + 1); };

  useEffect(() => {
    const controller = new AbortController();
    portfolioRequest<Dashboard>(sessionToken, 'dashboard', { signal: controller.signal }).then(setDashboard).catch((failure: unknown) => {
      if (controller.signal.aborted) return;
      if (failure instanceof PortfolioError && failure.status === 401) onExpired();
      else setError(errorText(failure));
    });
    return () => controller.abort();
  }, [sessionToken, revision, onExpired]);

  useEffect(() => {
    if (!authorization) return;
    const onFocus = () => setRevision((value) => value + 1);
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [authorization]);

  async function connectIndmoney(account: string) {
    setAuthorizing(true);
    setActionError('');
    setAuthorization(null);
    try {
      const result = await portfolioRequest<{ url: string }>(sessionToken,
        'connections/indmoney/connect?account=' + encodeURIComponent(account), { method: 'POST' });
      const url = new URL(result.url);
      if (url.origin !== 'https://mcp.indmoney.com' || url.pathname !== '/authorize') {
        throw new PortfolioError('INDmoney returned an invalid authorization URL.', 502);
      }
      setAuthorization({ account, url: url.href });
    } catch (failure) {
      setActionError(errorText(failure));
    } finally {
      setAuthorizing(false);
    }
  }

  async function refresh(account?: string) {
    if (refreshing.current) return;
    refreshing.current = true;
    setSyncing(true);
    setActionError('');
    setNotice('');
    try {
      const query = account ? `?account=${encodeURIComponent(account)}` : '';
      const result = await portfolioRequest<{ succeeded: number; failed: number; inProgress: boolean; deferred?: number }>(sessionToken, 'refresh' + query,
        { method: 'POST' });
      const messages = [];
      if (result.succeeded) messages.push(`Synced ${result.succeeded} data ${result.succeeded === 1 ? 'scope' : 'scopes'}.`);
      if (result.inProgress) messages.push('An account sync is already in progress.');
      if (result.deferred) messages.push('Groww sync is deferred. See Connections for status.');
      if (result.failed) setActionError(`${result.failed} ${result.failed === 1 ? 'scope' : 'scopes'} failed to sync. Showing prior snapshots where available.`);
      if (messages.length) setNotice(messages.join(' '));
      else if (!result.failed) setNotice('No account scopes are configured for refresh.');
      reload();
    } catch (failure) {
      setActionError(errorText(failure));
    } finally {
      refreshing.current = false;
      setSyncing(false);
    }
  }

  const summary = dashboard?.summary;
  const failedBrokers = [...new Set(dashboard?.connections.filter((connection) => connection.scopes.some(
    (scope) => scope.failure || scope.status === 'Failed' || scope.status === 'Sync failed',
  )).map((connection) => connection.label))];
  return <>
    <header className="pf-heading">
      <div><h1>Consolidated Portfolio</h1><p>All accounts · INR {summary?.demo && <span className="pf-demo-label">Demo data</span>}</p></div>
      <div className="pf-actions">
        <button className="pf-button" type="button" onClick={() => setOpenImport(true)} disabled={!dashboard}>
          <DownloadSimple aria-hidden="true" /> Import statement
        </button>
        <button className="pf-button pf-button--primary" type="button" onClick={() => void refresh()}
          disabled={syncing || !dashboard?.connections.some((connection) => connection.refreshable)}>
          <ArrowClockwise aria-hidden="true" className={syncing ? 'mp-spinning' : undefined} /> {syncing ? 'Syncing…' : 'Sync accounts'}
        </button>
      </div>
    </header>
    <nav className="pf-tabs" aria-label="Portfolio views">
      {Object.entries(tabs).map(([value, label]) => <button type="button" key={value}
        aria-current={tab === value ? 'page' : undefined} onClick={() => updateQuery('tab', value)}>{label}</button>)}
    </nav>
    {error && <div className="pf-message pf-message--error" role="alert">{error} <button type="button"
      className="pf-button" onClick={reload}>Retry</button></div>}
    {actionError && <p className="pf-message pf-message--error" role="alert">{actionError}</p>}
    {notice && <p className="pf-message" role="status">{notice}</p>}
    {!dashboard && !error && <p className="pf-message" role="status">Loading portfolio…</p>}
    {dashboard && <>
      {(dashboard.summary.stale || dashboard.summary.failed) && <p className="pf-message pf-message--warning">
        {dashboard.summary.failed ? `${failedBrokers.length ? failedBrokers.join(', ') : 'Some account scopes'} could not sync. Showing the latest available snapshots. `
          : 'Some account snapshots or quotes are stale. '}
        {dashboard.summary.asOf && `Latest snapshot ${timestamp(dashboard.summary.asOf)}.`}
      </p>}
      {tab === 'overview' && <>
        <Cards summary={dashboard.summary} />
        <div className="pf-overview">
          <div className="pf-main-column">
            <ValueChart sessionToken={sessionToken} range={range} selectRange={(value) => updateQuery('range', value)} revision={revision} />
            <HoldingsPreview holdings={dashboard.holdings} />
          </div>
          <div className="pf-side-column">
            <AllocationChart allocation={dashboard.allocation} />
            <ConnectionsPreview connections={dashboard.connections} />
            <PositionsPreview positions={dashboard.positions} />
          </div>
        </div>
      </>}
      {tab === 'holdings' && <HoldingsTable holdings={dashboard.holdings} connections={dashboard.connections} />}
      {tab === 'positions' && <PositionsTable positions={dashboard.positions} summary={dashboard.summary} connections={dashboard.connections} />}
      {tab === 'connections' && <ConnectionsTable connections={dashboard.connections} syncing={syncing}
        refresh={(account) => void refresh(account)} connectIndmoney={(account) => void connectIndmoney(account)}
        authorization={authorization} authorizing={authorizing} checkConnection={reload} />}
      <footer className="pf-footer"><button type="button" onClick={signOut}>Lock portfolio</button></footer>
    </>}
    {openImport && <PortfolioImport sessionToken={sessionToken} close={() => setOpenImport(false)} imported={(message) => {
      setOpenImport(false); setActionError(''); setNotice(message); reload();
    }} />}
  </>;
}

export function PortfolioPage() {
  const [params, setParams] = useSearchParams();
  const callback = params.get('indmoney');
  const { token, unlocking, unlockError, unlock, onExpired, signOut } = usePortfolioSession({
    onUnlocked: () => {
      if (callback) setParams((previous) => {
        const next = new URLSearchParams(previous);
        next.delete('indmoney');
        return next;
      }, { replace: true });
    },
  });
  const requestedTab = params.get('tab') ?? '';
  const tab = Object.hasOwn(tabs, requestedTab) ? requestedTab as Tab : 'overview';
  const requestedRange = params.get('range') as Range;
  const range = ranges.includes(requestedRange) ? requestedRange : '3M';
  const updateQuery = (name: string, value: string) => setParams((previous) => {
    const next = new URLSearchParams(previous);
    next.set(name, value);
    return next;
  });
  useEffect(() => {
    const previous = document.title;
    document.title = 'Consolidated Portfolio | Market Pulse';
    return () => { document.title = previous; };
  }, []);

  return <div className="pf-layout">
    <main className="mp-app pf-page">
      {token ? <PortfolioSession sessionToken={token} tab={tab} range={range} updateQuery={updateQuery}
        signOut={signOut} onExpired={onExpired} /> : <>
        <header className="pf-heading"><div><h1>Consolidated Portfolio</h1><p>All accounts · INR</p></div></header>
        {callback === 'connected' && <p className="pf-message" role="status">
          INDmoney is connected. Return to your Portfolio tab or unlock here to refresh your US holdings.
        </p>}
        {callback === 'failed' && <p className="pf-message pf-message--error" role="alert">
          INDmoney authorization did not complete. Start a new connection from the Connections tab.
        </p>}
        <PortfolioUnlock title="Unlock your portfolio" description="Enter your four-digit PIN."
          buttonLabel="Unlock portfolio" autoUnlock {...{ unlocking, unlockError, unlock }} />
      </>}
    </main>
  </div>;
}
