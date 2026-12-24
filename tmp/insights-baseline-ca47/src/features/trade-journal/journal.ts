import { useEffect, useState } from 'react';
import { PortfolioError, portfolioSessionRequest } from '../portfolio/portfolioApi';

export type Fields = Record<string, string>;
export type Edit = { key: string; version: number | null; fields: Fields };
export type Fill = {
  id: string;
  time: string;
  units: number;
  price: number;
  brokerage: number | null;
  taxes: number | null;
  other: number | null;
};
export type Position = {
  symbol: string;
  broker: string;
  exchange: string;
  segment: string;
  key: string;
  underlying: string;
  expiry: string | null;
  fills: Fill[];
};
export type Metrics = Record<string, number | null> & {
  wins: number;
  losses: number;
  flat: number;
  count: number;
};
export type Trade = Edit & {
  position: Position;
  result: {
    date: string;
    quantity: number;
    closed: number;
    complete: boolean;
    entry: number;
    exit: number | null;
    gross: number;
    net: number | null;
    charges: number | null;
    r: number | null;
    risk: number | null;
    minutes: number;
  };
};
export type Day = { holidays: string[]; trades: Trade[]; review: Edit; preferences: Edit; summary: Metrics };
export type Calendar = Record<string, Metrics & { reviewed?: boolean }>;
export type Session = { token: string; account: string; expire: () => void; cache: Map<string, unknown> };
export type Page = {
  session: Session;
  date: string;
  tradeId: string;
  go: (date: string, trade?: string, tab?: string) => void;
};
export const today = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Kolkata' }).format(new Date());
export const shift = (date: string, days: number, months = 0) => {
  const d = new Date(date + 'T00:00Z');
  d.setUTCMonth(d.getUTCMonth() + months);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};
export const label = (date: string, options: Intl.DateTimeFormatOptions) =>
  new Date(date).toLocaleDateString('en-GB', { ...options, timeZone: 'UTC' });
export const clock = (time: string) =>
  new Date(time).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' });
export const fmt = (n: number | null | undefined, unit = '₹') =>
  n == null
    ? '—'
    : (n > 0 ? '+' : n < 0 ? '−' : '') +
      (unit === '₹' ? unit : '') +
      Math.abs(n).toLocaleString('en-IN', { maximumFractionDigits: 2 }) +
      (unit === '₹' ? '' : unit);
export const tone = (n?: number | null) => (!n ? '' : n > 0 ? 'j-up' : 'j-down');
export const detail = (m: Metrics) =>
  Object.entries(m)
    .map(
      ([k, v]) =>
        k.replace(/[A-Z]/g, (l) => ' ' + l.toLowerCase()) +
        '  ' +
        (typeof v === 'number' ? v.toLocaleString('en-IN', { maximumFractionDigits: 2 }) : (v ?? '—')),
    )
    .join('\n');
export async function request<T>(s: Session, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  try {
    const url =
      '/api/v1/portfolio/journal/' +
      path +
      (path.includes('?') ? '&' : '?') +
      'account=' +
      encodeURIComponent(s.account);
    const response = await portfolioSessionRequest(
      s.token,
      url,
      {
        signal,
        ...(body
          ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
          : {}),
      },
      'Journal unavailable. Check your connection.',
    );
    const result = await response.json();
    if (body) s.cache.clear();
    return result;
  } catch (error) {
    if (error instanceof PortfolioError && error.status === 401) s.expire();
    throw error;
  }
}

export function useData<T>(session: Session, path: string, cached = false, revision = '') {
  const [attempt, retry] = useState(0);
  const [state, set] = useState<{ path: string; data?: T; error?: string; attempt: number }>();
  useEffect(() => {
    if (!path || (cached && session.cache.has(path))) return;
    const controller = new AbortController();
    request<T>(session, path, undefined, controller.signal)
      .then((data) => {
        if (controller.signal.aborted) return;
        if (cached) {
          if (session.cache.size >= 24) session.cache.clear();
          session.cache.set(path, data);
        }
        set({ path, data, attempt });
      })
      .catch((err) => {
        if (!controller.signal.aborted) set({ path, error: err.message, attempt });
      });
    return () => controller.abort();
  }, [session, path, attempt, cached, revision]);
  const current = state?.path === path && state.attempt === attempt ? state : null;
  return {
    data: current?.data ?? (cached ? (session.cache.get(path) as T) : undefined),
    error: current?.error,
    reload: () => {
      session.cache.delete(path);
      retry((n) => n + 1);
    },
  };
}
