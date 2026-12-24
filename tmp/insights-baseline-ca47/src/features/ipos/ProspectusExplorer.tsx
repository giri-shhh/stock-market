import { ArrowLeft, ArrowSquareOut, CaretLeft, CaretRight, DownloadSimple, FileText, MagnifyingGlass, ArrowsOut } from '@phosphor-icons/react';
import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { Dropdown } from '@/components/common/Dropdown';
import { PortfolioUnlock, usePortfolioSession } from '@/features/portfolio/PortfolioUnlock';
import { useIpoResource } from './ipoApi';
import { ExtractionProgress, explorePath, label, useExtraction, type Run } from './extraction';
import type { Version } from './Prospectuses';
import '@/styles/prospectus-explorer.css';

type Section = {
  id: string; title: string; sectionType: string; parentSectionId?: string; children: string[];
  startPage: number; endPage: number; tableCount: number; reviewRequired: boolean; contentsPage?: number;
};
type Table = {
  id: string; title: string; tableType: string; rowCount: number; columnCount: number;
  startPage: number; periods: { label: string }[]; units: { label: string }[]; warnings: string[];
  rows: { column: number; text: string }[][]; headers: string[]; continuationOf?: string;
};
type Reading = { pageNumber: number; printedPageNumber?: string; status: string; text: string; tables: Table[] };
type Matches = { total: number; size: number; term: string; items: {
  pageNumber: number; snippet: string; sectionId?: string; section?: string;
}[] };
type Source = (page: number) => void;
type Open = (section: Section, page?: number, term?: string) => void;
const tabs = ['Overview', 'Sections', 'Tables', 'Search', 'Original PDF', 'Extraction Details'] as const;
type Tab = typeof tabs[number];
const quick = [
  ['Business overview', 'OUR_BUSINESS', 'COMPANY_OVERVIEW'],
  ['Financial statements', 'FINANCIAL_INFORMATION', 'RESTATED_CONSOLIDATED_FINANCIALS', 'RESTATED_STANDALONE_FINANCIALS', 'BALANCE_SHEET'],
  ['Risk factors', 'RISK_FACTORS'], ['Objects of offer', 'OBJECTS_OF_OFFER'], ['Basis for offer price', 'BASIS_FOR_OFFER_PRICE'],
  ['Promoters', 'PROMOTERS'], ['Industry overview', 'INDUSTRY_OVERVIEW'], ['Litigation', 'OUTSTANDING_LITIGATION'],
];
const groups = [
  ['Overview', /COVER|CONTENTS|SUMMARY|GENERAL|DEFINITIONS/],
  ['Business', /BUSINESS|INDUSTRY|COMPANY|PRODUCT|MANUFACTUR|CUSTOMER|SUPPLIER|EMPLOYEES/],
  ['Financials', /FINANCIAL|BALANCE|CASH_FLOW|INCOME|REVENUE|EQUITY|BORROW|DIVIDEND/],
  ['IPO details', /OFFER|ISSUE|CAPITAL|DATES|PRICE|SHAREHOLD/], ['Valuation', /PEER|VALUATION|ACQUISITION/],
  ['Management', /MANAGEMENT|DIRECTOR|PROMOTER|SUBSIDIAR|MANAGERIAL/], ['Risks', /RISK|LIABILITIES/],
  ['Legal', /LEGAL|CONTRACT|APPROVAL|LITIGATION|REGULATORY/], ['Other', /.*/],
] as const;
const range = (s: Section) => s.startPage === s.endPage ? 'p. ' + s.startPage : 'pp. ' + s.startPage + '–' + s.endPage;

function Highlight({ text, term }: { text: string; term: string }) {
  if (!term) return text;
  const at = text.toLowerCase().indexOf(term.toLowerCase());
  if (at < 0) return text;
  return <>{text.slice(0, at)}<mark>{text.slice(at, at + term.length)}</mark>{text.slice(at + term.length)}</>;
}

