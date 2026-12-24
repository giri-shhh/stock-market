import { useEffect, useState } from 'react';
import { object, subscribeSpot } from '@/features/market-pulse/spotMarketTransport';

export type Side = 'BULL' | 'BEAR';
export type Phase = 'LOADING' | 'PRE_OPEN' | 'LIVE' | 'PAUSED' | 'AWAITING_CLOSE' | 'CLOSED' | 'HOLIDAY';

export interface BattleEvent {
  id: string;
  timestamp: number;
  price: number | null;
  delta: number | null;
  side: Side | 'NONE';
  move: 'JAB' | 'STRIKE' | 'HEAVY' | 'GUARD' | 'IDLE';
  combo: boolean;
  bulls: number;
  bears: number;
}

export interface BattleHit {
  minute: number;
  side: Side;
  count: number;
  combo: boolean;
}

export interface BattleCandle {
  start: number;
  open: number;
  high: number;
  low: number;
  close: number;
}

export interface BattleFrame {
  revision: number;
  session: string;
  phase: Phase;
  connection: string;
  clock: number;
  opensAt: number;
  closesAt: number;
  since: number | null;
  asOf: number | null;
  price: number | null;
  previousClose: number | null;
  change: number | null;
  changePercent: number | null;
  open: number | null;
  high: number | null;
  low: number | null;
  leader: 'BULLS' | 'BEARS' | 'TIED' | null;
  power: { bull: number; bear: number } | null;
  bulls: number | null;
  bears: number | null;
  action: BattleEvent | null;
}

export interface BattlePacket {
  frame: BattleFrame;
  events: BattleEvent[];
  hits: BattleHit[];
  candles: BattleCandle[];
}
export interface BattleState extends BattlePacket {
  action: BattleEvent | null;
}

const phases: Phase[] = ['LOADING', 'PRE_OPEN', 'LIVE', 'PAUSED', 'AWAITING_CLOSE', 'CLOSED', 'HOLIDAY'];
const endpoint = '/api/v1/market/market-wars/stream';
const minute = 60_000;
const currentEventMs = 1_600;

function parsePacket(data: unknown): BattlePacket | null {
  const packet = object(data);
  const frame = object(packet.frame);
  if (!Number.isSafeInteger(frame.revision) || typeof frame.session !== 'string' || typeof frame.clock !== 'number'
    || !phases.includes(frame.phase as Phase) || !Array.isArray(packet.events)
    || !Array.isArray(packet.hits) || !Array.isArray(packet.candles)) return null;
  return { frame: frame as unknown as BattleFrame, events: packet.events, hits: packet.hits, candles: packet.candles };
}

export function mergeCandles(previous: BattleCandle[], next: BattleCandle[]) {
  if (!next.length) return previous;
  const byStart = new Map(previous.map((bar) => [bar.start, bar]));
  for (const bar of next) byStart.set(bar.start, bar);
  return [...byStart.values()].sort((a, b) => a.start - b.start);
}

export function acceptBattlePacket(previous: BattleState | undefined, packet: BattlePacket, snapshot: boolean,
  now: number, replay: boolean): BattleState | undefined {
  const { frame } = packet;
  if (!snapshot && (!previous || frame.revision <= previous.frame.revision)) return previous;
  if (snapshot || !previous) return { ...packet, action: null };

  const sameSession = previous.frame.session === frame.session;
  let events = sameSession ? previous.events : [];
  if (packet.events.length) {
    const byId = new Map(events.map((event) => [event.id, event]));
    for (const event of packet.events) byId.set(event.id, event);
    events = [...byId.values()].slice(-60);
  }
  let hits = sameSession ? previous.hits : [];
  if (packet.hits.length) {
    const byMinute = new Map(hits.map((hit) => [hit.minute + hit.side, hit]));
    for (const hit of packet.hits) byMinute.set(hit.minute + hit.side, hit);
    hits = [...byMinute.values()];
  }
  // A heartbeat can carry the last pose. Only a new, current observation starts a movement.
  const candidate = frame.action;
  const action = candidate && frame.phase === 'LIVE'
    && (replay ? frame.clock : now) - candidate.timestamp <= currentEventMs
    && frame.clock - candidate.timestamp <= currentEventMs
    && (candidate.id !== previous.frame.action?.id || previous.action?.id === candidate.id)
    ? candidate : null;
  return {
    frame, events, hits, action,
    candles: mergeCandles(sameSession ? previous.candles : [], packet.candles),
  };
}

export function useBattleFeed(replayStart: number | null) {
  const [battle, setBattle] = useState<BattleState>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const replay = replayStart !== null;
    const accept = (data: unknown, snapshot: boolean) => {
      const packet = parsePacket(data);
      if (!packet) return;
      setFailed(false);
      const now = Date.now();
      setBattle((previous) => acceptBattlePacket(previous, packet, snapshot, now, replay));
    };
    return subscribeSpot(replay ? endpoint + '?replayStart=' + replayStart : endpoint, {
      snapshot: (data) => accept(data, true),
      battle: (data) => accept(data, false),
    }, () => setFailed(true));
  }, [replayStart]);
  return { battle, failed };
}

export const timestampToMinute = (time: number) => Math.floor(time / minute) * minute;
const istClock = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
});
const istMinute = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
const points = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const secondLabel = (time: number) => istClock.format(time);
export const minuteLabel = (time: number) => istMinute.format(time);
export const priceLabel = (value: number | null | undefined) => value == null ? '—' : points.format(value);
export const signedPoints = (value: number) => (value < 0 ? '−' : value > 0 ? '+' : '') + points.format(Math.abs(value));

export function moveLabel(event: BattleEvent) {
  if (event.side === 'NONE') return event.move === 'IDLE' ? 'Idle stance' : 'Guard';
  const name = event.side === 'BULL' ? 'Bull' : 'Bear';
  const move = event.move === 'HEAVY' ? 'heavy strike' : event.move === 'STRIKE' ? 'strike' : 'jab';
  return name + ' ' + move + (event.combo ? ' · Combo' : '');
}
