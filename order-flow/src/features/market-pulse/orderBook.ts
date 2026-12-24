import { getSpotJson, object, SpotHttpError, subscribeSpot } from './spotMarketTransport';
import { parseBook } from './stockDataService';
import { isFreshQuote } from './quoteFreshness';

export type Book = ReturnType<typeof parseBook>;
export type Level = Book['bids'][number];
export const bidColor = '#00ed68';
export const askColor = '#ff545b';
const base = '/api/v1/market/upstox/order-book';

export function summarize(book: Book) {
  const total = (levels: Level[]) => levels.reduce((sum, level) => sum + level.quantity, 0);
  const bids = total(book.bids), asks = total(book.asks);
  const bid = book.bids[0]?.price, ask = book.asks[0]?.price;
  return { bids, asks, bid, ask,
    spread: bid && ask ? ask - bid : undefined,
    midpoint: bid && ask ? (ask + bid) / 2 : undefined,
    imbalance: bids + asks ? (bids - asks) / (bids + asks) : undefined };
}

export function parseSnapshot(data: unknown) {
  const row = object(data);
  if (!Array.isArray(row.bids) || !Array.isArray(row.asks)) return;
  try { return parseBook(row, Infinity); } catch { return; }
}

const states = {
  LIVE: 'Live', CLOSED: 'Market closed', STALE: 'Stale', SNAPSHOT: 'Snapshot',
  RECONNECTING: 'Disconnected', UNAVAILABLE: 'Unavailable',
} as const;
type Status = typeof states[keyof typeof states] | 'Loading' | 'Unsupported' | 'Empty';
interface View { status: Status; book?: Book; historyFailed?: boolean }

type Receiver = (data?: unknown) => void;
const streams = new Map<string, { listeners: Set<Receiver>; close: () => void; latest?: unknown }>();

// The same instrument may be in several chart slots at different resolutions.
function listen(query: string, receive: Receiver) {
  let stream = streams.get(query);
  if (!stream) {
    const publish = (data?: unknown) => {
      stream!.latest = data;
      stream!.listeners.forEach(listener => listener(data));
    };
    stream = { listeners: new Set(), close: subscribeSpot(`${base}/stream?${query}`,
      { snapshot: publish, depth: publish }, () => publish()) };
    streams.set(query, stream);
  }
  stream.listeners.add(receive);
  if (stream.latest) receive(stream.latest);
  return () => {
    stream.listeners.delete(receive);
    if (!stream.listeners.size) {
      streams.delete(query);
      stream.close();
    }
  };
}

export function createBookFeed(query: string | undefined, from: number, seconds: number) {
  const samples = new Map<number, Book>();
  const listeners = new Set<() => void>();
  let view: View = { status: query ? 'Loading' : 'Unsupported' };
  let stop: (() => void) | undefined;
  function start(query: string) {
    const lifetime = new AbortController();
    let frame = 0;
    let latest = view.book;
    let status = view.status;
    let historyFailed = false;
    let ordered = true;
    let lastBucket = Math.max(-1, ...samples.keys());
    let lastMessage = Date.now();

    function insert(book: Book) {
      const bucket = Math.floor(book.timestamp / (seconds * 1000));
      const previous = samples.get(bucket);
      if (previous && previous.timestamp >= book.timestamp) return;
      if (!previous && bucket < lastBucket) ordered = false;
      lastBucket = Math.max(lastBucket, bucket);
      samples.set(bucket, book);
    }

    function schedule() {
      if (frame || lifetime.signal.aborted) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        if (!ordered) {
          const sorted = [...samples].sort(([a], [b]) => a - b);
          samples.clear();
          sorted.forEach(([key, value]) => samples.set(key, value));
          ordered = true;
        }
        while (samples.size > 6000) samples.delete(samples.keys().next().value!);
        const recorded = samples.get(lastBucket);
        const book = latest ?? (status === 'Market closed' ? recorded : undefined);
        view = { status, book, historyFailed };
        listeners.forEach(listener => listener());
      });
    }

    const params = new URLSearchParams(query);
    const expected = params.get('contract');
    const stock = params.get('stock');
    const index = params.get('index');
    const expiry = params.get('expiry');
    let requested = false;
    function snapshot() {
      if (requested || latest) return;
      const path = stock && !expected ? `stocks/${encodeURIComponent(stock)}/depth`
        : index && expected && expiry ? `indices/${encodeURIComponent(index)}/depth?${new URLSearchParams({ contract: expected, expiry })}`
        : undefined;
      if (!path) return;
      requested = true;
      void getSpotJson('/api/v1/market/upstox/' + path, lifetime.signal).then(data => {
        if (lifetime.signal.aborted || latest || (expected && object(data).key !== expected)) return;
        const book = parseSnapshot(data);
        if (!book) return;
        latest = book;
        schedule();
      }).catch(() => { /* Keep the stream status and any recorded history. */ });
    }
    const unsubscribe = listen(query, data => {
      if (lifetime.signal.aborted || status === 'Unsupported') return;
      lastMessage = Date.now();
      if (data === undefined) {
        status = 'Disconnected';
        schedule();
        return;
      }
      const row = object(data);
      if (typeof row.key !== 'string' || (expected && row.key !== expected)
        || typeof row.status !== 'string' || !Object.hasOwn(states, row.status)) return;
      let next: Status = states[row.status as keyof typeof states];
      if (row.book != null) {
        if (object(row.book).key !== row.key) return;
        const book = parseSnapshot(row.book);
        if (!book || book.timestamp < (latest?.timestamp ?? 0)) return;
        if (next === 'Live' && !isFreshQuote(book.timestamp, Date.now(), 15_000, 20_000)) next = 'Stale';
        if (next === 'Live' && !book.bids.length && !book.asks.length) next = 'Empty';
        if (book.timestamp === latest?.timestamp && next === status) return;
        latest = book;
        if (next === 'Live' || next === 'Empty') insert(book);
      } else if (next === 'Snapshot') next = latest ? 'Snapshot' : 'Loading';
      else if (next === 'Market closed' || next === 'Unavailable') snapshot();
      status = next;
      schedule();
    });
    const check = window.setInterval(() => {
      if (status !== 'Disconnected' && status !== 'Unsupported' && Date.now() - lastMessage > 35_000) {
        status = 'Disconnected';
        schedule();
      } else if (latest && ['Live', 'Empty', 'Snapshot'].includes(status) && Date.now() - latest.timestamp >= 15_000) {
        status = 'Stale';
        schedule();
      }
    }, 1000);

    const url = `${base}/history?${query}&from=${from}&through=${Date.now()}&seconds=${seconds}`;
    void getSpotJson(url, lifetime.signal).then(data => {
      if (lifetime.signal.aborted || !Array.isArray(data)) return;
      for (const row of data) {
        const book = parseSnapshot(row);
        if (book && book.timestamp >= from && book.timestamp <= Date.now()) insert(book);
      }
      schedule();
    }).catch(error => {
      if (lifetime.signal.aborted) return;
      if (error instanceof SpotHttpError && error.status === 404 && !latest) status = 'Unsupported';
      else historyFailed = true;
      schedule();
    });
    return () => {
      lifetime.abort();
      unsubscribe();
      window.clearInterval(check);
      cancelAnimationFrame(frame);
    };
  }

  return {
    samples,
    getSnapshot: () => view,
    subscribe(listener: () => void) {
      listeners.add(listener);
      if (!stop && query) stop = start(query);
      return () => {
        listeners.delete(listener);
        if (!listeners.size) {
          stop?.();
          stop = undefined;
        }
      };
    },
  };
}

export type BookFeed = ReturnType<typeof createBookFeed>;
