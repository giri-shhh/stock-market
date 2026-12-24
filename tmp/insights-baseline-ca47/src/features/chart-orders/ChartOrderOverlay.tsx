import { ArrowsLeftRight, X } from '@phosphor-icons/react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent } from 'react';
import { createPortal } from 'react-dom';
import { portfolioRequest } from '../portfolio/portfolioApi';
import type { Trade } from '../trade-journal/journal';
import { istDate } from '../market-pulse/marketFormat';
import { anchor, Floating, type Anchor } from './Floating';
import { useOrders } from './OrderSession';
import { OrderEditor, type Edit } from './OrderEditor';
import type { OverlayProps } from './OrderControls';
import type { OrderPlot } from './orderPlot';
import { colors, gross, lines, matches, money, orderPrice, roundTick, type Action, type Execution, type Row } from './orders';

type Props = OverlayProps & { plot: OrderPlot; candles: { start: number }[]; duration: number };
const timestamp = (time?: string) => time ? new Date(time).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', timeZoneName: 'short' }) : 'Unavailable';
const tone = (n?: number) => !n ? 'inherit' : n > 0 ? colors.target : colors.SELL;

export function ChartOrderOverlay(props: Props) {
  const { book } = useOrders();
  return book && props.options.show ? <Overlay key={book.account + book.mode} {...props} /> : null;
}

