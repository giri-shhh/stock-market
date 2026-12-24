import { describe, expect, it } from 'vitest';
import { acceptBattlePacket, mergeCandles } from './battleFeed';
import type { BattleEvent, BattleFrame, BattlePacket } from './battleFeed';

const timestamp = Date.parse('2026-11-23T09:15:04+05:30');
const hit: BattleEvent = {
  id: 'NSE_INDEX|Nifty 50/2026-11-23/1795405504', timestamp,
  side: 'BULL', move: 'HEAVY', combo: true, price: 25005.5, delta: 3.5, bulls: 3, bears: 0,
};

const frame: BattleFrame = {
  revision: 1, clock: timestamp + 1_250, session: '2026-11-23', phase: 'LIVE', connection: 'CONNECTED',
  opensAt: timestamp - 4_000, closesAt: timestamp + 60_000,
  price: 25005.5, change: 5.5, changePercent: 0.022, previousClose: 25000,
  since: null, asOf: timestamp, open: 25000, high: 25005.5, low: 25000,
  leader: 'BULLS', power: { bull: 100, bear: 0 }, bulls: 3, bears: 0, action: hit,
};
const packet: BattlePacket = { frame, events: [hit], hits: [], candles: [] };

describe('Market Wars stream state', () => {
  it('restores counts and history on reconnect without reenacting the snapshot', () => {
    const restored = acceptBattlePacket(undefined, packet, true, frame.clock, false);
    expect(restored).toMatchObject({ frame: { bulls: 3 }, events: [hit], action: null });
    const heartbeat = { ...packet, frame: { ...frame, revision: 2 }, events: [] };
    expect(acceptBattlePacket(restored, heartbeat, false, frame.clock, false)?.action).toBeNull();
  });

  it('animates only current ordered actions and bounds duplicate history', () => {
    const fresh = { ...packet, frame: { ...frame, revision: 2 } };
    const restored = acceptBattlePacket(undefined, { ...packet, frame: { ...frame, action: null }, events: [] },
      true, frame.clock, false);
    const updated = acceptBattlePacket(restored, fresh, false, frame.clock, false);
    expect(updated?.action).toBe(hit);
    expect(acceptBattlePacket(updated, packet, false, frame.clock, false)).toBe(updated);
    const again = { ...fresh, frame: { ...fresh.frame, revision: 3 } };
    expect(acceptBattlePacket(updated, again, false, frame.clock, false)?.events).toEqual([hit]);
    expect(acceptBattlePacket(restored, fresh, false, frame.clock + 5_000, false)?.action).toBeNull();
  });

  it('replaces the live minute without duplicating timestamps', () => {
    const first = { start: timestamp - 4_000, open: 25000, high: 25003, low: 25000, close: 25003 };
    const updated = { ...first, high: 25006, close: 25006 };
    const next = { ...first, start: first.start + 60_000 };
    expect(mergeCandles([first], [next, updated])).toEqual([updated, next]);
  });
});