function Stepper({ page, last, change, first = 1 }: { page: number; last: number; change: Source; first?: number }) {
  return <div className="pe-row">
    <button aria-label="Previous page" disabled={page <= first} onClick={() => change(page - 1)}><CaretLeft /></button>
    {page} / {last}
    <button aria-label="Next page" disabled={page >= last} onClick={() => change(page + 1)}><CaretRight /></button>
  </div>;
}

function Preview({ pdf, page, change, hide }: { pdf: Version; page: number; change: Source; hide?: () => void }) {
  const [zoom, setZoom] = useState(100);
  const panel = useRef<HTMLElement>(null);
  const url = pdf.viewUrl + '#page=' + page + '&zoom=' + zoom;
  return <aside ref={panel} className="pe-preview">
    <div className="pe-row">
      <Stepper page={page} last={pdf.totalPages} change={change} />
      <button aria-label="Zoom out" disabled={zoom <= 50} onClick={() => setZoom(zoom - 25)}>−</button>{zoom}%
      <button aria-label="Zoom in" disabled={zoom >= 300} onClick={() => setZoom(zoom + 25)}>+</button>
      <button aria-label="Full screen" onClick={() => void panel.current?.requestFullscreen?.()}><ArrowsOut /></button>
      <a target="_blank" rel="noopener noreferrer" href={url}>New tab <ArrowSquareOut /></a>
      {hide && <button onClick={hide}>Hide source</button>}
    </div>
    <iframe key={url} src={url} title={'Original PDF page ' + page} />
  </aside>;
}

function Tree({ sections, active, open }: { sections: Section[]; active?: Section; open: Open }) {
  const [term, setTerm] = useState('');
  const [closed, setClosed] = useState(new Set<string>());
  const filter = term.trim().toLowerCase();
  const items = sections.filter(s => filter ? s.title.toLowerCase().includes(filter) : !s.parentSectionId);
  const byId = new Map(sections.map(s => [s.id, s]));
  const branch = (s: Section, depth: number): React.ReactNode => <div key={s.id} style={{ paddingLeft: depth ? 10 : 0 }}>
    <div className="pe-branch" data-active={active?.id === s.id}>
      {!filter && s.children.length > 0 ? <button aria-label={'Toggle ' + s.title} aria-expanded={!closed.has(s.id)}
        onClick={() => { const next = new Set(closed); if (!next.delete(s.id)) next.add(s.id); setClosed(next); }}>
        {closed.has(s.id) ? '+' : '−'}</button> : <FileText size={14} />}
      <button onClick={() => open(s)}>{s.title}<small>{range(s)}</small></button>
    </div>
    {!filter && depth < 10 && !closed.has(s.id) && s.children.map(id => {
      const child = byId.get(id);
      return child && branch(child, depth + 1);
    })}
  </div>;
  return <nav className="pe-tree" aria-label="Section navigation">
    <input type="search" placeholder="Search sections" aria-label="Search sections" value={term} onChange={e => setTerm(e.target.value)} />
    <div className="pe-row">
      <button onClick={() => setClosed(new Set())}>Expand all</button>
      <button onClick={() => setClosed(new Set(byId.keys()))}>Collapse all</button>
    </div>
    {groups.map(([name, pattern], i) => {
      const subset = items.filter(s => pattern.test(s.sectionType) && !groups.slice(0, i).some(([, re]) => re.test(s.sectionType)));
      return subset.length > 0 && <div key={name}><h3>{name}</h3>{subset.map(s => branch(s, 0))}</div>;
    })}
    {!items.length && <p>No matching sections</p>}
  </nav>;
}

function Cells({ table }: { table: Table }) {
  const [first, ...rows] = table.rows;
  function cells(row: Table['rows'][number], header = false) {
    const Cell = header ? 'th' : 'td';
    return Array.from({ length: Math.min(100, Math.max(table.columnCount, row.length)) }, (_, index) =>
      <Cell key={index}>{row.filter(cell => cell.column === index).map(c => c.text).join(' ')}</Cell>);
  }
  return <div className="pe-scroll"><table>
    {first && table.headers.length > 0 && <thead><tr>{cells(first, true)}</tr></thead>}
    <tbody>{(table.headers.length ? rows : table.rows).map((row, i) => <tr key={i}>{cells(row)}</tr>)}</tbody>
  </table>{table.columnCount > 100 && <small>Only the first 100 columns are shown.</small>}</div>;
}