function Overlay({ plot, candles, duration, options, chart, market, stale, fit }: Props) {
  const { book: snapshot, error, openOption } = useOrders();
  const book = snapshot!;
  const root = useRef<HTMLDivElement>(null);
  const [edit, setEdit] = useState<Edit>();
  const [tip, hover] = useState<{ id: string; at: Anchor }>();
  const [details, inspect] = useState<{ trades: Execution[]; at: Anchor }>();
  const [expanded, expand] = useState(false);
  const [message, notify] = useState('');
  const [drag, move] = useState<{ id: string; version: number; start: number; origin: number; price?: number }>();
  const allowed = !error && book.mode !== 'READ_ONLY';
  const selection = useMemo(() => chart, [chart.key, chart.expiry, chart.contract?.strike, chart.contract?.side, chart.underlying]);
  const rows = useMemo(() => lines(book, selection, options), [book, selection, options]);
  const held = rows.find(r => r.id === drag?.id);
  const preview = drag?.version === book.version && drag.price ? drag : undefined;
  const displayed = rows.map(r => r.id === preview?.id ? { ...r, price: preview.price! } : r);
  const tooltip = rows.find(r => r.id === tip?.id);
  const pending = book.orders.filter(o => matches(chart, o.instrument) && !orderPrice(o));
  const trades = useMemo(() => options.executions ? book.executions.filter(e => matches(selection, e.instrument)
    || (options.related && selection.underlying && e.instrument.underlying === selection.underlying && e.instrument.option)) : [],
  [book.executions, options.executions, options.related, selection]);
  useLayoutEffect(() => {
    fit.current = () => plot.fit();
    plot.inspect = (trades, x, y) => {
      const box = plot.host.getBoundingClientRect();
      inspect({ trades, at: { x: box.left + x, y: box.top + y } });
    };
    return () => { fit.current = null; plot.clear(); };
  }, [plot, fit]);
  useLayoutEffect(() => { plot.update(root.current!, displayed, preview?.id); });
  useEffect(() => { plot.executions(trades, trades.length ? candles.map(c => c.start) : [], duration); },
    [plot, candles, duration, trades]);
  useEffect(() => {
    if (!drag) return;
    if (!held || drag.version !== book.version || !allowed || !options.drag) {
      move(undefined);
      notify('Order changed or disconnected. Preview discarded.');
      return;
    }
    const cancel = () => move(undefined);
    const escape = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); cancel(); } };
    window.addEventListener('keydown', escape, true);
    window.addEventListener('blur', cancel);
    return () => { window.removeEventListener('keydown', escape, true); window.removeEventListener('blur', cancel); };
  }, [drag?.id, !!held, book.version, allowed, options.drag]);

  function begin(action: Action, row: Row, node: HTMLElement, proposed?: number) {
    if (!allowed || (row.order && !row.order.editable)) return;
    hover(undefined);
    notify('');
    setEdit({ action, row, at: anchor(node), proposed, version: book.version, instrument: (row.order ?? row.position!).instrument });
  }
  function pointer(e: PointerEvent<HTMLButtonElement>) {
    if (!drag || !held?.order || Math.abs(e.clientY - drag.start) < 2 && !drag.price) return;
    const price = plot.series.coordinateToPrice(drag.origin + e.clientY - drag.start);
    if (price !== null) move({ ...drag, price: Math.max(held.order.instrument.tick, roundTick(price, held.order.instrument.tick)) });
  }
  const reason = error || (book.mode === 'READ_ONLY' ? 'Read-only account' : 'Broker action unavailable');
  const live = stale ? undefined : market;
  return createPortal(<>
    <div className="co-layer" ref={root} data-expanded={expanded}>
      <button className="co-group" aria-expanded={expanded} onClick={() => expand(!expanded)}>
        {expanded ? 'Collapse' : 'Expand orders'}
      </button>
      {displayed.map(r => {
        const { position: p, order: o } = r;
        const i = (o ?? p!).instrument;
        const editable = allowed && (o ? o.editable : book.mode === 'PAPER');
        const draggable = editable && o && options.drag && o.status !== 'TRIGGERED';
        const pnl = p && gross(p, o ? r.price : live, o?.remaining);
        const previewing = preview?.id === r.id;
        const showPnl = p && !r.pending && (o ? options.projected : options.live);
        return <div key={r.id} data-line={r.id} className="co-line" style={{ '--ink': r.color } as CSSProperties}>
          {options.zones && o && p && <div className="co-zone" />}
          <div className="co-label" onMouseEnter={e => hover({ id: r.id, at: anchor(e.currentTarget) })}
            onMouseLeave={() => hover(undefined)}>
            {!o && book.mode === 'PAPER' && <div className="co-actions">
              <button disabled={!editable} onClick={e => begin('TARGET', r, e.currentTarget)}>+ Target</button>
              <button disabled={!editable} onClick={e => begin('STOP', r, e.currentTarget)}>+ SL</button>
            </div>}
            {!o && <button aria-label="Reverse position" disabled={!editable} title={editable ? 'Reverse position' : reason}
              onClick={e => begin('REVERSE', r, e.currentTarget)}><ArrowsLeftRight size={15} /></button>}
            <button className="co-main" title={o && !editable ? reason : undefined} data-drag={!!draggable} aria-label={r.title + ' ' + (o?.remaining ?? p?.quantity)}
              onPointerDown={e => {
                if (drag || !draggable || e.button !== 0 || !e.isPrimary) return;
                const origin = plot.series.priceToCoordinate(r.price);
                if (origin == null) return;
                e.currentTarget.setPointerCapture(e.pointerId);
                move({ id: r.id, version: book.version, start: e.clientY, origin });
              }} onPointerMove={pointer} onPointerCancel={() => move(undefined)} onLostPointerCapture={() => move(undefined)}
              onPointerUp={e => {
                if (previewing && preview.price !== held?.price) begin('MODIFY', held!, e.currentTarget, preview.price);
                move(undefined);
              }}
              onDoubleClick={e => { if (o) begin('MODIFY', r, e.currentTarget); }}
              onKeyDown={e => { if (e.key === 'Enter' && o) begin('MODIFY', r, e.currentTarget); }}>
              {o && <span>{r.title}{o.filled > 0 && ' · Partial'}{o.status === 'TRIGGERED' && ' · Triggered'}</span>}
              <span className={!o ? 'co-size' : ''}>{o ? o.remaining : (p!.side === 'BUY' ? '▲ ' : '▼ ') + p!.quantity}</span>
              {showPnl ? <span style={{ color: tone(pnl) }}>{!o && stale ? 'Stale' : money(i, pnl, true)}</span>
                : o && <span>{money(i, r.price, false, true)}</span>}
              {previewing && <span>Δ {money(i, r.price - held!.price, true, true)}</span>}
            </button>
            <button aria-label={o ? 'Cancel ' + r.title : 'Exit position'} disabled={!editable} title={editable ? o ? 'Cancel order' : 'Exit position' : reason}
              onClick={e => begin(o ? 'CANCEL' : 'EXIT', r, e.currentTarget)}><X size={14} /></button>
          </div>
        </div>;
      })}
    </div>
    {(message || error || (pending.length > 0 && options.pending)) && <button className="co-status" onClick={() => notify('')}>
      {message || error || pending.map(o => o.side + ' ' + o.type + ' · ' + o.remaining + ' pending').join(' · ')}
    </button>}
    {tooltip && tip && !drag && !edit && <Floating at={tip.at} label="Order details" tip>
      <Details row={tooltip} market={live} disabled={allowed && (tooltip.order?.editable ?? book.mode === 'PAPER') ? '' : reason} />
    </Floating>}
    {edit && <OrderEditor edit={edit} market={live} close={note => { setEdit(undefined); if (note) notify(note); }} />}
    {details && <Floating at={details.at} label="Executions" dismiss={() => inspect(undefined)}>
      <header><strong>Executions · {book.account}</strong><button onClick={() => inspect(undefined)}>Done</button></header>
      {book.mode !== 'PAPER' && <JournalLinks trades={details.trades} />}
      {details.trades.map(({ id, instrument: i, orderId, quantity, price, side, product, time, realised }) =>
        <section key={id}>{i.symbol} · {product}<br />{side} {quantity} @ {money(i, price, false, true)}
          <br />{timestamp(time)} · #{orderId}
          {realised != null && <div>Realised {money(i, realised, true)}</div>}
          {openOption && chart.underlying && i.strike && i.option && i.expiry && <button onClick={() => {
            inspect(undefined);
            openOption({ key: i.key, provider: 'upstox', expiry: i.expiry!, strike: i.strike!, side: i.option === 'CE' ? 'call' : 'put' });
          }}>Open option chart</button>}
        </section>)}
    </Floating>}
  </>, plot.host.parentElement!);
}

