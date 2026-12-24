import type { NiftyCandle } from '../niftyCandles';
import type { Options } from './settings';
import type { Swing } from './swings';

type Role = 'SUPPORT' | 'RESISTANCE';
type Touch = { index: number; time: number; price: number; score: number };
export interface Zone {
  id: string;
  role: Role;
  lower: number;
  upper: number;
  status: 'CANDIDATE' | 'ACTIVE' | 'BROKEN' | 'RETESTED' | 'INVALIDATED';
  confirmedAt?: number;
  start: number;
  last: number;
  padding: number;
  broken?: number;
  moved?: boolean;
  touches: Touch[];
  retests: number;
  strength: number;
}
export type ZoneSignal = `${Role}_TESTED` | `${Role}_BROKEN`;
const active = (z: Zone) => z.status === 'ACTIVE' || z.status === 'RETESTED';
const level = (z: Zone) => z.role === 'SUPPORT' ? z.lower : z.upper;

export class Zones {
  items: Zone[] = [];
  private averageVolume = 0;

  // Run before accepting newly confirmed pivots. A touch cannot retroactively break a zone.
  update(bar: NiftyCandle, index: number, atr: number, buffer: number, s: Options,
    emit: (type: ZoneSignal, zone: Zone, level: number) => void) {
    if (bar.volume && bar.volume > 0) this.averageVolume += (bar.volume - this.averageVolume) / (this.averageVolume ? 20 : 1);
    this.items = this.items.filter(z => z.status !== 'INVALIDATED' && index - z.last < s.lookback);
    let flipped = false;
    for (const z of this.items) {
      if (z.touches.length && index - z.touches[0].index >= s.lookback) {
        z.touches = z.touches.filter(t => index - t.index < s.lookback);
        if (!z.retests && z.touches.length < s.touches) z.status = 'CANDIDATE';
        if (z.touches.length && !z.retests) {
          z.lower = Math.min(...z.touches.map(t => t.price)) - z.padding;
          z.upper = Math.max(...z.touches.map(t => t.price)) + z.padding;
        }
      }
      const up = z.role === 'RESISTANCE';
      const sign = up ? 1 : -1;
      const distance = sign * (bar.close - level(z));
      if (z.status === 'BROKEN') {
        if (index - z.broken! > s.window || distance < -s.invalidation * atr) z.status = 'INVALIDATED';
        else if (z.moved && distance > 0 && (up ? bar.low <= z.upper + s.tolerance * atr : bar.high >= z.lower - s.tolerance * atr)) {
          flipped = true;
          z.role = up ? 'SUPPORT' : 'RESISTANCE';
          z.status = 'RETESTED';
          z.start = bar.start;
          z.last = index;
          z.retests++;
          emit(`${z.role}_TESTED`, z, level(z));
        } else if (distance >= s.displacement * atr) z.moved = true;
      } else if (distance > buffer) {
        if (active(z)) {
          z.status = 'BROKEN';
          z.broken = index;
          z.moved = distance >= s.displacement * atr;
          emit(`${z.role}_BROKEN`, z, level(z));
        } else z.status = 'INVALIDATED';
      }
      z.strength = z.touches.reduce((sum, t) => sum + t.score, 0) + 2 * z.retests + 1 - (index - z.last) / s.lookback;
    }
    if (flipped) this.mergeOverlaps(s);
  }

  private mergeOverlaps(s: Options) {
    for (const role of ['SUPPORT', 'RESISTANCE'] as const) {
      const sorted = this.items.filter(z => active(z) && z.role === role).sort((a, b) => a.lower - b.lower);
      let previous: Zone | undefined;
      for (const z of sorted) {
        if (previous && previous.upper >= z.lower) this.combine(previous, [z], s);
        else previous = z;
      }
    }
  }

  add(point: Swing, bars: readonly NiftyCandle[], atr: number, tick: number, s: Options,
    emit: (type: ZoneSignal, zone: Zone, level: number) => void) {
    const bar = bars[point.index];
    const role = point.high ? 'RESISTANCE' : 'SUPPORT';
    const pad = Math.max(tick / 2, s.padding * atr);
    const rejection = Math.abs(point.price - bar.close) / atr;
    const volume = s.volume && bar.volume && this.averageVolume ? Math.min(2, bar.volume / this.averageVolume) : 0;
    const touch = { index: point.index, time: point.time, price: point.price, score: 1 + Math.min(2, rejection) + volume / 2 };
    if (bars.length - 1 - point.index >= s.lookback) return;
    const nearby = this.items.filter(z => z.role === role && (active(z) || z.status === 'CANDIDATE')
      && point.price >= z.lower - Math.max(pad, s.cluster * atr - z.padding)
      && point.price <= z.upper + Math.max(pad, s.cluster * atr - z.padding));
    const z: Zone = nearby[0] ?? { id: point.id, role, padding: pad, status: 'CANDIDATE', lower: point.price - pad,
      upper: point.price + pad, start: point.time, last: point.index, touches: [], strength: 0, retests: 0 };
    if (nearby.some(item => point.index - item.last < s.independent)) return;
    if (!nearby.length) this.items.push(z);
    z.touches.push(touch);
    z.last = point.index;
    this.combine(z, nearby.slice(1), s);
    z.padding = pad;
    z.lower = Math.min(...z.touches.map(t => t.price)) - pad;
    z.upper = Math.max(...z.touches.map(t => t.price)) + pad;
    if (!active(z) && z.touches.length >= s.touches) {
      z.status = 'ACTIVE';
      z.start = bars.at(-1)!.start;
      z.confirmedAt = point.confirmedAt;
    }
    if (active(z)) {
      emit(`${role}_TESTED`, z, level(z));
      this.mergeOverlaps(s);
    }
  }

  private combine(z: Zone, others: Zone[], s: Options) {
    for (const other of others) {
      z.touches.push(...other.touches);
      z.lower = Math.min(z.lower, other.lower);
      z.upper = Math.max(z.upper, other.upper);
      z.last = Math.max(z.last, other.last);
      z.retests += other.retests;
      if (active(other)) {
        if (z.status !== 'RETESTED') z.status = other.status;
        z.start = Math.max(z.start, other.start);
        z.confirmedAt = Math.max(z.confirmedAt ?? 0, other.confirmedAt ?? 0);
      }
      this.items.splice(this.items.indexOf(other), 1);
    }
    let last = -Infinity;
    z.touches = z.touches.sort((a, b) => a.index - b.index).filter(t => {
      if (z.last - t.index >= s.lookback || t.index - last < s.independent) return false;
      last = t.index;
      return true;
    });
    z.strength = z.touches.reduce((sum, t) => sum + t.score, 1 + 2 * z.retests);
  }

  visible(close: number, atr: number, s: Options) {
    const result: Zone[] = [];
    for (const role of ['SUPPORT', 'RESISTANCE'] as const) {
      if (role === 'SUPPORT' ? !s.support : !s.resistance) continue;
      const score = (z: Zone) => z.strength / (1 + Math.abs(level(z) - close) / atr);
      const sorted = this.items.filter(z => active(z) && z.role === role).sort((a, b) => score(b) - score(a));
      let count = 0;
      for (const z of sorted) {
        if (result.some(item => item.role === role && item.upper >= z.lower && item.lower <= z.upper)) continue;
        result.push(z);
        if (++count >= s.zones) break;
      }
    }
    return result;
  }
}