function Candidate({ table, url, source }: { table: Table; url?: string; source: Source }) {
  const [expanded, setExpanded] = useState(false);
  const result = useIpoResource<Table>(expanded && url ? url : null);
  const full = url ? result.value : table;
  return <article className="pe-item">
    <div className="pe-row"><strong>{table.title}</strong>
      <button onClick={() => source(table.startPage)}>Source p. {table.startPage}</button>
      <button aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>{expanded ? 'Collapse' : 'Expand table'}</button>
    </div>
    <small>{label(table.tableType)} · {table.rowCount} rows {table.continuationOf && ' · Continued'} · {
      [...new Set([...table.periods, ...table.units].map(v => v.label))].join(' · ') || 'Units and periods undetermined'}</small>
    {table.warnings.length > 0 && <p className="pe-warning">{table.warnings.map(label).join(' · ')}</p>}
    {expanded && (full ? <Cells table={full} /> : result.error ? <button onClick={result.retry}>Retry table</button> : 'Loading rows…')}
  </article>;
}

function Tables({ base, pin, count, source }: { base: string; pin: string; count: number; source: Source }) {
  const [page, change] = useState(1);
  const data = useIpoResource<Table[]>(base + '/tables' + pin + '&page=' + page);
  const tables = data.value ?? [];
  return <>
    <p>Extracted source tables awaiting financial validation</p>
    {data.error ? <button onClick={data.retry}>Retry tables</button> : !data.value ? 'Loading tables…' : !count && 'No table regions detected.'}
    {[...new Set(tables.map(t => t.tableType))].map(type => <section key={type}><h3>{label(type)}</h3>
      {tables.filter(t => t.tableType === type).map(t => <Candidate key={t.id} table={t} source={source}
        url={base + '/tables/' + t.id + pin} />)}
    </section>)}
    {count > 20 && <Stepper page={page} last={Math.ceil(count / 20)} change={change} />}
  </>;
}

function Search({ sections, base, pin, open, source }: {
  sections: Section[]; base: string; pin: string; open: Open; source: Source;
}) {
  const [term, setTerm] = useState('');
  const [query, setQuery] = useState('');
  const [section, setSection] = useState('');
  const [page, change] = useState(1);
  const result = useIpoResource<Matches>(query ? base + '/search' + pin + '&q=' + encodeURIComponent(query)
    + '&page=' + page + (section && '&sectionId=' + section) : null);
  const data = result.value;
  return <>
    <form className="pe-row" onSubmit={e => { e.preventDefault(); setQuery(term.trim()); change(1); }}>
      <input type="search" placeholder="Search prospectus" aria-label="Search prospectus" maxLength={160}
        value={term} onChange={e => setTerm(e.target.value)} />
      <Dropdown aria-label="Filter by section" value={section} onChange={e => { setSection(e.target.value); change(1); }}>
        <option value="">All sections</option>
        {sections.map(s => <option key={s.id} value={s.id}>{s.title} · {s.startPage}</option>)}
      </Dropdown>
      <button type="submit" disabled={!term.trim()}><MagnifyingGlass /> Find</button>
    </form>
    {data ? <><p>{data.total} matching pages</p>{data.items.map(hit => {
      const found = sections.find(s => s.id === hit.sectionId);
      return <article key={hit.pageNumber} className="pe-item">
        <div className="pe-row">{found && <button onClick={() => open(found, hit.pageNumber, data.term)}>{found.title}</button>}
          <button onClick={() => source(hit.pageNumber)}>Source p. {hit.pageNumber}</button></div>
        <p><Highlight text={hit.snippet} term={data.term} /></p>
      </article>;
    })}
    {data.total > data.size && <Stepper page={page} last={Math.ceil(data.total / data.size)} change={change} />}</>
      : result.error ? <button onClick={result.retry}>Retry search</button> : query && 'Searching…'}
  </>;
}

