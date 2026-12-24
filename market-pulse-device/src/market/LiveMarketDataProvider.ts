import { config } from '../config';
import { api, SessionRequired } from './DeviceMarketApiClient';
import { stream } from './DeviceMarketStreamClient';
import { marketCache, type Entry } from './MarketDataCacheService';
import { downsample, mergePoints, order, parseQuote, placeholder, sameSession, summarize } from './liveData';
import type { MarketConnectionStatus, MarketDataProvider, MarketInstrument, Point } from './types';

export interface Diagnostics {
  backend: 'CONNECTING' | 'CONNECTED' | 'RECONNECTING' | 'OFFLINE' | 'LOCKED';
  provider: string;
  lastHeartbeat: number;
  messages: number;
  retries: number;
  latency?: number;
}

export const initialHealth: Diagnostics = {
  backend: 'CONNECTING', provider: 'UNKNOWN', lastHeartbeat: 0, messages: 0, retries: 0,
};

export function retryDelay(attempt: number, random = Math.random()) {
  return Math.min(config.retryMs, Math.round(1000 * 2 ** Math.min(5, attempt) * (0.8 + random * 0.4)));
}

interface Frame {
  epoch: string; sequence: number; serverTime: string; providerStatus: string; instruments: unknown[];
}

export class LiveMarketDataProvider implements MarketDataProvider {
  private rows = new Map<string, Entry>();
  private listeners = new Set<(quote: MarketInstrument) => void>();
  private running = false;
  private offline = false;
  private dirty = false;
  private health = { ...initialHealth };
  private epoch = '';
  private sequence = -1;
  private watermark?: { epoch: string; sequence: number };
  private attempt = 0;
  private started = 0;
  private offset = 0;
  private locked = false;
  private untilHistory = 0;
  private fullHistoryAt = 0;
  private request?: AbortController;
  private historyRequest?: AbortSignal;
  private timer?: number;
  private retry?: number;
  private persist?: number;

  constructor(private report: (status: MarketConnectionStatus, health: Diagnostics) => void) {
    for (const entry of marketCache.load()) this.rows.set(entry.quote.symbol, entry);
  }

  async getSnapshot() { return this.quotes(); }

  private quotes() { return [...this.rows.values()].map(entry => entry.quote); }

