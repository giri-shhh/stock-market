import { Dropdown } from '@/components/common/Dropdown';
import { useEffect, useState } from 'react';
import { IndexMessage } from '@/features/market-pulse/IndexPanels';
import { PortfolioUnlock, usePortfolioSession } from '@/features/portfolio/PortfolioUnlock';
import { errorStatus, IpoError, Pager } from './IpoControls';
import { IpoDate, issueLabel, shares, unavailable } from './IpoDetails';
import { useIpoResource, type Application, type Page } from './ipoApi';

const statuses: Record<Application['status'], [string, string]> = {
  AWAITING_MANDATE: ['Awaiting mandate', 'upcoming'],
  PENDING_ALLOTMENT: ['Pending allotment', 'upcoming'],
  ALLOTTED: ['Allotted', 'open'],
  NOT_ALLOTTED: ['Not allotted', 'negative'],
  CANCELLED: ['Cancelled', 'negative'],
  UNKNOWN: [unavailable, 'closed'],
};
const mandates: Record<Application['mandate'], [string, string]> = {
  PENDING: ['Pending approval', 'upcoming'],
  APPROVED: ['Approved', 'open'],
  UNKNOWN: [unavailable, 'closed'],
};

function Badge({ state: [label, tone] }: { state: [string, string] }) {
  return <span className="mp-ipo-badge" data-tone={tone}>{label}</span>;
}

function ApplicationList({ token, expire, lock }: { token: string; expire: () => void; lock: () => void }) {
  const accounts = useIpoResource<string[]>('ipo-accounts', token);
  const [selected, setSelected] = useState('');
  const [page, setPage] = useState(1);
  const account = selected || accounts.value?.[0];
  const query = account ? new URLSearchParams({ account, page: String(page) }) : null;
  const applications = useIpoResource<Page<Application>>(query ? 'ipo-applications?' + query : null, token);
  const error = accounts.error ?? applications.error;
  const sessionExpired = errorStatus(error) === 401;
  useEffect(() => { if (sessionExpired) expire(); }, [sessionExpired, expire]);
  if (sessionExpired) return null;
  const rows = applications.value?.items;

  return <section className="mp-ipo-panel mp-ipo-applications" aria-labelledby="ipo-applications-heading">
    <header>
      <h2 id="ipo-applications-heading">Upstox applications</h2>
      <div>
        {accounts.value && accounts.value.length > 0 && <label>Account
          <Dropdown className="mp-ipo-control" value={account} onChange={(event) => {
            setSelected(event.currentTarget.value); setPage(1);
          }}>
            {accounts.value.map((value) => <option key={value} value={value}>{value.replace(/^UPSTOX:/, '')}</option>)}
          </Dropdown>
        </label>}
        <button type="button" className="mp-ipo-control" onClick={lock}>Lock applications</button>
      </div>
    </header>
    {applications.value?.partial && <IndexMessage>Upstox returned a partial page of applications.</IndexMessage>}
    {error ? <IpoError error={error} retry={accounts.error ? accounts.retry : applications.retry} />
      : accounts.value?.length === 0 ? <IndexMessage>No Upstox account is configured for this portfolio.</IndexMessage>
        : rows === undefined ? <IndexMessage>Loading applications…</IndexMessage>
          : rows.length === 0 ? !applications.value?.partial && <IndexMessage>No IPO applications for this account.</IndexMessage>
            : <div className="mp-ipo-table-scroll">
              <table className="mp-ipo-table">
                <thead><tr><th scope="col">Issuer</th><th scope="col">Applied</th><th scope="col">Application status</th>
                  <th scope="col">UPI mandate</th><th scope="col">Bid quantity</th><th scope="col">Shares allotted</th></tr></thead>
                <tbody>{rows.map((row) => <tr key={row.orderId}>
                  <th scope="row">{row.symbol ?? row.ipoId ?? unavailable}<small>{issueLabel(row.issueType)}</small></th>
                  <td><IpoDate date={row.createdDate} /></td>
                  <td><Badge state={statuses[row.status]} /></td>
                  <td><Badge state={mandates[row.mandate]} /></td>
                  <td>{row.bidQuantities.length ? row.bidQuantities.map(shares).join(' / ') : unavailable}</td>
                  <td>{shares(row.unitsAllotted)}</td>
                </tr>)}</tbody>
              </table>
            </div>}
    {applications.value && <footer className="mp-ipo-footer">
      {!applications.value.partial && <span>
        {applications.value.totalRecords} {applications.value.totalRecords === 1 ? 'application' : 'applications'}
      </span>}
      <Pager result={applications.value} onChange={setPage} />
    </footer>}
  </section>;
}

export function IpoApplications() {
  const { token, unlocking, unlockError, unlock, onExpired, signOut } = usePortfolioSession({
    expiredMessage: 'Your portfolio session ended. Enter your PIN to unlock applications again.',
  });
  return token ? <ApplicationList token={token} expire={onExpired} lock={signOut} />
    : <PortfolioUnlock title="Unlock My Applications" description="Enter your four-digit portfolio PIN to view your Upstox applications."
      buttonLabel="Unlock applications" {...{ unlocking, unlockError, unlock }} />;
}
