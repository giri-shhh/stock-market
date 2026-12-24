import { expect, it, vi } from 'vitest';
import { PriceActionEngine, type Market } from './engine';
import { priceActionSettings } from './settings';
import type { NiftyCandle } from '../niftyCandles';
import { Zones } from './zones';

const market: Market = { instrument: 'index', timeframe: '5m', tick: 0.01 };
const settings = priceActionSettings({ left: 1, right: 1, period: 1, separation: 1, distance: 0, sweeps: true, range: 1 });
const first = Date.parse('2026-12-01T09:15:00+05:30');
function candles(prices: number[]): NiftyCandle[] {
  return prices.map((close, i) => ({ start: first + i * 300000, high: close + 0.1, low: close - 0.1, open: close, close, completed: true }));
}
const sequence = [10, 14, 11, 16, 13, 15, 17, 18, 16.2, 17, 12, 11, 13, 10, 12, 9];
const engine = () => new PriceActionEngine(market, settings);

it('waits for Wilder warm-up and all right bars, retains baselines and resolves plateaus to their first bar', () => {
  const calc = new PriceActionEngine(market, { ...settings, period: 3, right: 2 });
  const bars = candles([11, 13, 13, 10, 11, 13.01, 12, 10, 11, 12]);
  expect(calc.sync(bars.slice(0, 2)).atr).toBe(0);
  expect(calc.sync([...bars.slice(0, 3), { ...bars[3], completed: false }]).swings).toEqual([]);
  const state = calc.sync(bars);
  expect(state.swings.map(s => s.type)).toEqual([undefined, undefined, 'EQH', 'EQL']);
  expect(state.swings[0]).toMatchObject({ time: bars[1].start, confirmedAt: bars[4].start });
});

it.each([1, -1])('confirms continuation, retest, reversal and a new trend for direction %i', sign => {
  const bars = candles(sequence.map(n => 50 + sign * n));
  const calc = engine();
  const up = sign > 0 ? 'BULLISH' : 'BEARISH', down = sign > 0 ? 'BEARISH' : 'BULLISH';
  const start = calc.sync(bars.slice(0, 6));
  expect(start.trend).toBe(up);
  expect(start.swings.map(s => s.type).slice(2)).toEqual(sign > 0 ? ['HH', 'HL'] : ['LL', 'LH']);
  const state = calc.sync(bars.slice(0, 11));
  const breaks = state.events.filter(e => e.type.endsWith('BOS'));
  expect(breaks).toHaveLength(1);
  expect(breaks[0]).toMatchObject({ type: up + '_BOS', time: bars[6].start, startTime: bars[3].start });
  expect(state.events.filter(e => e.type.endsWith('RETEST'))).toMatchObject([
    { type: up + '_RETEST', time: bars[8].start, structureEventId: breaks[0].id },
  ]);
  expect(state.events.find(e => e.type.endsWith('CHOCH'))).toMatchObject({
    type: down + '_CHOCH', time: bars[10].start, startTime: bars[4].start, previousTrend: up, trend: 'NEUTRAL',
  });
  expect(state.trend).toBe('NEUTRAL');
  expect(calc.sync(bars).trend).toBe(down);
});

it.each([1, -1])('rejects wick-only breaks, detects sweeps and invalidates failed retests %i', sign => {
  const bars = candles([...sequence.slice(0, 6), 15.5, 18, 15, 16.2].map(n => 50 + sign * n));
  if (sign > 0) bars[6].high = 67;
  else bars[6].low = 33;
  const events = engine().sync(bars).events;
  expect(events.find(e => e.type.endsWith('SWEEP'))).toMatchObject({
    type: sign > 0 ? 'BUY_SIDE_SWEEP' : 'SELL_SIDE_SWEEP', time: bars[6].start,
  });
  expect(events.filter(e => e.type.endsWith('BOS')).map(e => e.time)).toEqual([bars[7].start]);
  expect(events.some(e => e.type.endsWith('RETEST'))).toBe(false);
});

it('recognizes repeated overlapping ranges and suppresses small swings', () => {
  const bars = candles([10, 12, 10, 12, 10, 12]);
  expect(new PriceActionEngine(market, { ...settings, range: 4 }).sync(bars).trend).toBe('SIDEWAYS');
  expect(new PriceActionEngine(market, { ...settings, distance: 5 }).sync(bars).swings).toHaveLength(0);
});

it('keeps immutable event prefixes across ticks, replay, duplicates, reconnects, corrections and backfill', () => {
  const bars = candles(sequence);
  const live = engine(), notify = vi.fn();
  for (let i = 0; i < bars.length; i++) {
    const history = bars.slice(0, i + 1);
    const before = structuredClone(live.state.events);
    live.sync([...history.slice(0, -1), { ...bars[i], completed: false }], notify);
    expect(live.state.events).toEqual(before);
    live.sync(history, notify);
    live.sync(history, notify);
    expect(live.state.events.slice(0, before.length)).toEqual(before);
    expect(live.state.events).toEqual(engine().sync(history).events);
  }
  const count = live.state.events.length;
  expect(notify).toHaveBeenCalledTimes(count);
  live.sync(bars.slice(3), notify);
  live.sync([...bars].reverse().concat(bars), notify);
  expect(notify).toHaveBeenCalledTimes(count);
  expect(live.state.events).toEqual(engine().sync(bars).events);
  const correction = candles(sequence.map((n, i) => i === 3 ? 23 : n));
  expect(live.sync(correction, notify).events).toEqual(engine().sync(correction).events);
  expect(notify).toHaveBeenCalledTimes(count);
});

