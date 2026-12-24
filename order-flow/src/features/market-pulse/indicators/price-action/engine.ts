import type { NiftyCandle, NiftyTimeframe } from '../niftyCandles';
import { atrStudy, trueRange } from '../studies';
import { indexIntervals } from '../../indexModel';
import { istDate, nseCashClose, nseCashOpen } from '../../marketFormat';
import type { PivotSession } from '../pivots';
import { confirmSwing, type Swing } from './swings';
import { Zones, type Zone, type ZoneSignal } from './zones';
import type { Options } from './settings';

export type Direction = 'BULLISH' | 'BEARISH';
export type Trend = Direction | 'NEUTRAL' | 'SIDEWAYS';
export interface Market {
  instrument: string;
  timeframe: NiftyTimeframe;
  tick: number;
  cash?: ReadonlyMap<string, PivotSession>;
  continuous?: boolean;
}
type Signal = `${Direction}_${'BOS' | 'CHOCH' | 'RETEST'}` | ZoneSignal | 'BUY_SIDE_SWEEP' | 'SELL_SIDE_SWEEP' | 'TREND_CHANGED';
export interface ActionEvent {
  id: string;
  instrument: string;
  timeframe: NiftyTimeframe;
  type: Signal;
  direction: Direction | null;
  time: number;
  confirmedAt: number;
  price: number;
  level: number;
  previousTrend: Trend;
  trend: Trend;
  wick: number;
  swingId?: string;
  startTime?: number;
  structureEventId?: string;
  zoneId?: string;
  touches?: number;
}
type Pending = { event: ActionEvent; index: number; moved: boolean };

function same(a: NiftyCandle, b: NiftyCandle) {
  return a === b || a.start === b.start && a.open === b.open && a.close === b.close && a.high === b.high
    && a.low === b.low && a.volume === b.volume && a.session === b.session && a.completed === b.completed;
}

class Structure {
  trend: Trend = 'NEUTRAL';
  swings: Swing[] = [];
  events: ActionEvent[] = [];
  zones = new Zones();
  bars: NiftyCandle[] = [];
  atr = 0;
  protectedSwing?: Swing;
  private lastSwing?: Swing;
  private highs: Swing[] = [];
  private lows: Swing[] = [];
  private broken = new Set<string>();
  private swept = new Set<string>();
  private pending: Pending[] = [];
  readonly extensions = new Map<string, number>();
  private transition = -1;
  private average: ReturnType<typeof atrStudy>;

  constructor(private market: Market, private s: Options) {
    this.average = atrStudy(s.period);
  }

  startSession() {
    const next = new Structure(this.market, this.s);
    if (!this.s.current) {
      // Keep past drawings when only the calculation, not the display, resets at the open.
      next.swings = this.swings;
      next.events = this.events;
    }
    return next;
  }

  private establish() {
    const [h, high] = this.highs, [l, low] = this.lows;
    if (!high || !low || high.index <= this.transition || low.index <= this.transition) return;
    const up = high.type === 'HH' && low.type === 'HL';
    const down = high.type === 'LH' && low.type === 'LL';
    const overlap = Math.max(low.price, l.price) <= Math.min(high.price, h.price);
    const narrow = Math.max(h.price, high.price) - Math.min(l.price, low.price) <= this.s.range * this.atr;
    if (this.trend === 'BULLISH' || this.trend === 'BEARISH') {
      if (!up && !down && overlap && narrow) this.trend = 'SIDEWAYS';
      return;
    }
    if (up && this.broken.has(low.id) || down && this.broken.has(high.id)) return;
    this.trend = up ? 'BULLISH' : down ? 'BEARISH' : overlap && narrow ? 'SIDEWAYS' : 'NEUTRAL';
    this.protectedSwing = up ? low : down ? high : undefined;
  }

