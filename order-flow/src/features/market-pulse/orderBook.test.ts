import { afterEach, expect, it, vi } from 'vitest';
import { createBookFeed, parseSnapshot, summarize } from './orderBook';

const now = 1_800_000_000_000;
const key = 'NSE_FO|123';
function sample(timestamp: number, quantity = 30) {
  return { key, timestamp, bids: [{ price: 101, quantity }], asks: [{ price: 102, quantity: 10 }] };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('sorts provider levels, retains all valid depth and calculates bounded imbalance without inventing a midpoint', () => {
  const levels = Array.from({ length: 7 }, (_, index) => ({ price: 95 + index, quantity: 10 }));
  const book = parseSnapshot({ ...sample(now), bids: [...levels, { price: 150, quantity: 0 }] })!;
  expect(summarize(book)).toEqual({ bids: 70, asks: 10, bid: 101, ask: 102, spread: 1, midpoint: 101.5, imbalance: 0.75 });
  expect(summarize({ ...book, asks: [] })).toMatchObject({ imbalance: 1, midpoint: undefined, spread: undefined });
  expect(summarize({ ...book, bids: [] }).imbalance).toBe(-1);
  expect(summarize({ ...book, bids: [], asks: [] }).imbalance).toBeUndefined();
  expect(parseSnapshot({ bids: [], asks: [] })).toBeUndefined();
});

it('shares the stream, batches frames, merges late history, ignores duplicates, ages and releases the last viewer', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(now);
  const streams: Stream[] = [];
  class Stream extends EventTarget {
    constructor() { super(); streams.push(this); }
    onerror = () => {};
    close = vi.fn();
    publish(timestamp: number, quantity?: number, instrument = key) {
      this.dispatchEvent(new MessageEvent('depth', { data: JSON.stringify({
        key: instrument, status: 'LIVE', book: sample(timestamp, quantity),
      }) }));
    }
  }
  vi.stubGlobal('EventSource', Stream);
  const fetch = vi.fn(async (_url: string, _init: RequestInit) => ({
    ok: true, json: async () => [sample(now - 60000), sample(now - 5000, 999)],
  }));
  vi.stubGlobal('fetch', fetch);
  const query = 'contract=NSE_FO%7C123&expiry=2027-02-01';
  const feed = createBookFeed(query, now - 60000, 15);
  const listener = vi.fn();
  const release = feed.subscribe(listener);
  const releaseSecond = createBookFeed(query, now, 60).subscribe(vi.fn());
  expect(streams).toHaveLength(1);
  const [stream] = streams;
  stream.publish(now - 1000, 44);
  stream.publish(now - 2000, 43);
  stream.publish(now, 100, 'NSE_FO|999');
  expect(listener).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(20);
  expect(listener).toHaveBeenCalledTimes(1);
  expect(feed.getSnapshot().book?.bids[0].quantity).toBe(44);
  expect([...feed.samples.values()].map(book => book.timestamp)).toEqual([now - 60000, now - 1000]);
  stream.publish(now - 1000, 44);
  await vi.advanceTimersByTimeAsync(20);
  expect(listener).toHaveBeenCalledTimes(1);
  stream.onerror();
  await vi.advanceTimersByTimeAsync(20);
  expect(feed.getSnapshot().status).toBe('Disconnected');
  stream.publish(now);
  await vi.advanceTimersByTimeAsync(20);
  expect(feed.getSnapshot().status).toBe('Live');
  await vi.advanceTimersByTimeAsync(16000);
  expect(feed.getSnapshot().status).toBe('Stale');
  releaseSecond();
  expect(stream.close).not.toHaveBeenCalled();
  stream.publish(now + 16000);
  release();
  expect(stream.close).toHaveBeenCalledOnce();
  expect(fetch.mock.calls[0][1].signal?.aborted).toBe(true);
  expect(vi.getTimerCount()).toBe(0);
});

it('keeps a closed-market REST book out of the recorded depth and closes the subscription', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(now);
  const closed = vi.fn();
  vi.stubGlobal('EventSource', class extends EventTarget {
    close = closed;
    constructor() {
      super();
      queueMicrotask(() => this.dispatchEvent(new MessageEvent('snapshot', { data: JSON.stringify({
        key: 'NSE_EQ|TEST', status: 'CLOSED', book: null,
      }) })));
    }
  });
  vi.stubGlobal('fetch', vi.fn(async (path: string) => ({
    ok: true, json: async () => path.endsWith('/depth') ? sample(now) : [],
  })));
  const feed = createBookFeed('stock=nse-test', now - 60000, 15);
  const release = feed.subscribe(vi.fn());
  await vi.advanceTimersByTimeAsync(30);
  expect(feed.getSnapshot()).toMatchObject({ status: 'Market closed', book: { timestamp: now } });
  expect(feed.samples.size).toBe(0);
  release();
  expect(closed).toHaveBeenCalledOnce();
});

it('leaves unsupported instruments offline', () => {
  const feed = createBookFeed(undefined, 0, 60);
  const release = feed.subscribe(vi.fn());
  expect(feed.getSnapshot().status).toBe('Unsupported');
  expect(feed.samples.size).toBe(0);
  release();
});
