import Decimal from 'decimal.js';
import type { NiftyOption } from '../market-pulse/niftyOptionChart';

export type Mode = 'READ_ONLY' | 'PAPER' | 'LIVE';
export type Side = 'BUY' | 'SELL';
export type OrderType = 'LIMIT' | 'MARKET' | 'SL' | 'SL-M';
export type Intent = 'ENTRY' | 'TARGET' | 'STOP' | 'EXIT' | 'REVERSE';
export type Action = Intent | 'MODIFY' | 'CANCEL';
export interface Instrument {
  key: string; exchange: string; symbol: string; expiry?: string; strike?: number; option?: 'CE' | 'PE';
  underlying?: string; currency: string; multiplier: number; lot: number; tick: number; units: 'UNITS' | 'LOTS';
}
export interface Selection { key?: string; expiry?: string; contract?: NiftyOption; underlying?: string }
interface Item { id: string; instrument: Instrument; product: string; side: Side; quantity: number; time?: string }
export interface Position extends Item { average: number }
export interface Order extends Item {
  type: OrderType; intent: Intent; status: 'OPEN' | 'PARTIAL' | 'TRIGGERED' | 'PENDING';
  filled: number; remaining: number; limit?: number; trigger?: number; positionId?: string;
  validity: string; editable: boolean;
}
export interface Execution extends Item { price: number; time: string; orderId: string; realised?: number }
export interface Book {
  account: string; mode: Mode; version: number; positions: Position[]; orders: Order[]; executions: Execution[];
}
export interface Command {
  id: string; version: number; action: Action; subject: string; side: Side; type: OrderType;
  quantity: number; limit?: number; trigger?: number; expiry?: string; confirmed: boolean;
}
export const colors = {
  position: '#2962FF', target: '#00ED68', stop: '#FFA726', BUY: '#42A5F5', SELL: '#FF545B',
};
export const switches = {
  show: 'Show orders', positions: 'Open positions', pending: 'Pending orders', stop: 'Stop-loss',
  targets: 'Targets', executions: 'Execution markers', live: 'Live P&L', projected: 'Projected P&L',
  zones: 'Risk-reward zones', drag: 'Enable order dragging', related: 'Related option executions',
};
export type Options = Record<keyof typeof switches, boolean>;
export const defaults: Options = { show: true, positions: true, pending: true, stop: true, targets: true,
  executions: true, live: true, projected: true, zones: false, drag: true, related: false };
export function parseOptions(value: unknown) {
  return value && typeof value === 'object' && Object.keys(defaults).every(key => typeof Reflect.get(value, key) === 'boolean')
    ? value as Options : undefined;
}
export function matches(chart: Selection, i: Instrument) {
  if (!chart.key || chart.key !== i.key || !i.key.startsWith(i.exchange + '_') || (chart.expiry || '') !== (i.expiry || '')) return false;
  return chart.contract ? chart.contract.strike === i.strike && i.option === (chart.contract.side === 'call' ? 'CE' : 'PE') : !i.option;
}
export function roundTick(value: number, tick: number, steps = 0) {
  return new Decimal(value).div(tick).round().plus(steps).times(tick).toNumber();
}
export function gross(p: Position, price?: number, quantity = p.quantity) {
  const i = p.instrument;
  if (price == null || !Number.isFinite(price) || !i.multiplier) return undefined;
  return new Decimal(price).minus(p.average).times(new Decimal(quantity).abs()).times(i.multiplier)
    .times(i.units === 'LOTS' ? i.lot : 1).times(p.side === 'BUY' ? 1 : -1).toNumber();
}
const formats = new Map<string, Intl.NumberFormat>();
export function money(i: Instrument, value?: number, signed = false, price = false) {
  if (value == null || !Number.isFinite(value)) return '—';
  const digits = price && i.tick ? Math.max(2, new Decimal(i.tick).decimalPlaces()) : 2;
  const key = [i.currency, digits, signed].join(':');
  if (!formats.has(key)) formats.set(key, new Intl.NumberFormat(i.currency === 'INR' ? 'en-IN' : 'en-US', {
    style: 'currency', currency: i.currency, minimumFractionDigits: digits, maximumFractionDigits: digits,
    signDisplay: signed ? 'exceptZero' : 'auto',
  }));
  return formats.get(key)!.format(value).replace('-', '−');
}
export const orderPrice = (o: Order) => o.trigger || o.limit || undefined;
export const opposite = (side: Side) => side === 'BUY' ? 'SELL' : 'BUY';
export interface Row {
  id: string; price: number; color: string; position?: Position; order?: Order; title: string; pending: boolean;
}

export function lines(book: Book, chart: Selection, opts: Options): Row[] {
  if (!opts.show) return [];
  const positions = book.positions.filter(p => matches(chart, p.instrument));
  const result: Row[] = opts.positions ? positions.map(position => ({
    id: 'p-' + position.id, price: position.average, position, color: colors.position,
    title: position.side === 'BUY' ? 'Long' : 'Short', pending: false,
  })) : [];
  for (const order of book.orders) {
    const price = orderPrice(order);
    if (!price || !order.remaining || !matches(chart, order.instrument)) continue;
    const position = positions.find(p => p.id === order.positionId && p.product === order.product && p.side !== order.side);
    const target = position && order.intent === 'TARGET';
    const stop = position && order.intent === 'STOP';
    if (!(target ? opts.targets : stop ? opts.stop : opts.pending)) continue;
    const targets = target ? book.orders.filter(o => o.positionId === position.id && o.intent === 'TARGET') : [];
    const title = target ? targets.length > 1 ? 'T' + (targets.indexOf(order) + 1) : 'Target'
      : stop ? 'SL' : order.side + ' ' + (order.type === 'LIMIT' ? 'LMT' : order.type);
    result.push({ id: 'o-' + order.id, order, position, price, pending: !target && !stop,
      color: target ? colors.target : stop ? colors.stop : colors[order.side], title });
  }
  return result;
}

// Offsets apply only to HTML labels. Crowded panes use a scrollable group.
export function stack(items: { id: string; y: number }[], height: number) {
  const sorted = items.filter(({ y }) => y >= 0 && y <= height).sort((a, b) => a.y - b.y);
  let end = -14;
  return sorted.map(({ id, y }, index) => {
    end = Math.max(end + 26, Math.min(y, height - 13 - 26 * (sorted.length - index - 1)));
    return { id, y, center: end };
  });
}
