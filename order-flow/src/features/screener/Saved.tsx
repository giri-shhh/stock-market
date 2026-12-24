import { useEffect, useRef, useState } from 'react';
import { Dropdown } from '@/components/common/Dropdown';
import { PortfolioUnlock, usePortfolioSession } from '../portfolio/PortfolioUnlock';
import { portfolioRequest, portfolioSessionRequest, type Holding } from '../portfolio/portfolioApi';
import { api, restoreScreen, type Config } from './model';

interface Saved { id: string; name: string; configuration: string }
export function Saved({ mode, config, session, close, restore, setMembers }: {
  mode: 'store' | 'portfolio'; config: Config; session: ReturnType<typeof usePortfolioSession>;
  close: () => void; restore: (config: Config) => void; setMembers: (ids: string[]) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [list, setList] = useState<Saved[]>([]);
  const [id, setId] = useState('');
  const [name, setName] = useState('');
  const [error, fail] = useState('');
  const [busy, setBusy] = useState(false);
  const { token, onExpired } = session;
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  useEffect(() => {
    if (!token) return;
    const controller = new AbortController();
    const signal = controller.signal;
    async function load() {
      if (!token) return;
      if (mode === 'portfolio') {
        const holdings = await portfolioRequest<Holding[]>(token, 'holdings', { signal });
        if (!signal.aborted) setMembers(holdings.filter(h => h.asset === 'INDIAN_STOCK').map(h => h.instrumentId));
      } else {
        const response = await portfolioSessionRequest(token, api + 'saved', { signal });
        const data = await response.json();
        if (!signal.aborted) setList(data);
      }
    }
    load().catch(e => {
      if (signal.aborted) return;
      if (e.status === 401) onExpired();
      else fail('Could not load your data.');
    });
    return () => controller.abort();
  }, [token, mode, onExpired, setMembers]);
  async function write(remove: boolean) {
    if (!token) return;
    setBusy(true);
    try {
      await portfolioSessionRequest(token, api + 'saved' + (id ? '/' + id : ''), {
        method: remove ? 'DELETE' : id ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: remove ? undefined : JSON.stringify({ name, configuration: JSON.stringify(config) }),
      });
      close();
    } catch { fail('Could not save changes. Check the screen name and your session.'); }
    finally { setBusy(false); }
  }
  return <dialog ref={dialog} onCancel={close} className="sc-dialog">
    <button className="sc-close" onClick={close}>Close</button>
    {!token ? <PortfolioUnlock {...session} title="Unlock workspace" description="Use your portfolio PIN to access private screens and holdings."
      buttonLabel="Unlock" /> : mode === 'portfolio' ? <p>Loading holdings…</p> : <>
      <h2>Saved screens</h2>
      <Dropdown aria-label="Saved screens" value={id} onChange={e => {
        setId(e.target.value);
        setName(list.find(item => item.id === e.target.value)?.name ?? '');
      }}><option value="">New screen</option>{list.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}</Dropdown>
      <input aria-label="Screen name" placeholder="Screen name" maxLength={80} value={name} onChange={e => setName(e.target.value)} />
      <div className="sc-line">
        <button disabled={!name.trim() || busy} onClick={() => write(false)}>{id ? 'Update' : 'Save Screen'}</button>
        {id && <><button onClick={() => {
          try {
            restore(restoreScreen(list.find(s => s.id === id)!.configuration));
          } catch { fail('Incompatible screen.'); }
        }}>Load</button><button disabled={busy} onClick={() => { if (confirm('Delete this screen?')) void write(true); }}>Delete</button></>}
        <button onClick={() => { session.signOut(); close(); }}>Lock</button>
      </div>
    </>}
    {error && <p role="alert">{error}</p>}
  </dialog>;
}
