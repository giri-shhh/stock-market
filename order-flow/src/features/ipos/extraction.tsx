import { useEffect, useState } from 'react';
import { Link, useInRouterContext, useLocation } from 'react-router-dom';
import type { Version } from './Prospectuses';

export type Run = {
  id: string; status: string; extractorVersion: string; progress: number; currentStage?: string;
  totalPages: number; processedPages: number; nativeTextPages: number; failedPages: number; ocrPages: number;
  ocrRequired: number; detectedSections: number; detectedTables: number; qualityScore: number;
  warnings: string[]; failureReason?: string; durationMs: number; completedAt?: string;
};
type Summary = { companyName: string; documentId: string; enabled: boolean; status: string; latest?: Run; active?: Run };
const stages: Record<string, string> = {
  LOADING_DOCUMENT: 'Reading PDF', READING_METADATA: 'Reading PDF', EXTRACTING_TEXT: 'Extracting document text',
  RUNNING_OCR: 'Recognizing scanned pages', DETECTING_HEADERS: 'Identifying headers', NORMALIZING_TEXT: 'Preparing text',
  DETECTING_TABLE_OF_CONTENTS: 'Checking contents', CLASSIFYING_SECTIONS: 'Identifying sections',
  DETECTING_TABLES: 'Detecting financial tables', VALIDATING_RESULTS: 'Validating document',
  PERSISTING_RESULTS: 'Saving results',
};
export const label = (name: string) => name.toLowerCase().replaceAll('_', ' ').replace(/^./, c => c.toUpperCase());
export const explorePath = (issuer: string, id: string) => '/ipos/' + encodeURIComponent(issuer) + '/documents/' + encodeURIComponent(id) + '/explore';

function RoutedLink({ path, title }: { path: string; title: string }) {
  const { search } = useLocation();
  return <Link to={path + search}>{title}</Link>;
}

export function ExploreLink({ pdf, issuer }: { pdf: Version; issuer: string }) {
  const path = explorePath(issuer, pdf.id);
  const title = 'Explore ' + pdf.type.replaceAll('_', ' ');
  return useInRouterContext() ? <RoutedLink path={path} title={title} /> : <a href={path}>{title}</a>;
}

export function useExtraction(base: string) {
  const [revision, refresh] = useState(0);
  const [state, setState] = useState<{ base: string; data?: Summary; error?: boolean }>();
  useEffect(() => {
    const controller = new AbortController();
    let timer: number | undefined;
    let busy = false;
    let done = false;
    let errors = 0;
    let initial = 0;
    const poll = async () => {
      if (document.hidden || busy || done) return;
      busy = true;
      try {
        const response = await fetch('/api/v1/market/ipos' + base + '/extraction',
          { signal: controller.signal, cache: 'no-store', redirect: 'error' });
        if (!response.ok) throw Error();
        const data = await response.json() as Summary;
        if (controller.signal.aborted) return;
        errors = 0;
        setState({ base, data });
        done = !data.enabled || !['QUEUED', 'PROCESSING'].includes(data.status)
          && !(data.status === 'NOT_STARTED' && initial++ < 3);
      } catch {
        if (controller.signal.aborted) return;
        if (++errors >= 3) {
          done = true;
          setState(old => ({ base, data: old?.base === base ? old.data : undefined, error: true }));
        }
      } finally { busy = false; }
      if (!done) timer = window.setTimeout(poll, 5000);
    };
    const visible = () => { window.clearTimeout(timer); void poll(); };
    document.addEventListener('visibilitychange', visible);
    void poll();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', visible);
    };
  }, [base, revision]);
  return { ...(state?.base === base ? state : {}), retry: () => refresh(v => v + 1) };
}

export function ExtractionProgress({ state }: { state: ReturnType<typeof useExtraction> }) {
  const { data, error, retry } = state;
  const run = data?.latest;
  if (error) return <span role="alert">Progress unavailable. <button onClick={retry}>Retry</button></span>;
  if (!data) return <span role="status">Checking extraction…</span>;
  if (!run) return <span>Extraction {data.enabled ? 'not started' : 'paused'}</span>;
  if (['QUEUED', 'PROCESSING'].includes(run.status)) return <div className="ipo-doc-state" role="status">
    {stages[run.currentStage ?? ''] ?? 'Analyzing prospectus'} · Page {run.processedPages} of {run.totalPages}
    <progress aria-label="Extraction progress" max={100} value={run.progress} /> {run.progress}%
  </div>;
  return <span>{run.status === 'COMPLETED' ? 'Research document ready' : label(run.status)}
    {run.ocrRequired > 0 && ' · ' + run.ocrRequired + ' pages need OCR'}
    {run.failureReason && ' · ' + label(run.failureReason)}</span>;
}

export function TrackerProgress({ issuer, id }: { issuer: string; id: string }) {
  const state = useExtraction('/' + encodeURIComponent(issuer) + '/documents/' + encodeURIComponent(id));
  return <div className="ipo-doc-state"><ExtractionProgress state={state} /></div>;
}