function Admin({ id, refresh }: { id: string; refresh: () => void }) {
  const session = usePortfolioSession();
  const [allowed, setAllowed] = useState('');
  const [message, setMessage] = useState('');
  const token = session.token;
  useEffect(() => {
    if (!token) return;
    const controller = new AbortController();
    fetch('/api/admin/ipos/extraction/statistics', { headers: { 'X-Portfolio-Session': token },
      redirect: 'error', signal: controller.signal }).then(r => {
      if (controller.signal.aborted) return;
      if (r.ok) setAllowed(token);
      else setMessage('Document administrator access required.');
    }).catch(() => { if (!controller.signal.aborted) setMessage('Authorization unavailable.'); });
    return () => controller.abort();
  }, [token]);
  async function reprocess() {
    if (!token || token !== allowed) return;
    try {
      const response = await fetch('/api/admin/ipos/documents/' + id + '/reprocess', {
        method: 'POST', redirect: 'error', headers: { 'X-Portfolio-Session': token },
      });
      if (!response.ok) throw Error();
      setMessage('Extraction requested.');
      refresh();
    } catch { setMessage('Request failed. Check your administrator session.'); }
  }
  return <details><summary>Administrator access</summary>
    {!token ? <PortfolioUnlock {...session} title="Document administration" description="Use your portfolio PIN." buttonLabel="Unlock" />
      : <div className="pe-row">{token === allowed && <button onClick={() => void reprocess()}>Reprocess PDF</button>}
        <button onClick={() => { session.signOut(); setAllowed(''); setMessage(''); }}>Lock</button>{message}</div>}
  </details>;
}

function useSections(base: string, run?: Run) {
  const [state, setState] = useState<{ key: string; items?: Section[]; error?: boolean }>();
  const [retry, refresh] = useState(0);
  const count = run?.detectedSections ?? 0;
  const key = run && base + '/sections?runId=' + run.id;
  useEffect(() => {
    if (!key) return;
    const controller = new AbortController();
    async function load() {
      const items: Section[] = [];
      for (let page = 1; items.length < count; page++) {
        const response = await fetch('/api/v1/market/ipos' + key + '&records=50&page=' + page,
          { signal: controller.signal, redirect: 'error' });
        if (!response.ok) throw Error();
        const batch = await response.json() as Section[];
        if (!batch.length) break;
        items.push(...batch);
      }
      if (!controller.signal.aborted) setState({ key: key!, items });
    }
    void load().catch(() => { if (!controller.signal.aborted) setState({ key, error: true }); });
    return () => controller.abort();
  }, [key, count, retry]);
  return { ...(key === state?.key ? state : {}), retry: () => refresh(n => n + 1) };
}

function PageReader({ base, pin, page, total, change, source }: {
  base: string; pin: string; page: number; total: number; change: Source; source: Source;
}) {
  const result = useIpoResource<{ normalizedText: string; rawText: string; status: string; warnings: string[] }>(
    base + '/pages/' + page + pin);
  const [raw, toggle] = useState(false);
  const p = result.value;
  return <>
    <div className="pe-row pe-divider">
      <Stepper page={page} last={total} change={change} />
      <button onClick={() => source(page)}>Source p. {page}</button>
      <button onClick={() => toggle(!raw)}>{raw ? 'Show normalized text' : 'Show native text'}</button>
    </div>
    {p ? <>
      {p.status !== 'EXTRACTED' && <p className="pe-warning">{[p.status, ...p.warnings].map(label).join(' · ')}</p>}
      <button className="pe-text" onClick={() => source(page)}>
        {(raw ? p.rawText : p.normalizedText) || 'No text on this page. Open the source PDF.'}
      </button>
    </> : result.error ? <button onClick={result.retry}>Retry page</button> : 'Loading page…'}
  </>;
}

