import {
  ArrowClockwise, ArrowSquareOut, CheckCircle, Clock, ClockCounterClockwise, DownloadSimple,
  FileText, SpinnerGap, Warning, X,
} from '@phosphor-icons/react';
import { useEffect, useRef, useState } from 'react';
import { IpoRequestError, type Detail } from './ipoApi';

import { ExploreLink, TrackerProgress } from './extraction';
const names = { FINAL_PROSPECTUS: 'Final prospectus', ABRIDGED_PROSPECTUS: 'Abridged prospectus',
  ADDENDUM: 'Addendum', CORRIGENDUM: 'Corrigendum', RHP: 'Red Herring Prospectus', DRHP: 'Draft Red Herring Prospectus' };
type Kind = keyof typeof names;
export type Version = {
  extractionStatus?: string;
  id: string; type: Kind; version: number; active: boolean; available: boolean; preliminary: boolean;
  totalPages: number; fileSizeBytes: number; lastCheckedAt: string; viewUrl: string; downloadUrl: string; sourceUrl?: string;
};
const messages = {
  DISCOVERED: 'Prospectus found', QUEUED: 'Queued', DOWNLOADING: 'Downloading', DOWNLOADED: 'Downloaded',
  VALIDATING: 'Validating document', RETRY_PENDING: 'Retry scheduled', FAILED: 'Document download failed',
  INVALID_DOCUMENT: 'Document could not be verified', AVAILABLE: 'Available',
};
type Job = {
  type: Kind; status: string; downloadStatus: keyof typeof messages; errorCode?: string;
  progress: number; totalBytes: number | null; nextRetryAt?: string;
};
type Result = { ipoId: string; documents: Version[]; jobs: Job[] };
const timestamp = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit',
});

function useStatus({ ipo: { id }, rhpUrl, drhpUrl }: Detail) {
  const [result, setResult] = useState<Result>();
  const [failure, setFailure] = useState<number>();
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let timer: number | undefined;
    let errors = 0;
    let checks = 0;
    let finished = false;
    const controller = new AbortController();
    const { signal } = controller;
    let busy = false;
    const poll = async () => {
      if (document.hidden || busy || finished) return;
      busy = true;
      try {
        const response = await fetch('/api/v1/market/ipos/' + encodeURIComponent(id) + '/documents/status',
          { signal, cache: 'no-store', redirect: 'error' });
        if (!response.ok) throw new IpoRequestError(response.status);
        const data = await response.json() as Result;
        if (signal.aborted || data.ipoId !== id) return;
        setResult(data);
        errors = 0;
        // A tracker response may arrive just before its asynchronous discovery event.
        const awaiting = checks++ < 2 && (data.jobs.some(j => j.status === 'FAILED' && j.errorCode)
          || (rhpUrl && !data.jobs.some(j => j.type === 'RHP'))
          || (drhpUrl && !data.jobs.some(j => j.type === 'DRHP')));
        finished = !awaiting && !data.jobs.some(j => ['QUEUED', 'RUNNING', 'RETRY_PENDING'].includes(j.status));
      } catch (error) {
        if (signal.aborted) return;
        const code = error instanceof IpoRequestError ? error.status : 503;
        if (code === 404 || ++errors >= 3) {
          finished = true;
          setFailure(code);
        }
      } finally {
        busy = false;
      }
      if (!finished && !signal.aborted) timer = window.setTimeout(poll, 5000);
    };
    const visibility = () => {
      window.clearTimeout(timer);
      if (!document.hidden) void poll();
    };
    document.addEventListener('visibilitychange', visibility);
    void poll();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', visibility);
    };
  }, [id, rhpUrl, drhpUrl, revision]);
  return { result: result?.ipoId === id ? result : undefined, failure,
    retry: () => { setFailure(undefined); setRevision(v => v + 1); } };
}

function Source({ href }: { href?: string | null }) {
  return href ? <a href={href} target="_blank" rel="noopener noreferrer">
    <ArrowSquareOut size={15} /> Original source</a> : null;
}

function Download({ pdf }: { pdf: Version }) {
  return <a download href={pdf.downloadUrl}><DownloadSimple size={15} /> Download</a>;
}

