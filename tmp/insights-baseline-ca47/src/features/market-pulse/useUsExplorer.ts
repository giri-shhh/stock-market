import { useCallback, useEffect, useRef, useState } from 'react';
import { readRemembered, remember } from '@/lib/remembered';
import { getUs, type Page, type Stock } from './usExplorer';
import { closed, type Clock } from './UsMarketHeader';

function watchHeaders() {
  const key = 'marketPulse:usFavorites:v1';
  const token = readRemembered(key, raw => typeof raw === 'string' && /^[a-f0-9-]{36}$/.test(raw) ? raw : undefined, '');
  const id = token || crypto.randomUUID?.() || Array.from(crypto.getRandomValues(new Uint8Array(18)),
    byte => byte.toString(16).padStart(2,'0')).join('');
  if (!token) remember(key, id);
  return { 'X-Watchlist': id };
}

export function useFavorites() {
  const [headers] = useState(watchHeaders);
  const [stars, setStars] = useState<string[]>([]);
  const [error, setError] = useState('');
  const [ready, setReady] = useState(false);
  const [saving, setSaving] = useState<string[]>([]);
  const [revision, setRevision] = useState(0);
  const [changes, setChanges] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    getUs<string[]>('/favorites', controller.signal, { headers }).then(symbols => {
      if (!controller.signal.aborted) {
        setStars(symbols);
        setReady(true);
        setError('');
      }
    }).catch(() => { if (!controller.signal.aborted) setError('Watchlist unavailable.'); });
    return () => controller.abort();
  }, [headers, revision]);
  const toggle = useCallback(async (symbol: string, selected: boolean) => {
    const update = (add: boolean) => setStars(prev => add ? [...prev, symbol] : prev.filter(s => s !== symbol));
    setSaving(prev => [...prev, symbol]);
    update(selected);
    setError('');
    try {
      await getUs('/favorites/' + symbol + '?selected=' + selected, AbortSignal.timeout(15000), { headers, method: 'PUT' });
      setChanges(n => n + 1);
    } catch {
      update(!selected);
      setError('Watchlist change could not be saved.');
    } finally { setSaving(prev => prev.filter(s => s !== symbol)); }
  }, [headers]);
  return { headers, stars, toggle, error, ready, saving, changes, retry: () => setRevision(v => v + 1) };
}

export function useExplorer(query: string, clock: Clock | undefined, revision: number, headers: ReturnType<typeof watchHeaders>, waiting: boolean) {
  const [snapshot, setSnapshot] = useState<{ key: string; page: Page }>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(true);
  const series = useRef(new Map<string, { at: number; trend: number[] }>());
  const open = !closed(clock);
  useEffect(() => {
    if (waiting) return;
    const controller = new AbortController();
    const { signal } = controller;
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      setBusy(true);
      let delay = open ? 60000 : 0;
      try {
        const page = await getUs<Page>('/explorer?' + query, signal, { headers });
        if (signal.aborted) return;
        setError('');
        if (page.pending) delay = 5000;
        const cache = series.current;
        const missing: string[] = [];
        const rows = page.rows.map(row => {
          const saved = cache.get(page.date + row.symbol);
          if (!saved || (open && Date.now() - saved.at > 240000)) missing.push(row.symbol);
          return saved ? { ...row, trend: saved.trend } : row;
        });
        setSnapshot({ key: query, page: { ...page, rows } });
        if (missing.length) {
          const batch = await getUs<Stock[]>('/series?symbols=' + missing.join(','), signal);
          if (signal.aborted) return;
          for (const row of batch) {
            if (!row.trend?.length) continue;
            if (cache.size >= 500) cache.delete(cache.keys().next().value!);
            cache.set(page.date + row.symbol, { trend: row.trend, at: Date.now() });
          }
          setSnapshot({ key: query, page: { ...page, rows: rows.map(row => {
            const trend = cache.get(page.date + row.symbol)?.trend;
            return trend ? { ...row, trend } : row;
          }) } });
        }
      } catch (e) {
        if (!signal.aborted) setError(e instanceof Error ? e.message : 'Unable to refresh US stocks.');
      } finally {
        if (!signal.aborted) {
          setBusy(false);
          if (delay) timer = setTimeout(load, delay);
        }
      }
    }
    void load();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [query, open, clock?.date, revision, headers, waiting]);
  return { page: snapshot?.key === query ? snapshot.page : undefined, error, busy };
}