  push(bar: NiftyCandle, confirmedAt: number) {
    const { market: { tick, instrument, timeframe }, s, bars } = this;
    const { start: time, close: price } = bar;
    const index = bars.length;
    const value = this.average(bar, trueRange(bar, bars.at(-1)?.close), true).values[0];
    bars.push(bar);
    if (value === null) return;
    const atr = this.atr = Math.max(value, tick);
    const buffer = Math.max(tick, atr * s.buffer);
    const previousTrend = this.trend;
    const first = this.events.length;
    const emit = (type: Signal, direction: Direction | null, level: number, ref: string, metadata: Partial<ActionEvent> = {}) => {
      const event: ActionEvent = { id: [instrument, timeframe, time, type, ref].join(':'), type, direction,
        instrument, timeframe, time, confirmedAt, price, level, previousTrend, trend: this.trend,
        wick: direction === 'BULLISH' ? bar.low : bar.high, ...metadata };
      this.events.push(event);
      return event;
    };

    // Snapshot the eligible levels before this close confirms any new pivot.
    const high = this.highs.at(-1), low = this.lows.at(-1);
    const swing = confirmSwing(bars, true, s, tick, atr, confirmedAt, this.lastSwing, high, low)
      ?? confirmSwing(bars, false, s, tick, atr, confirmedAt, this.lastSwing, low, high);
    let reversal = false;
    if (previousTrend === 'BULLISH' || previousTrend === 'BEARISH') {
      const bullish = previousTrend === 'BULLISH';
      const guard = this.protectedSwing;
      reversal = !!guard && !this.broken.has(guard.id) && (bullish ? price < guard.price - buffer : price > guard.price + buffer);
      const target = reversal ? guard : bullish ? high : low;
      const up = bullish !== reversal;
      if (target && !this.broken.has(target.id) && (up ? price > target.price + buffer : price < target.price - buffer)) {
        const direction = up ? 'BULLISH' : 'BEARISH';
        const event = emit(`${direction}_${reversal ? 'CHOCH' : 'BOS'}`, direction, target.price, target.id,
          { swingId: target.id, startTime: target.time });
        this.broken.add(target.id);
        this.pending.push({ event, index, moved: Math.abs(price - target.price) >= s.displacement * atr });
        if (reversal) {
          this.transition = index;
          this.trend = 'NEUTRAL';
          this.protectedSwing = undefined;
        } else this.protectedSwing = bullish ? low : high;
      }
    }
    for (const point of [high, low]) {
      if (!point || this.broken.has(point.id)) continue;
      const sign = point.high ? 1 : -1;
      const distance = sign * (price - point.price);
      if (distance > buffer) this.broken.add(point.id);
      else if (s.sweeps && !this.swept.has(point.id) && distance < 0
        && sign * ((point.high ? bar.high : bar.low) - point.price) >= buffer) {
        emit(point.high ? 'BUY_SIDE_SWEEP' : 'SELL_SIDE_SWEEP', point.high ? 'BEARISH' : 'BULLISH',
          point.price, point.id, { swingId: point.id, startTime: point.time });
        this.swept.add(point.id);
      }
    }
    if (swing) {
      this.lastSwing = swing;
      this.swings.push(swing);
      const list = swing.high ? this.highs : this.lows;
      list.push(swing);
      if (list.length > 2) list.shift();
      if (!reversal) this.establish();
    }
    if (this.trend !== previousTrend) emit('TREND_CHANGED',
      this.trend === 'BULLISH' || this.trend === 'BEARISH' ? this.trend : null, this.protectedSwing?.price ?? price, this.trend);

    const zoneSignal = (type: ZoneSignal, zone: Zone, level: number) => emit(type,
      type === 'SUPPORT_TESTED' || type === 'RESISTANCE_BROKEN' ? 'BULLISH' : 'BEARISH',
      level, zone.id, { zoneId: zone.id, touches: zone.touches.length });
    this.zones.update(bar, index, atr, buffer, s, zoneSignal);
    if (swing) this.zones.add(swing, bars, atr, tick, s, zoneSignal);

    this.pending = this.pending.filter(item => {
      if (item.index === index) return true;
      const { direction, level, id } = item.event;
      const up = direction === 'BULLISH';
      const distance = (price - level) * (up ? 1 : -1);
      if (index - item.index > s.window) return false;
      if (s.extend) this.extensions.set(id, time);
      if (distance < -s.invalidation * atr) return false;
      if (item.moved && distance > 0 && (up ? bar.low <= level + s.tolerance * atr : bar.high >= level - s.tolerance * atr)) {
        emit(up ? 'BULLISH_RETEST' : 'BEARISH_RETEST', direction, level, id, { structureEventId: id });
        return false;
      }
      if (distance >= s.displacement * atr) item.moved = true;
      return true;
    });
    for (let i = first; i < this.events.length; i++) this.events[i].trend = this.trend;
  }
}

