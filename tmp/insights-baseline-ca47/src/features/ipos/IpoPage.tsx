import { Dropdown } from '@/components/common/Dropdown';
import { FilePdf, MagnifyingGlass } from '@phosphor-icons/react';
import { useEffect, useRef, useState } from 'react';
import { ProspectusExplorer } from './ProspectusExplorer';
import { useParams, useSearchParams } from 'react-router-dom';
import { MarketLink } from '@/components/chrome/MarketLink';
import { IndexMessage } from '@/features/market-pulse/IndexPanels';
import { IpoApplications } from './IpoApplications';
import { IpoError, Pager } from './IpoControls';
import { BiddingDates, companyName, IpoDetails, issueLabel, lifecycleLabels, priceBand, Status, subscription } from './IpoDetails';
import { useIpoResource, type Detail, type Ipo, type IssueType, type Lifecycle, type Page } from './ipoApi';
import '@/styles/market-pulse-ipo.css';

const pageSize = 10;

function Tracker({ requested }: { requested: string | null }) {
  const { documentId } = useParams();
  const [search, setSearch] = useState('');
  const [term, setTerm] = useState('');
  const [board, setBoard] = useState<IssueType | ''>('');
  const [status, setStatus] = useState<Lifecycle | 'all'>('all');
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<string | null>(null);
  const resultsRef = useRef<HTMLElement>(null);
  const detailsRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const timer = window.setTimeout(() => setTerm(search.trim()), 250);
    return () => window.clearTimeout(timer);
  }, [search]);

  const query = new URLSearchParams({ status, page: String(page), records: String(pageSize) });
  if (board) query.set('issueType', board);
  if (term) query.set('search', term);
  const list = useIpoResource<Page<Ipo>>(!requested && search.trim() === term ? '?' + query : null);
  const currentId = requested ?? list.value?.items.find(({ id }) => id === selected)?.id ?? list.value?.items[0]?.id;
  const detail = useIpoResource<Detail>(currentId ? '/' + encodeURIComponent(currentId) : null);
  const rows = requested ? detail.value && [detail.value.ipo] : list.value?.items;
  const summary = useIpoResource<Record<string, string>>(rows?.length
    ? '/documents/summary?ids=' + rows.map(({ id }) => encodeURIComponent(id)).join(',') : null);
  const current = rows?.find(({ id }) => id === currentId);
  const resetSelection = () => { setSelected(null); setPage(1); };
  const selectIpo = (id: string) => {
    setSelected(id);
    const results = resultsRef.current;
    const details = detailsRef.current;
    if (results && details && details.getBoundingClientRect().top > results.getBoundingClientRect().top) {
      details.scrollIntoView({ block: 'start' });
    }
  };

  if (documentId) return null;
  return <div className="mp-ipo-columns">
    <section ref={resultsRef} className="mp-ipo-panel mp-ipo-list" aria-label="IPO results">
      {requested ? <div className="mp-ipo-filters mp-index-toolbar"><MarketLink href="/ipos">Browse all IPOs</MarketLink></div>
        : <div className="mp-ipo-filters">
        <div className="mp-ipo-fields">
          <label className="mp-ipo-search">
            <MagnifyingGlass size={19} aria-hidden="true" />
            <span className="mp-sr-only">Search IPOs</span>
            <input type="search" maxLength={120} placeholder="Search company, symbol or industry" value={search} onChange={(event) => {
              setSearch(event.currentTarget.value); resetSelection();
            }} />
          </label>
          <Dropdown className="mp-ipo-control" aria-label="Issue type" value={board} onChange={(event) => {
            setBoard(event.currentTarget.value as IssueType | ''); resetSelection();
          }}>
            <option value="">All boards</option><option value="regular">Mainboard</option><option value="sme">SME</option>
          </Dropdown>
        </div>
        <div className="mp-ipo-lifecycle" role="group" aria-label="IPO lifecycle">
          {Object.entries({ all: 'All', ...lifecycleLabels }).map(([value, label]) => <button
            type="button" className="mp-ipo-badge" data-tone={value} aria-pressed={status === value} key={value}
            onClick={() => { setStatus(value as Lifecycle | 'all'); resetSelection(); }}>{label}</button>)}
        </div>
      </div>}
      {requested && detail.error ? null : list.error ? <IpoError error={list.error} retry={list.retry} /> : rows === undefined
        ? <IndexMessage>Loading IPOs…</IndexMessage> : rows.length === 0
          ? <IndexMessage>{term ? 'No IPOs match your search.' : 'No IPOs for the selected filters.'}</IndexMessage>
          : <div className="mp-ipo-table-scroll">
            <table className="mp-ipo-table">
              <thead><tr><th scope="col">Company</th><th scope="col">Status</th><th scope="col">Price band</th>
                <th scope="col">Subscription</th></tr></thead>
              <tbody>{rows.map((ipo) => <tr key={ipo.id} data-selected={current?.id === ipo.id}
                onClick={() => selectIpo(ipo.id)}>
                <th scope="row">
                  <button type="button" className="mp-ipo-select" aria-pressed={current?.id === ipo.id}
                    aria-controls="ipo-details" onClick={(event) => { event.stopPropagation(); selectIpo(ipo.id); }}>
                    {companyName(ipo)}
                    {summary.value?.[ipo.id] && <span className="ipo-pdf-mark" title={summary.value[ipo.id] + ' available'}>
                      <FilePdf size={16} aria-hidden="true" /></span>}
                  </button>
                  <small>{issueLabel(ipo.issueType)} <span aria-hidden="true">·</span> <BiddingDates start={ipo.biddingStart} end={ipo.biddingEnd} /></small>
                </th>
                <td><Status status={ipo.status} /></td><td>{priceBand(ipo)}</td><td>{subscription(ipo.totalSubscription)}</td>
              </tr>)}</tbody>
            </table>
          </div>}
      {list.value && <footer className="mp-ipo-footer">
        <span>Upstox <span aria-hidden="true">·</span> {list.value.totalRecords} {term ? 'matching ' : ''}
          {list.value.totalRecords === 1 ? 'IPO' : 'IPOs'}</span>
        <Pager result={list.value} onChange={(next) => { setPage(next); setSelected(null); }} />
      </footer>}
    </section>
    <section ref={detailsRef} id="ipo-details" className="mp-ipo-panel mp-ipo-details" aria-label="IPO details">
      {detail.value ? <IpoDetails detail={detail.value} listSubscription={current?.totalSubscription ?? null} /> : <>
        <h2>IPO details</h2>
        {detail.error ? <IpoError error={detail.error} retry={detail.retry} />
          : currentId ? <IndexMessage>Loading issuer details…</IndexMessage>
            : <IndexMessage>Select an IPO to see its issue details and timeline.</IndexMessage>}
      </>}
    </section>
  </div>;
}

export function IpoPage() {
  const [params] = useSearchParams();
  const { issuer, documentId } = useParams();
  const [openedDirectly] = useState(!!documentId);
  const applications = params.get('tab') === 'applications';
  const id = params.get('ipo');
  const requested = id && /^[a-z0-9][a-z0-9-]{0,159}$/.test(id) && id !== 'search' && id !== 'orders' ? id : null;
  useEffect(() => {
    const title = document.title;
    document.title = 'IPO Market | Market Pulse';
    return () => { document.title = title; };
  }, []);

  return <main className="mp-app mp-ipo">
    {issuer && documentId && <ProspectusExplorer key={documentId} issuer={issuer} id={documentId} />}
    {!documentId && <>
    <nav className="mp-ipo-tabs" aria-label="IPO views">
      <MarketLink href="/ipos" aria-current={!applications ? 'page' : undefined}>IPO Tracker</MarketLink>
      <MarketLink href="/ipos?tab=applications" aria-current={applications ? 'page' : undefined}>My Applications</MarketLink>
    </nav>
    </>}
    {applications ? !documentId && <IpoApplications /> : (!openedDirectly || !documentId) && <Tracker key={requested} requested={requested} />}
  </main>;
}