function Workspace({ pdf, base, state }: {
  pdf: Version; base: string; state: ReturnType<typeof useExtraction>;
}) {
  const [tab, setTab] = useState<Tab>('Overview');
  const [preview, show] = useState(false);
  const [page, setPage] = useState(1);
  const [selection, select] = useState<{ id: string; page: number; term: string }>();
  const run = state.data?.active;
  const nav = useSections(base, run);
  const sections = nav.items ?? [];
  const [allPages, setAllPages] = useState(false);
  const active = sections.find(s => s.id === selection?.id) ?? sections[0];
  const index = sections.indexOf(active);
  const pin = '?runId=' + run?.id;
  const n = active && active.id === selection?.id ? selection.page : active?.startPage;
  const reading = useIpoResource<Reading>(tab === 'Sections' && active && !allPages
    ? base + '/sections/' + active.id + pin + '&page=' + n : null);
  const data = reading.value;
  const open: Open = (s, number = s.startPage, term = '') => {
    setAllPages(false);
    select({ id: s.id, page: number, term });
    setPage(number);
    setTab('Sections');
  };
  const source: Source = number => { setPage(number); show(true); };
  const latest = state.data?.latest;
  return <>
    {run && <div className="pe-stats">{[
      ['PDF pages', pdf.totalPages], ['Sections', run.detectedSections], ['Tables', run.detectedTables],
      ['Document extraction quality', run.qualityScore + '%'], ['Pages needing review', run.failedPages + run.ocrRequired],
    ].map(([name, value]) => <div key={name}><small>{name}</small><strong>{value}</strong></div>)}</div>}
    {latest && run && latest.id !== run.id && <p className="pe-warning">Showing the previous validated extraction. Latest attempt · {label(latest.status)}</p>}
    {run && run.status !== 'COMPLETED' && <p className="pe-warning">Incomplete extraction. Check the original PDF before using these results.</p>}
    <nav className="pe-row pe-tabs" aria-label="Prospectus views">{tabs.map(t =>
      <button aria-pressed={tab === t} key={t} onClick={() => setTab(t)}>{t}</button>)}
      {tab !== 'Original PDF' && <button onClick={() => show(!preview)}>{preview ? 'Close preview' : 'Show source'}</button>}
    </nav>
    {tab === 'Original PDF' ? <Preview pdf={pdf} page={page} change={setPage} /> :
      <div className="pe-layout" data-tree={tab === 'Sections'} data-preview={preview}>
        {tab === 'Sections' && <Tree sections={sections} active={allPages ? undefined : active} open={open} />}
        <section className="pe-body">
          {tab === 'Extraction Details' ? <>
            <h2>Extraction details · {pdf.type} v{pdf.version}</h2>
            {latest && <dl>{Object.entries({
              Extractor: latest.extractorVersion, 'Total pages': latest.totalPages,
              'Extracted pages': latest.nativeTextPages + latest.ocrPages, 'OCR pages': latest.ocrPages,
              'Failed pages': latest.failedPages, 'Awaiting OCR': latest.ocrRequired,
              Sections: latest.detectedSections, Tables: latest.detectedTables,
              Duration: (latest.durationMs / 1000).toFixed(1) + ' s',
              'Last completed': latest.completedAt ? new Date(latest.completedAt).toLocaleString() : 'Pending',
            }).map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}</dl>}
            {latest?.warnings.some(w => w === 'OCR_DISABLED' || w === 'OCR_NOT_INSTALLED') &&
              <p>Ask a document administrator to enable Tesseract and retry OCR for the affected pages.</p>}
            {latest?.warnings.map(w => <p className="pe-warning" key={w}>{label(w)}</p>)}
            {state.data?.enabled && <Admin id={pdf.id} refresh={state.retry} />}
          </> : !run ? <p>Extracted content is not ready. You can read the original PDF.</p>
            : nav.error ? <button onClick={nav.retry}>Retry sections</button> : !nav.items ? 'Loading sections…' : <>
              {tab === 'Overview' && <>
                <h2>Key sections</h2>
                <div className="pe-cards">{quick.map(([title, ...types]) => {
                  const candidates = sections.filter(item => types.includes(item.sectionType));
                  const s = candidates.find(item => item.contentsPage && !item.reviewRequired) ?? candidates[0];
                  return <button key={title} disabled={!s} onClick={() => s && open(s)}>
                    <strong>{title}</strong>
                    <small>{s ? range(s) + ' · ' + s.tableCount + ' tables' : 'Not detected'}</small>
                    {s && <span>Open section <CaretRight /></span>}
                  </button>;
                })}</div>
              </>}
              {tab === 'Search' && <Search {...{ open, source, base, pin, sections }} />}
              {tab === 'Tables' && <Tables {...{ base, pin, source }} count={run.detectedTables} />}
              {tab === 'Sections' && active && <button onClick={() => { setAllPages(!allPages); setPage(n); }}>
                {allPages ? 'Return to section' : 'Browse all pages'}</button>}
              {tab === 'Sections' && (allPages || !active ? <PageReader base={base} pin={pin} page={page}
                total={pdf.totalPages} change={setPage} source={source} /> : <>
                <div className="pe-row">
                  <button disabled={index <= 0} onClick={() => open(sections[index - 1])}>Previous section</button>
                  <button disabled={index >= sections.length - 1} onClick={() => open(sections[index + 1])}>Next section</button>
                </div>
                <h2>{active.title}</h2><small>PDF {range(active)} {active.reviewRequired && ' · Check boundary'}</small>
                <div className="pe-row pe-divider">
                  <Stepper page={n} first={active.startPage} last={active.endPage} change={value => open(active, value)} />
                  <button onClick={() => source(n)}>Source p. {n}</button>
                  {data?.printedPageNumber && <small>Printed p. {data.printedPageNumber}</small>}
                </div>
                {data ? <>
                  {data.status !== 'EXTRACTED' && <p className="pe-warning">{label(data.status)}</p>}
                  <button className="pe-text" onClick={() => source(n)}>
                    <Highlight text={data.text} term={selection?.term ?? ''} />
                  </button>
                  {data.tables.length > 0 && <p>Extracted source tables awaiting financial validation</p>}
                  {data.tables.map(t => <Candidate table={t} key={t.id} source={source} />)}
                </> : reading.error ? <button onClick={reading.retry}>Retry page</button> : 'Loading page…'}
              </>)}
            </>}
        </section>
        {preview && <Preview pdf={pdf} page={page} change={setPage} hide={() => show(false)} />}
      </div>}
  </>;
}

