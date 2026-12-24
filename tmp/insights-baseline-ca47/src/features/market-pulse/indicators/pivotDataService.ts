import { useUpstoxResource } from '../indexDataService';
import { number, object } from '../spotMarketTransport';
import { pivotDateStart, type PivotHistory, type PivotPeriod, type PivotPeriodicity, type PivotSession } from './pivots';

export function usePivotHistory(instrument: string, session: string | null | undefined, interval: PivotPeriodicity) {
  const path = session ? `/pivot-history?${new URLSearchParams({ instrument, interval: interval.toLowerCase(), session })}` : null;
  return useUpstoxResource(path, parsePivotHistory, 60_000);
}

const date = (input: unknown) => typeof input === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(input)
  && Number.isFinite(pivotDateStart(input)) ? input : undefined;

export function parsePivotHistory(value: unknown): PivotHistory {
  const { periods, sessions } = object(value);
  if (!Array.isArray(periods) || !Array.isArray(sessions)) throw new Error('Invalid Upstox pivot history');
  const byDate = new Map<string, PivotPeriod>();
  for (const value of periods) {
    const { date: rawDate, next: rawNext, completed } = object(value);
    const start = date(rawDate), next = date(rawNext);
    if (!start || !next || next <= start) continue;
    const { high: rawHigh, low: rawLow, close: rawClose } = object(completed);
    const high = number(rawHigh), low = number(rawLow), close = number(rawClose);
    byDate.set(start, { date: start, next, completed: high != null && low != null && close != null
      && low <= close && close <= high ? { high, low, close } : null });
  }
  const parsedSessions = sessions.flatMap((value): PivotSession[] => {
    const { date: rawDate, open, close } = object(value);
    const day = date(rawDate);
    return day && typeof open === 'number' && typeof close === 'number' && open >= pivotDateStart(day)
      && close <= pivotDateStart(day) + 86_400_000 && open < close ? [{ date: day, open, close }] : [];
  });
  return { periods: [...byDate.values()].sort((left, right) => left.date.localeCompare(right.date)), sessions: parsedSessions };
}
