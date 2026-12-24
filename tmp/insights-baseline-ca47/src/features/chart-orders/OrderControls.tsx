import { ListChecks } from '@phosphor-icons/react';
import { useEffect, useRef, useState } from 'react';
import { useRemembered } from '@/lib/remembered';
import { anchor, Floating, type Anchor } from './Floating';
import { instrument, useOrders } from './OrderSession';
import { OrderEditor } from './OrderEditor';
import { defaults, matches, parseOptions, switches, type Instrument, type Options, type Selection } from './orders';

export function useOrderControls(slot: string, chart: Selection, market?: number, stale?: boolean) {
  const [options, configure] = useRemembered('marketPulse:chartOrders:' + slot + ':v1', parseOptions, defaults);
  const fit = useRef<() => void>(null);
  return {
    controls: <Controls key={chart.key + ':' + chart.expiry} {...{ chart, options, configure, market, stale }} fit={() => fit.current?.()} />,
    overlay: { chart, options, market, stale, fit },
  };
}
export type OverlayProps = ReturnType<typeof useOrderControls>['overlay'];

function Controls({ chart, options, configure, fit, market, stale }: {
  chart: Selection; options: Options; configure: (options: Options) => void; fit: () => void; market?: number; stale?: boolean;
}) {
  const session = useOrders();
  const { chosen, accounts, select, error, book, auth } = session;
  const [at, setAt] = useState<Anchor>();
  const [asset, setAsset] = useState<Instrument>();
  const [entry, setEntry] = useState<number>();
  const [message, setMessage] = useState('');
  const eligible = chart.key?.match(/^(NSE|BSE)_(EQ|FO)\|/) && (!chart.expiry || Date.parse(chart.expiry + 'T15:30:00+05:30') > Date.now());
  useEffect(() => {
    if (!at || !auth.token || !eligible || chosen?.mode !== 'PAPER') return;
    const control = new AbortController();
    instrument(auth.token, chart.key!, control.signal).then(setAsset).catch(() => {
      if (!control.signal.aborted) setMessage('Instrument rules unavailable');
    });
    return () => control.abort();
  }, [at, auth.token, chosen, chart.key, !!eligible]);
  const close = () => { setEntry(undefined); setAt(undefined); };
  return <>
    <button type="button" className="mp-nifty-control co-toggle" aria-label="Orders" title={error || 'Orders'}
      aria-expanded={!!at} onClick={event => setAt(anchor(event.currentTarget))}>
      <ListChecks size={16} /> <span>Orders</span>{chosen && auth.token && <b className={chosen.mode === 'LIVE' ? 'co-live' : ''}>
        {error ? 'STALE' : chosen.mode === 'READ_ONLY' ? 'VIEW' : chosen.mode}</b>}
    </button>
    {at && (entry !== undefined && asset && book ? <OrderEditor edit={{ action: 'ENTRY', at, version: entry, instrument: asset }}
      market={stale ? undefined : market} close={close} /> : <Floating label="Chart orders" at={at} dismiss={close}>
      <header><strong>Chart orders</strong><button type="button" onClick={close}>Done</button></header>
      {!auth.token ? <form onSubmit={event => {
        event.preventDefault();
        const pin = event.currentTarget.elements.namedItem('pin') as HTMLInputElement;
        void auth.unlock(pin.value);
        pin.value = '';
      }}><label>Portfolio PIN<input type="password" name="pin" inputMode="numeric" autoComplete="off" required pattern="[0-9]{4}" maxLength={4} /></label>
        <button disabled={auth.unlocking}>Unlock orders</button><small>{auth.unlockError || 'Connect your private account or paper simulator.'}</small>
      </form> : <>
        <label>Account<select value={accounts.indexOf(chosen!)} onChange={e => select(accounts[+e.target.value])}>
          {accounts.map(({ mode, account }, n) => <option key={n} value={n}>{mode} · {account}</option>)}
        </select></label>
        <header><button onClick={() => { auth.signOut(); select(); close(); }}>Lock</button>
          {book?.mode === 'PAPER' && <button disabled={!eligible || !asset || !matches(chart, asset) || !!error}
            onClick={() => setEntry(book.version)}>New paper order</button>}</header>
        <small>{error || (book?.mode === 'PAPER' ? eligible ? message : 'Choose an eligible equity or unexpired option.'
          : book?.mode === 'LIVE' ? 'Real orders · Only eligible standalone limits can be changed.' : 'Viewing only. Broker actions disabled.')}</small>
      </>}
      <hr />
      {(Object.keys(switches) as (keyof Options)[]).map(k => <label key={k}>{switches[k]}
        <input type="checkbox" checked={options[k]} onChange={() => configure({ ...options, [k]: !options[k] })} /></label>)}
      <button onClick={() => { fit(); close(); }}>Fit orders into visible range</button>
    </Floating>)}
  </>;
}