export function ProspectusViewer({ pdf, company, close, page = 1 }: {
  pdf: Version; company: string; close: () => void; page?: number;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [state, setState] = useState<'loading' | 'opening' | 'ready' | 'failed'>('loading');
  const url = pdf.viewUrl + '#page=' + Math.min(pdf.totalPages, Math.max(1, page));
  useEffect(() => {
    const dialog = ref.current!;
    if (dialog.showModal) dialog.showModal();
    else dialog.setAttribute('open', '');
    const controller = new AbortController();
    const { signal } = controller;
    fetch(pdf.viewUrl, { method: 'HEAD', signal, redirect: 'error' }).then(response => {
      if (!signal.aborted) setState(response.ok && response.headers.get('content-type')?.startsWith('application/pdf')
        ? 'opening' : 'failed');
    }).catch(() => { if (!signal.aborted) setState('failed'); });
    return () => { controller.abort(); dialog.close?.(); };
  }, [pdf]);
  return <dialog ref={ref} className="ipo-reader" aria-label="Prospectus viewer" onCancel={close}>
    <header><div><strong>{company}</strong>
      <small>{pdf.type} · Version {pdf.version} · {pdf.totalPages} pages</small></div>
      <button type="button" aria-label="Close viewer" onClick={close}><X size={20} /></button></header>
    <div className="ipo-doc-actions">
      <Download pdf={pdf} /><Source href={pdf.sourceUrl} />
      <a href={url} target="_blank" rel="noopener noreferrer"><ArrowSquareOut size={15} /> Open in new tab</a>
    </div>
    {state === 'failed' ? <p role="alert">Unable to open this PDF. Try the original source.</p> : <>
      {state !== 'ready' && <p role="status">Loading PDF…</p>}
      {state !== 'loading' && <iframe title={pdf.type + ' prospectus'} src={url}
        onLoad={() => setState('ready')} onError={() => setState('failed')} />}
    </>}
  </dialog>;
}

function Progress({ job }: { job: Job }) {
  const state = job.downloadStatus;
  const failed = state === 'FAILED' || state === 'INVALID_DOCUMENT';
  const reasons: Record<string, string> = {
    UNTRUSTED_HOST: 'The source host is outside the download allowlist.',
    INVALID_URL: 'The source link is unsupported.',
    INVALID_PDF: 'The source did not return a valid PDF.',
    FILE_TOO_LARGE: 'The PDF exceeds the download limit.',
    HTTP_ERROR: 'The publisher did not provide the document.',
    DATABASE_ERROR: 'Document storage is temporarily unavailable.',
  };
  const busy = state === 'DOWNLOADING' || state === 'VALIDATING';
  const Icon = failed ? Warning : busy ? SpinnerGap : state === 'RETRY_PENDING' ? ArrowClockwise : Clock;
  return <div className="ipo-doc-state" data-failed={failed}>
    <Icon size={16} /> {failed && job.errorCode && reasons[job.errorCode] || messages[state]}
    {job.nextRetryAt && state === 'RETRY_PENDING' && ' · ' + timestamp.format(new Date(job.nextRetryAt)) + ' IST'}
    {state === 'DOWNLOADING' && <progress aria-label="PDF download" max={100} value={job.totalBytes ? job.progress : undefined} />}
  </div>;
}

export function Prospectuses({ detail, company }: { detail: Detail; company: string }) {
  const { result, failure, retry } = useStatus(detail);
  const [viewer, setViewer] = useState<Version>();
  if (failure === 404) return null;
  const actions = (pdf: Version, source?: string | null) => pdf.available ? <div className="ipo-doc-actions">
    <button type="button" onClick={() => setViewer({ ...pdf, sourceUrl: pdf.sourceUrl ?? source ?? undefined })}>
      <FileText size={15} /> View PDF</button>
    <ExploreLink pdf={pdf} issuer={detail.ipo.id} />
    <Download pdf={pdf} /><Source href={pdf.sourceUrl ?? source} />
  </div> : <div className="ipo-doc-state" data-failed="true"><Warning /> Stored PDF unavailable <Source href={source} /></div>;
  return <section className="ipo-docs" aria-label="Prospectus & Research">
    <h3>Prospectus &amp; Research</h3>
    {!failure && !result && <div className="ipo-doc-skeleton" role="status" aria-label="Loading prospectuses" />}
    {failure && <div className="ipo-doc-actions">Document status unavailable.
      <button type="button" onClick={retry}><ArrowClockwise /> Retry</button></div>}
    {result && (Object.keys(names) as Kind[]).map(type => {
      const versions = result.documents.filter(v => v.type === type);
      const current = versions.find(v => v.active);
      const older = versions.filter(v => !v.active);
      const job = result.jobs.find(j => j.type === type);
      const source = type === 'RHP' ? detail.rhpUrl : type === 'DRHP' ? detail.drhpUrl : null;
      if (!current && !job && !source && !older.length) return type === 'RHP'
        ? <div className="ipo-doc-state" key={type}><Clock size={16} /> {detail.drhpUrl ? 'RHP not yet published.' : 'Prospectus not yet published.'}</div>
        : null;
      return <article key={type}>
        <header><strong>{names[type]}</strong>
          {current?.available && <span className="mp-ipo-badge" data-tone="open"><CheckCircle size={14} /> Available</span>}
        </header>
        <div className="ipo-doc-state">{type}
          {current?.preliminary && <span className="mp-ipo-badge" data-tone="upcoming">Preliminary</span>}
          {current && <span>{current.totalPages} pages · {(current.fileSizeBytes / 1048576).toFixed(1)} MB · Version {current.version}</span>}
        </div>
        {current && <small>Checked {timestamp.format(new Date(current.lastCheckedAt))} IST</small>}
        {job && job.downloadStatus !== 'AVAILABLE' && <Progress job={job} />}
        {current?.available && current.extractionStatus && <TrackerProgress issuer={detail.ipo.id} id={current.id} />}
        {current ? actions(current, source) : <div className="ipo-doc-actions">
          {!job && 'Awaiting discovery'} <Source href={source} /></div>}
        {older.length > 0 && <details><summary><ClockCounterClockwise /> Previous versions ({older.length})</summary>
          {older.map(pdf => <div key={pdf.id}>Version {pdf.version} · {pdf.totalPages} pages{actions(pdf)}</div>)}</details>}
      </article>;
    })}
    {viewer && <ProspectusViewer pdf={viewer} company={company} close={() => setViewer(undefined)} />}
  </section>;
}