// The chart supplies immutable snapshots. Compare the committed prefix so a provider
// correction anywhere in history is distinguishable from a forming-tail update.
export class PriceActionEngine {
  state: Structure;
  private committed: NiftyCandle[] = [];
  private watermark = -Infinity;
  private openingSession?: string;
  constructor(readonly market: Market, readonly settings: Options) {
    this.state = new Structure(market, settings);
  }

  sync(input: readonly NiftyCandle[], notify?: (event: ActionEvent) => void) {
    let bars = input;
    for (let i = 1; i < input.length; i++) {
      if (input[i].start > input[i - 1].start) continue;
      bars = [...new Map(input.map(b => [b.start, b])).values()].sort((a, b) => a.start - b.start);
      break;
    }
    let count = bars.length;
    while (count && !bars[count - 1].completed) count--;
    const sessionOf = (bar: NiftyCandle) => bar.session ?? istDate.format(bar.start);
    const latest = bars.at(-1);
    if ((this.openingSession && (!latest || sessionOf(latest) !== this.openingSession))
      || count < this.committed.length || this.committed.some((b, i) => !same(b, bars[i]))) {
      this.committed = [];
      this.openingSession = undefined;
      this.state = new Structure(this.market, this.settings);
    }
    const { timeframe, cash, continuous } = this.market;
    const resetDaily = !continuous && timeframe !== '1D' && (this.settings.current || !this.settings.previous);
    for (let i = this.committed.length; i < count; i++) {
      const bar = bars[i];
      this.committed.push(bar);
      if (!bar.completed) continue;
      let end = bar.start + indexIntervals[timeframe] * 60000;
      if (!continuous && timeframe !== '1D') {
        const date = bar.session ?? istDate.format(bar.start);
        const bounds = cash?.get(date);
        if (cash) {
          end = Math.min(end, bounds?.close ?? nseCashClose(date));
          if (bar.start < (bounds?.open ?? nseCashOpen(date)) || bar.start >= end) continue;
        }
        const last = this.state.bars.at(-1);
        if (last && resetDaily && date !== sessionOf(last)) {
          this.state = this.state.startSession();
        }
      } else if (cash && timeframe === '1D') {
        const date = bar.session ?? istDate.format(bar.start);
        end = cash.get(date)?.close ?? nseCashClose(date);
      }
      const from = this.state.events.length;
      this.openingSession = undefined;
      this.state.push(bar, end);
      if (notify && this.watermark !== -Infinity && bar.start > this.watermark) {
        for (let j = from; j < this.state.events.length; j++) notify(this.state.events[j]);
      }
    }
    // An opening provisional bar can clear yesterday's display, but cannot commit a signal.
    const last = this.state.bars.at(-1);
    if (resetDaily && latest && last && !latest.completed && sessionOf(latest) !== sessionOf(last)) {
      this.state = this.state.startSession();
      this.openingSession = sessionOf(latest);
    }
    this.watermark = Math.max(this.watermark, this.committed.at(-1)?.start ?? -Infinity);
    return this.state;
  }
}