export function ProspectusExplorer({ issuer, id }: { issuer: string; id: string }) {
  const navigate = useNavigate();
  const { search } = useLocation();
  const path = '/' + encodeURIComponent(issuer) + '/documents';
  const versions = useIpoResource<Version[]>(path);
  const base = path + '/' + encodeURIComponent(id);
  const state = useExtraction(base);
  const pdf = versions.value?.find(v => v.id === id && v.available);
  return <div className="pe">
    <Link to={'/ipos' + search}><ArrowLeft /> Back to IPO Tracker</Link>
    {pdf ? <>
      <header className="pe-row">
        <div><small>Prospectus Explorer · {pdf.type} · {pdf.totalPages} pages</small>
          <h1>{state.data?.companyName ?? issuer}</h1><ExtractionProgress state={state} /></div>
        <Dropdown aria-label="Document version" value={id} onChange={e =>
          navigate(explorePath(issuer, e.target.value) + search, { replace: true })}>
          {versions.value?.filter(v => v.available).map(v =>
            <option value={v.id} key={v.id}>{v.type} · Version {v.version}</option>)}
        </Dropdown>
        <a href={pdf.viewUrl} target="_blank" rel="noopener noreferrer"><ArrowSquareOut /> Open original PDF</a>
        <a download href={pdf.downloadUrl}><DownloadSimple /> Download PDF</a>
      </header>
      <Workspace pdf={pdf} base={base} state={state} />
    </> : versions.error || versions.value ? <p>Document unavailable. <button onClick={versions.retry}>Retry</button></p>
      : <p role="status">Loading prospectus…</p>}
  </div>;
}
