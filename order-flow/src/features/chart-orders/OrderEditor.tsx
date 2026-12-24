import Decimal from 'decimal.js';
import { useEffect, useRef, useState } from 'react';
import { Floating, type Anchor } from './Floating';
import { useOrders } from './OrderSession';
import { gross, money, opposite, orderPrice, roundTick, type Action, type Instrument, type OrderType,
  type Row, type Side } from './orders';

export interface Edit { action: Action; row?: Row; at: Anchor; proposed?: number; version: number; instrument: Instrument }
const captions = { ENTRY: 'Place order', TARGET: 'Add target', STOP: 'Add stop-loss', CANCEL: 'Cancel order',
  EXIT: 'Exit position', REVERSE: 'Reverse position', MODIFY: 'Modify order' };

export function OrderEditor({ edit, market, close }: { edit: Edit; market?: number; close: (message?: string) => void }) {
  const { book, submit, error } = useOrders();
  const { row, instrument: i, action, version, proposed } = edit;
  const o = row?.order, p = row?.position;
  const [side, setSide] = useState<Side>(o?.side ?? (p ? opposite(p.side) : 'BUY'));
  const [type, setType] = useState<OrderType>(o?.type ?? (action === 'STOP' ? 'SL-M'
    : action === 'REVERSE' || action === 'EXIT' ? 'MARKET' : 'LIMIT'));
  const linked = book!.orders.filter(order => p && order.positionId === p.id);
  const independent = book!.orders.filter(order => p && !order.positionId && order.instrument.key === p.instrument.key
    && order.product === p.product && order.instrument.expiry === p.instrument.expiry);
  const reserved = linked.filter(l => l.intent === action).reduce((sum, l) => sum + l.remaining, 0);
  const available = p ? p.quantity - reserved : i.lot;
  const [quantity, setQuantity] = useState(String(o?.remaining ?? (action === 'REVERSE' ? p!.quantity : available)));
  const [price, setPrice] = useState(String(proposed ?? (o && orderPrice(o)) ?? (market ? roundTick(market, i.tick) : '')));
  const [limit, setLimit] = useState(String(o?.limit ?? ''));
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  const [failure, setFailure] = useState('');
  const cancel = action === 'CANCEL', reverse = action === 'REVERSE';
  const trigger = type.startsWith('SL');
  const amount = Number(quantity);
  const effective = type === 'MARKET' ? market : Number(price);
  const projected = p && effective ? gross(p, effective, reverse ? p.quantity : amount) : undefined;
  const validPrice = (v: string) => Number(v) > 0 && Number(v) <= 1e9 && new Decimal(v).mod(i.tick).isZero();
  const invalid = cancel ? '' : !(amount > 0 && amount <= 1e8) || !new Decimal(quantity).mod(i.lot).isZero()
    || (p && !o && !reverse && amount > available) ? 'Check available units and lot size.'
    : reverse && independent.length ? 'Cancel pending entries before reversing.'
    : action === 'MODIFY' && book!.mode === 'LIVE' && +price === o?.limit ? 'Choose a different limit price.'
    : type !== 'MARKET' && !validPrice(price) ? 'Enter a positive price in ticks of ' + i.tick
    : type === 'SL' && (!validPrice(limit) || (side === 'BUY' ? +limit < +price : +limit > +price))
      ? 'Buy limits must be at or above the trigger. Sell limits must be at or below it.' : '';
  useEffect(() => {
    if (!sending.current && book?.version !== version) close('Orders changed. Review the latest state.');
  }, [book?.version, close, version]);
  const dismiss = () => { if (!sending.current) close(); };
  function field(label: string, value: string, set: (value: string) => void) {
    const step = (n: number) => set(String(roundTick(Number(value), i.tick, n)));
    return <label>{label}<span className="co-price">
      <button type="button" onClick={() => step(-1)} aria-label={'Decrease ' + label}>−</button>
      <input aria-label={label} type="number" step={i.tick} min={i.tick} required value={value} onChange={e => set(e.target.value)} />
      <button type="button" onClick={() => step(1)} aria-label={'Increase ' + label}>+</button>
    </span></label>;
  }
  return <Floating at={edit.at} dismiss={dismiss} label={captions[action]}>
    <form onSubmit={async event => {
      event.preventDefault();
      if (invalid || sending.current) return;
      sending.current = true;
      setBusy(true);
      try {
        await submit({ id: crypto.randomUUID(), version, action, subject: o?.id ?? p?.id ?? i.key, side, type,
          quantity: amount, expiry: i.expiry, confirmed: true,
          limit: type === 'LIMIT' ? +price : type === 'SL' ? +limit : undefined, trigger: trigger ? +price : undefined });
        close();
      } catch (e) {
        sending.current = false;
        setBusy(false);
        setFailure(e instanceof Error ? e.message : 'Submission failed');
      }
    }}>
      <strong>{captions[action]} · {book!.mode}</strong>
      <div>{i.exchange} · {i.symbol} · {o?.product ?? p?.product ?? 'PAPER'} · {o?.validity ?? 'DAY'}</div>
      <small>Market {money(i, market, false, true)} · Lot {i.lot} · Tick {i.tick}</small>
      {o && <div>{side} {type} · {o.quantity} units · {o.filled} filled · {o.remaining} remaining
        <br />Original {trigger && 'trigger '}{money(i, orderPrice(o), false, true)} {type === 'SL' && ' / ' + money(i, o.limit, false, true)}</div>}
      {p && !o && <div>{p.side === 'BUY' ? 'Long' : 'Short'} {p.quantity} @ {money(i, p.average, false, true)} → {side}
        {reverse && ' ' + (p.quantity + amount) + ' to open ' + (side === 'BUY' ? 'long ' : 'short ') + amount}</div>}
      {action === 'ENTRY' && <label>Side<select value={side} onChange={e => setSide(e.target.value as Side)}>
        <option>BUY</option><option>SELL</option></select></label>}
      {!o && <label>Units<input type="number" min={i.lot} step={i.lot} required value={quantity} onChange={e => setQuantity(e.target.value)} /></label>}
      {!o && !reverse && action !== 'TARGET' && <label>Type<select value={type} onChange={e => setType(e.target.value as OrderType)}>
        {action !== 'STOP' && <><option>LIMIT</option><option>MARKET</option></>}
        {action !== 'EXIT' && <><option>SL</option><option>SL-M</option></>}
      </select></label>}
      {!cancel && type !== 'MARKET' && field(trigger ? 'Trigger price' : 'Limit price', price, setPrice)}
      {!cancel && type === 'SL' && field('Limit price', limit, setLimit)}
      {linked.length > 0 && <small>Linked orders · {linked.map(l => l.intent + ' ' + l.remaining + ' @ ' + orderPrice(l)).join(', ')}
        {(action === 'EXIT' || reverse) && '. Fills reduce or cancel excess linked quantities.'}</small>}
      {!cancel && <small>{p && 'Estimated gross ' + money(i, projected, true) + ' · '}Charges unavailable. Actual fills can differ.</small>}
      {(action === 'EXIT' || reverse) && independent.length > 0 && <small role="alert">
        Independent orders remain active · {independent.map(l => l.side + ' ' + l.remaining + ' @ ' + orderPrice(l)).join(', ')}
      </small>}
      {reverse && <small>Paper only. No broker margin check. Other pending entries must be cancelled first.</small>}
      {book!.mode === 'LIVE' && <strong className="co-live">This changes a real order in {book!.account}. Verify any linked protection at Upstox.</strong>}
      {(failure || invalid || error) && <div role="alert">{failure || invalid || error}</div>}
      <footer><button type="button" disabled={busy} onClick={dismiss}>Cancel</button>
        <button disabled={!!(invalid || busy || error || failure)}>{busy ? 'Confirming…' : 'Confirm ' + captions[action].toLowerCase()}</button></footer>
    </form>
  </Floating>;
}