  subscribe(listener: (quote: MarketInstrument) => void) {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  async connect() {
    if (this.running) return;
    this.running = true;
    for (const quote of this.quotes()) this.listeners.forEach(listener => listener(quote));
    window.addEventListener('online', this.network);
    window.addEventListener('offline', this.network);
    this.timer = window.setInterval(this.check, 1000);
    this.persist = window.setInterval(() => {
      if (this.dirty) marketCache.save([...this.rows.values()]);
      this.dirty = false;
    }, config.cacheMs);
    // StrictMode disposes the first mount before it can start network work.
    await Promise.resolve();
    if (this.running) this.network();
  }

  disconnect() {
    this.running = false;
    this.cancel();
    window.clearInterval(this.timer);
    window.clearInterval(this.persist);
    window.removeEventListener('online', this.network);
    window.removeEventListener('offline', this.network);
  }

  setOffline(offline: boolean) {
    if (offline === this.offline) return;
    this.offline = offline;
    if (this.running) this.network();
  }

  private cancel() {
    window.clearTimeout(this.retry);
    this.retry = undefined;
    this.request?.abort();
    this.request = undefined;
    this.historyRequest = undefined;
    this.historyController?.abort();
    window.clearTimeout(this.selectionTimer);
  }

  private network = () => {
    if (!this.running) return;
    if (this.offline || !navigator.onLine) {
      this.cancel();
      this.markCached();
      this.update('OFFLINE');
    } else if (this.locked) {
      this.update('LOCKED');
    } else if (!this.request) {
      this.open();
    }
  };

  private open() {
    this.cancel();
    const { signal } = this.request = new AbortController();
    this.started = Date.now();
    if (this.epoch) this.watermark = { epoch: this.epoch, sequence: this.sequence };
    this.epoch = '';
    this.sequence = -1;
    this.untilHistory = 0;
    this.update(this.health.messages || this.attempt ? 'RECONNECTING' : 'CONNECTING');
    void stream(signal, (event, frame) => {
      if (signal.aborted) return;
      if (event === 'ERROR') throw new Error('Stream error');
      this.accept(frame as Frame, true);
    }).then(() => this.fail(signal), error => this.fail(signal, error));
    void this.refresh();
  }

  private fail(signal: AbortSignal, error?: unknown) {
    if (signal.aborted || !this.running) return;
    this.cancel();
    this.markCached();
    if (error instanceof SessionRequired) {
      this.locked = true;
      this.update('LOCKED');
      return;
    }
    this.update('RECONNECTING');
    this.retry = window.setTimeout(() => {
      this.health.retries++;
      this.network();
    }, retryDelay(this.attempt++));
  }

  async unlock(pin: string) {
    await api.unlock(pin);
    if (!this.running) return;
    this.locked = false;
    this.update('CONNECTING');
    this.network();
  }

  async refresh() {
    const signal = this.request?.signal;
    if (!signal) return;
    const sent = performance.now();
    try {
      const frame = await api.snapshot(signal);
      if (signal.aborted) return;
      this.health.latency = Math.round(performance.now() - sent);
      this.accept(frame, false);
    } catch (error) {
      if (error instanceof SessionRequired) this.fail(signal, error);
      // The first stream event is itself a full snapshot.
    }
  }

  private accept(frame: Frame, fromStream: boolean) {
    if (!frame?.epoch || !Number.isSafeInteger(frame.sequence) || !Number.isFinite(Date.parse(frame.serverTime))
      || !Array.isArray(frame.instruments) || frame.instruments.length > 4) throw new Error('Invalid snapshot');
    // A reconnect can hit an older REST replica. Only a different boot epoch may reset ordering.
    if (this.watermark?.epoch === frame.epoch && frame.sequence < this.watermark.sequence) return;
    if (this.epoch && frame.epoch !== this.epoch) {
      if (!fromStream) return;
      // An SSE connection is tied to one process. Re-sync if a REST response came from a retiring process.
      if (this.health.backend === 'CONNECTED') throw new Error('Stream epoch changed');
      this.sequence = -1;
      this.untilHistory = 0;
    }
    if (fromStream) {
      this.health.messages++;
      this.health.lastHeartbeat = Date.now();
    }
    if (frame.sequence <= this.sequence) {
      if (fromStream) this.update('CONNECTED');
      return;
    }
    this.epoch = frame.epoch;
    this.sequence = frame.sequence;
    // A buffered stream must not move our estimate of server time backwards.
    this.offset = Math.max(this.offset, Date.parse(frame.serverTime) - Date.now());
    this.health.provider = frame.providerStatus;
    const incoming = frame.instruments.map(parseQuote);
    let reload = this.untilHistory === 0;
    for (const symbol of order) {
      let quote = incoming.find(q => q?.symbol === symbol) ?? placeholder(symbol);
      const old = this.rows.get(symbol);
      const before = old?.quote;
      if (before && before.currentPrice !== null) {
        if (quote.currentPrice === null && (!quote.contract || sameKey(quote, before))
            && (frame.providerStatus !== 'CONNECTED' || !before.contract || quote.contract)) {
          quote = { ...before, dataStatus: 'STALE' };
        } else if (sameKey(quote, before) && quote.lastUpdated < before.lastUpdated) {
          quote = { ...before, dataStatus: 'STALE' };
        }
      }
      const same = before && sameSession(quote, before);
      if (!same && quote.currentPrice !== null) {this.loaded.delete(symbol);if(this.selected.includes(symbol))reload = true;}
      if (quote.dataStatus === 'FRESH' && (this.health.provider !== 'CONNECTED'
        || quote.lastUpdated + quote.staleAfterMs! <= Date.now() + this.offset)) quote.dataStatus = 'STALE';
      if (same && before.lastUpdated === quote.lastUpdated && before.currentPrice === quote.currentPrice
        && before.previousClose === quote.previousClose && before.changePercent === quote.changePercent
        && before.marketStatus === quote.marketStatus && before.dataStatus === quote.dataStatus
        && before.displayName === quote.displayName && before.decimalPlaces === quote.decimalPlaces
        && before.staleAfterMs === quote.staleAfterMs && before.change === quote.change) continue;
      this.put(quote, same ? old!.points : []);
    }
    this.update(fromStream ? 'CONNECTED' : this.health.backend);
    if (reload) {
      this.untilHistory = 0;
      void this.history();
    }
  }

  private put(quote: MarketInstrument, ticks: Point[], history: Point[] = []) {
    const points = history.length ? mergePoints(quote, history, ticks) : appendTick(quote, ticks);
    const prices = downsample(points).map(point => point.price);
    const previous = this.rows.get(quote.symbol)?.quote.historicalPrices;
    const historicalPrices = previous && previous.length === prices.length && prices.every((p, i) => p === previous[i])
      ? previous : prices;
    const next = { ...quote, historicalPrices };
    this.rows.set(quote.symbol, { quote: next, points });
    this.dirty = true;
    this.listeners.forEach(listener => listener(next));
  }

  // SSE retains the four shared quotes. History work follows only visible rows.
  private selected:string[]=[...order];
  private historyController?:AbortController;
  private selectionTimer?:number;
  private loaded=new Set<string>();

  select(ids:string[]){
    const next=order.filter(symbol=>ids.includes(placeholder(symbol).id));
    if(next.join()===this.selected.join())return;
    this.selected=next;
    window.clearTimeout(this.selectionTimer);
    this.historyController?.abort();
    this.historyRequest=undefined;
    this.selectionTimer=window.setTimeout(()=>{
      if(this.epoch&&this.pendingSymbols().length)void this.history(true);
    },160);
  }

  private pendingSymbols() {
    return [...this.rows.values()].filter(e => this.selected.includes(e.quote.symbol) && e.quote.currentPrice !== null && (e.points.length < 2||!this.loaded.has(e.quote.symbol)))
      .map(e => e.quote.symbol);
  }

  async history(retryPending = false) {
    const signal = this.request?.signal;
    if (!signal || this.historyRequest || !this.epoch) return;
    const now = Date.now();
    const pending = retryPending && this.untilHistory && now < this.fullHistoryAt ? this.pendingSymbols() : undefined;
    if (pending?.length === 0) {
      this.untilHistory = this.fullHistoryAt;
      return;
    }
    if (!this.selected.length) {this.untilHistory=now+30000;return}
    this.historyController=new AbortController();
    const work=AbortSignal.any([signal,this.historyController.signal]);
    this.historyRequest = work;
    this.untilHistory = now + 30000;
    if (!pending) this.fullHistoryAt = 0;
    try {
      const history = await api.history(work, pending??(this.selected.length===order.length?undefined:this.selected));
      if (work.aborted || history.epoch !== this.epoch || !Array.isArray(history.instruments)) return;
      for (const series of history.instruments.slice(0, 4)) {
        const entry = this.rows.get(series?.symbol);
        if (!entry || !sameSession(entry.quote, series) || !Array.isArray(series.points) || !series.points.length) continue;
        this.put(entry.quote, entry.points, series.points.slice(0, 150));
        this.loaded.add(entry.quote.symbol);
      }
      if (this.untilHistory) {
        if (!pending) this.fullHistoryAt = Date.now() + 300000;
        this.untilHistory = this.pendingSymbols().length ? Math.min(this.untilHistory, this.fullHistoryAt) : this.fullHistoryAt;
      }
    } catch (error) {
      if (error instanceof SessionRequired) this.fail(signal, error);
    } finally {
      if (this.historyRequest === work) this.historyRequest = undefined;
    }
  }

  clearCache() {
    marketCache.clear();
    this.dirty = false;
    if (this.health.backend !== 'CONNECTED') {
      this.rows.clear();
      for (const symbol of order) this.listeners.forEach(listener => listener(placeholder(symbol)));
      this.update(this.health.backend);
    }
  }

  private markCached() {
    for (const entry of this.rows.values()) {
      if (entry.quote.currentPrice === null) continue;
      entry.quote = { ...entry.quote, dataStatus: 'CACHED' };
      this.listeners.forEach(listener => listener(entry.quote));
    }
  }

  private check = () => {
    if (!this.request) return;
    const now = Date.now();
    if (now - Math.max(this.started, this.health.lastHeartbeat) > 25000) {
      this.fail(this.request.signal);
      return;
    }
    if (this.health.backend !== 'CONNECTED') return;
    if (now - this.started > 30000) this.attempt = 0;
    for (const { quote, points } of this.rows.values()) {
      if (quote.marketStatus === 'OPEN' && ['FRESH', 'DELAYED'].includes(quote.dataStatus ?? '')
          && quote.lastUpdated + quote.staleAfterMs! <= now + this.offset) {
        this.put({ ...quote, dataStatus: 'STALE' }, points);
        this.update('CONNECTED');
      }
    }
    if (now >= this.untilHistory) void this.history(true);
  };

  private update(backend: Diagnostics['backend']) {
    this.health.backend = backend;
    const status = backend === 'CONNECTED' ? summarize(this.quotes(), this.health.provider)
      : backend === 'OFFLINE' ? 'DISCONNECTED'
      : backend === 'CONNECTING' && this.rows.size ? 'CACHED' : backend;
    this.report(status, { ...this.health });
  }
}

function sameKey(a: MarketInstrument, b: MarketInstrument) {
  return a.contract?.instrumentKey === b.contract?.instrumentKey && a.contract?.expiry === b.contract?.expiry;
}

// Prior points already belong to this IST date and contract. Only the final minute can change.
function appendTick(quote: MarketInstrument, ticks: Point[]) {
  if (quote.currentPrice === null) return [];
  const last = ticks.at(-1);
  const point = { timestamp: quote.lastUpdated, price: quote.currentPrice };
  if (last && Math.floor(last.timestamp / 60000) === Math.floor(point.timestamp / 60000)) {
    return [...ticks.slice(0, -1), point];
  }
  return [...ticks, point];
}
