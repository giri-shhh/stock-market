import { Dropdown } from '@/components/common/Dropdown';
import { useEffect, useRef, type ReactNode } from 'react';
import { ArrowDown, ArrowUp, X } from '@phosphor-icons/react';
import { columns, defaults, fields, unavailable, unsupported, type Field } from './usExplorer';

export type Filters = Record<string, string>;
export type Preferences = { visible: Field[]; pinned: boolean };
export const initial: Preferences = { visible: defaults, pinned: true };
export function parseColumns(raw: unknown) {
  const candidate = raw as Preferences;
  if (typeof candidate?.pinned === 'boolean' && Array.isArray(candidate.visible)
    && candidate.visible.every(key => fields.includes(key))) {
    return { pinned: candidate.pinned, visible: [...new Set(candidate.visible)] };
  }
}
const numeric = ['price', 'percent', 'volume', 'rvol', 'ytd', 'rsi'] as const;
const averages = ['sma20','sma50','sma200'] as const;
export function parseFilters(raw: unknown) {
  if (!raw || Array.isArray(raw) || typeof raw !== 'object') return;
  const values: Filters = {};
  for (const [key,v] of Object.entries(raw)) {
    if (typeof v !== 'string' || !v) continue;
    if ((key === 'exchange' && /^[A-Z0-9-]{1,16}$/.test(v))
      || (averages.some(k => k === key) && ['above','below'].includes(v))
      || (numeric.some(k => key === 'min_' + k || key === 'max_' + k) && Number.isFinite(Number(v)))) values[key] = v;
  }
  return values;
}

export function Sheet({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    if (dialog.showModal) dialog.showModal();
    else dialog.setAttribute('open', '');
    return () => dialog.close?.();
  }, []);
  return <dialog className="us-sheet" ref={ref} aria-label={title} onCancel={close}
    onClick={event => { if (event.target === event.currentTarget) close(); }}>
    <div><header><h2>{title}</h2><button type="button" aria-label="Close" onClick={close}><X size={18} /></button></header>
      {children}</div>
  </dialog>;
}

export function ColumnPicker({ prefs, update }: { prefs: Preferences; update: (prefs: Preferences) => void }) {
  const { visible, pinned } = prefs;
  function move(i: number, delta: number) {
    const next = [...visible];
    next.splice(i + delta, 0, ...next.splice(i, 1));
    update({ ...prefs, visible: next });
  }
  return <>
    <div className="us-actions"><label><input type="checkbox" checked={pinned}
      onChange={() => update({ ...prefs, pinned: !pinned })} /> Pin stock</label>
      <button onClick={() => update(initial)}>Reset to default</button></div>
    <p>{unavailable}. Unavailable columns show a dash.</p>
    {[...visible, ...fields.filter(k => !visible.includes(k))].map((key, i) => {
      const active = visible.includes(key);
      const missing = unsupported.includes(key);
      return <div key={key} className="us-option" title={missing ? unavailable : undefined}>
        <label><input type="checkbox" checked={active} disabled={missing && !defaults.includes(key)}
          onChange={() => update({ ...prefs, visible: active ? visible.filter(k => k !== key) : [...visible, key] })} />
          {columns[key]}{missing && <small> · Unavailable</small>}</label>
        {active && <><button disabled={!i} aria-label={'Move ' + columns[key] + ' up'} onClick={() => move(i, -1)}><ArrowUp /></button>
          <button disabled={i === visible.length - 1} aria-label={'Move ' + columns[key] + ' down'}
            onClick={() => move(i, 1)}><ArrowDown /></button></>}
      </div>;
    })}
  </>;
}

export function AdvancedFilters({ filters, exchanges, apply }: {
  filters: Filters; exchanges: string[]; apply: (next: Filters) => void;
}) {
  return <form onSubmit={event => {
    event.preventDefault();
    const form = event.currentTarget;
    const values = parseFilters(Object.fromEntries(new FormData(form))) ?? {};
    for (const field of numeric) {
      const max = form.elements.namedItem('max_' + field) as HTMLInputElement;
      if (Number(values['min_' + field]) > Number(values['max_' + field])) {
        max.setCustomValidity('Maximum must be at least the minimum.');
        max.reportValidity();
        return;
      }
    }
    apply(values);
  }} onInput={event => event.currentTarget.querySelectorAll('input').forEach(input => input.setCustomValidity(''))}>
    <label className="mp-screen-control">Exchange<Dropdown name="exchange" defaultValue={filters.exchange}>
      <option value="">All exchanges</option>{exchanges.map(e => <option key={e}>{e}</option>)}</Dropdown></label>
    {numeric.map(field => <div className="us-numeric" key={field}>
      <span>{columns[field]}</span>
      {['min','max'].map(side => <input type="number" step="any" key={side} name={side + '_' + field}
        aria-label={side + ' ' + columns[field]} placeholder={side} defaultValue={filters[side + '_' + field]}
        min={['ytd','percent'].includes(field) ? undefined : 0} max={field === 'rsi' ? 100 : undefined} />)}
    </div>)}
    {averages.map(k => <label key={k} className="mp-screen-control">{columns[k]}
      <Dropdown name={k} defaultValue={filters[k]}><option value="">Any price</option>
        <option value="above">Price above</option><option value="below">Price below</option></Dropdown></label>)}
    <p>Sector, industry, market cap, P/E and dividend yield filters are unavailable without a fundamentals feed.</p>
    <details><summary>Market cap presets · unavailable</summary>
      <p>Mega ≥ $200B · Large $10B–$200B · Mid $2B–$10B · Small $300M–$2B · Micro $50M–$300M · Nano &lt; $50M</p>
    </details>
    <div className="us-actions"><button type="button" onClick={() => apply({})}>Reset filters</button>
      <button className="us-primary" type="submit">Apply filters</button></div>
  </form>;
}
