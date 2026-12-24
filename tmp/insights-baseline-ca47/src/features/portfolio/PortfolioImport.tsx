import { FileCsv, X } from '@phosphor-icons/react';
import { useEffect, useRef, useState } from 'react';
import { amount, errorText, portfolioRequest, type ImportPreview } from './portfolioApi';

export function PortfolioImport({ sessionToken, close, imported }: {
  sessionToken: string; close: () => void; imported: (message: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const request = useRef<AbortController | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    dialog.current?.showModal();
    return () => request.current?.abort();
  }, []);

  async function inspect() {
    if (!file) return;
    setError('');
    setPreview(null);
    if (!file.name.toLowerCase().endsWith('.csv') || file.size > 512_000) {
      setError('Choose a CSV file of 512 KB or less.');
      return;
    }
    setPending(true);
    const controller = new AbortController();
    request.current = controller;
    try {
      const csv = await file.text();
      setPreview(await portfolioRequest<ImportPreview>(sessionToken, 'imports/preview', {
        method: 'POST', body: csv, signal: controller.signal,
      }));
    } catch (failure) {
      if (!controller.signal.aborted) setError(errorText(failure));
    } finally {
      if (!controller.signal.aborted) setPending(false);
    }
  }

  async function confirm() {
    if (!preview?.confirmable || !preview.id) return;
    setPending(true);
    setError('');
    const controller = new AbortController();
    request.current = controller;
    try {
      const result = await portfolioRequest<{ status: string; rows: number }>(sessionToken, `imports/${preview.id}/confirm`, {
        method: 'POST', signal: controller.signal,
      });
      imported(result.status === 'DUPLICATE' ? 'This statement was already imported.'
        : `Statement imported · ${result.rows} ${result.rows === 1 ? 'row' : 'rows'}.`);
    } catch (failure) {
      if (!controller.signal.aborted) setError(errorText(failure));
    } finally {
      if (!controller.signal.aborted) setPending(false);
    }
  }

  return <dialog className="pf-dialog" ref={dialog} aria-labelledby="pf-import-title" onClose={close}>
    <div className="pf-panel-head">
      <h2 id="pf-import-title"><FileCsv aria-hidden="true" /> Import statement</h2>
      <button type="button" className="pf-icon-button" aria-label="Close import" onClick={() => dialog.current?.close()}><X /></button>
    </div>
    <p className="pf-muted">Supported format: normalized UTF-8 holdings CSV, up to 512 KB. Use one custody account and one timestamp per file.</p>
    <a className="pf-template" href="/portfolio-holdings-template.csv" download>Download CSV template</a>
    <label className="pf-file">Holdings CSV
      <input type="file" accept=".csv,text/csv" disabled={pending} onChange={(event) => {
        setFile(event.target.files?.[0] ?? null);
        setPreview(null);
        setError('');
      }} />
    </label>
    {error && <p className="pf-message pf-message--error" role="alert">{error}</p>}
    {preview && <>
      <p className="pf-muted" role="status">
        {preview.duplicate ? 'This statement was already imported. No holdings will be added.'
          : preview.confirmable ? `${preview.rows.length} rows ready for ${preview.account}.` : 'Fix the invalid rows and upload the file again.'}
      </p>
      <div className="pf-import-rows pf-scroll" tabIndex={0} role="region" aria-label="Import preview results">
        <table className="pf-table"><thead><tr><th>Row</th><th>Instrument</th><th>Quantity</th><th>Result</th></tr></thead>
          <tbody>{preview.rows.map((row) => <tr key={row.line}><td>{row.line}</td><td>{row.instrument || '—'}</td>
            <td>{row.status === 'INVALID' ? row.quantity || '—' : amount(row.quantity)}</td>
            <td className={row.status === 'INVALID' ? 'pf-down' : undefined}>{row.message}</td></tr>)}</tbody>
        </table>
      </div>
    </>}
    <div className="pf-dialog-actions">
      <button type="button" className="pf-button" onClick={() => dialog.current?.close()}>Close</button>
      <button type="button" className="pf-button" onClick={() => void inspect()} disabled={pending || !file}>
        {pending && !preview ? 'Checking…' : 'Preview CSV'}</button>
      {preview?.confirmable && <button type="button" className="pf-button pf-button--primary" onClick={() => void confirm()} disabled={pending}>
        {pending ? 'Importing…' : 'Confirm import'}</button>}
    </div>
  </dialog>;
}