it('respects exchange bounds and opening gaps while continuous markets retain structure', () => {
  const bars = candles(sequence);
  const next = { ...bars[0], start: first + 86400000, high: 51, close: 50, open: 50, low: 49 };
  const input = [{ ...bars[0], start: first - 300000 }, ...bars, next];
  const cash = new Map();
  const local = new PriceActionEngine({ ...market, cash }, { ...settings, current: true });
  expect(local.sync(input).bars).toEqual([next]);
  const full = new PriceActionEngine({ ...market, cash }, settings).sync(input);
  expect(full.bars.length).toBe(bars.length + 1);
  expect(full.atr).toBe(42);
  const crypto = new PriceActionEngine({ ...market, continuous: true }, { ...settings, current: true });
  expect(crypto.sync(input).bars).toEqual(input);
});

it.each([true, false])('clusters independent touches, breaks and reverses zone role, high=%s', high => {
  const zones = new Zones(), emit = vi.fn();
  const sign = high ? 1 : -1;
  const bars = candles(Array(20).fill(10));
  const touch = (index: number, price: number) => zones.add({ high, price, index, id: String(index),
    time: bars[index].start, confirmedAt: bars[index + 1].start }, bars.slice(0, index + 2), 1, 0.01, settings, emit);
  touch(0, 10);
  touch(2, 10);
  expect(zones.visible(10, 1, settings)).toHaveLength(0);
  touch(5, 10.05);
  expect(zones.visible(10, 1, settings)).toMatchObject([{ status: 'ACTIVE', role: high ? 'RESISTANCE' : 'SUPPORT' }]);
  const update = (index: number, distance: number) => zones.update({ ...bars[index], close: 10 + sign * distance },
    index, 1, 0.05, settings, emit);
  update(7, 1);
  expect(zones.items[0].status).toBe('BROKEN');
  update(8, 0.4);
  expect(zones.items[0]).toMatchObject({ role: high ? 'SUPPORT' : 'RESISTANCE', status: 'RETESTED', retests: 1 });
  update(9, -1);
  update(10, 1);
  expect(zones.items[0].status).toBe('INVALIDATED');
});

it('merges bridged clusters without counting a touch twice', () => {
  const zones = new Zones(), bars = candles(Array(14).fill(10));
  for (const [index, price] of [[0, 10], [5, 10.4], [10, 10.2]]) {
    zones.add({ high: false, price, index, id: String(index), time: index, confirmedAt: index + 1 },
      bars.slice(0, index + 2), 1, 0.01, settings, vi.fn());
  }
  expect(zones.items).toHaveLength(1);
  expect(zones.items[0].touches).toHaveLength(3);
});

it('uses the prior guard on the reversal close and publishes events in the same deterministic order', () => {
  const bars = candles(sequence.slice(0, 11));
  const state = engine().sync(bars);
  const events = state.events.filter(event => event.time === bars[10].start);
  expect(events.map(e => e.type)).toEqual(['BEARISH_CHOCH', 'TREND_CHANGED']);
  expect(events.every(e => e.trend === 'NEUTRAL' && e.previousTrend === 'BULLISH')).toBe(true);
  expect(new Set(state.events.map(e => e.id)).size).toBe(state.events.length);
});

it('expires pending retests, waits for displacement and stops the optional extension', () => {
  const bars = candles(sequence.slice(0, 10));
  for (const config of [{ window: 1 }, { displacement: 10 }]) {
    const state = new PriceActionEngine(market, { ...settings, extend: true, ...config }).sync(bars);
    expect(state.events.some(e => e.structureEventId)).toBe(false);
    const bos = state.events.find(e => e.type === 'BULLISH_BOS')!;
    expect(state.extensions.get(bos.id)).toBe(bars[config.window ? 7 : 9].start);
  }
});

it('clears current-session annotations at the opening tick and honors early exchange closes', () => {
  const bars = candles(sequence);
  const cash = new Map([['2026-12-01', { date: '2026-12-01', open: first, close: bars[6].start + 60000 }]]);
  const calc = new PriceActionEngine({ ...market, cash }, { ...settings, current: true });
  expect(calc.sync(bars).events.find(e => e.type === 'BULLISH_BOS')?.confirmedAt).toBe(bars[6].start + 60000);
  const next = { ...bars[0], start: first + 86400000 };
  const tick = [...bars, { ...next, completed: false }];
  expect(calc.sync(tick).swings).toEqual([]);
  expect(calc.sync(tick).events).toEqual([]);
  expect(calc.sync([...bars, next]).bars).toEqual([next]);
});

it('validates numeric bounds and does not leak edits between engines', () => {
  const options = priceActionSettings({ period: Infinity, lookback: -1, width: 1.2, up: 'bad' });
  expect(options).toEqual(priceActionSettings());
  const a = engine();
  const b = new PriceActionEngine({ ...market, instrument: 'other', timeframe: '1m' }, settings);
  const bars = candles(sequence);
  a.sync(bars);
  expect(b.state.swings).toEqual([]);
  b.sync(bars);
  expect(b.state.events.every(e => e.instrument === 'other' && e.timeframe === '1m')).toBe(true);
  expect(b.state.events[0].id).not.toBe(a.state.events[0].id);
  a.sync([]);
  expect(a.state.swings).toEqual([]);
  expect(b.state.swings.length).toBeGreaterThan(0);
});