function JournalLinks({ trades }: { trades: Execution[] }) {
  const { book, auth } = useOrders();
  const account = book!.account;
  const date = istDate.format(Date.parse(trades[0].time));
  const query = new URLSearchParams({ account, date }).toString();
  const [matches, setMatches] = useState<Trade[]>([]);
  useEffect(() => {
    const controller = new AbortController();
    void portfolioRequest<{ trades: Trade[] }>(auth.token!, 'journal/daily?' + query, { signal: controller.signal })
      .then(result => setMatches(result.trades.filter(({ position }) => trades.some(e =>
        position.key === e.instrument.key && position.fills.some(fill =>
          (fill.id === e.id || fill.id === e.id.split(':').at(-1)) && Date.parse(fill.time) === Date.parse(e.time))))))
      .catch(() => {});
    return () => controller.abort();
  }, [query, auth.token, trades]);
  return matches.length ? matches.map(t => <a key={t.key} href={'/trade-journal?' + query + '&tradeId=' + encodeURIComponent(t.key)}>
    Trade Journal · {t.position.symbol}</a>) : <a href={'/trade-journal?' + query}>Trade Journal · {date}</a>;
}

function Details({ row, market, disabled }: { row: Row; market?: number; disabled: string }) {
  const { book } = useOrders();
  const { position: p, order: o } = row;
  const item = o ?? p!, i = item.instrument;
  const pnl = p && gross(p, o ? row.price : market, o?.remaining);
  return <>
    <strong>{i.exchange} · {i.symbol}</strong>
    <small>{book!.account} · {item.product} · {item.side} {item.quantity} {i.units}</small>
    <div>Market {money(i, market, false, true)}</div>
    {o ? <>
      <div>{o.type} · {o.status} · {o.filled} filled · {o.remaining} left</div>
      <div>Trigger {money(i, o.trigger, false, true)} · Limit {money(i, o.limit, false, true)}</div>
      {p && <div>Projected gross {money(i, pnl, true)}</div>}
      <small>Fills may differ due to gaps and slippage.</small>
    </> : p && <>
      <div>{row.title} @ {money(i, p.average, false, true)} · {timestamp(p.time)}</div>
      <div>Gross {money(i, pnl, true)} {market != null && '(' + ((market / p.average - 1) * (p.side === 'BUY' ? 100 : -100)).toFixed(2) + '%)'}</div>
      <div>Value {money(i, market && i.multiplier ? market * p.quantity * i.multiplier * (i.units === 'LOTS' ? i.lot : 1) : undefined)}</div>
      {book!.orders.filter(l => l.positionId === p.id).map(l => <div key={l.id}>{l.intent} · {l.remaining} @ {orderPrice(l)}</div>)}
    </>}
    <small>{disabled || (o ? 'Double-click to modify' : '▲ Long · ▼ Short')}</small>
  </>;
}
