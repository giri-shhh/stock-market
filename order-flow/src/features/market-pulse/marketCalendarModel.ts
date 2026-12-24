import { clock } from './marketFormat';
import type { EventCategory, EventGroup, MarketEvent } from './marketEventsDataService';

export const calendarZone = 'Asia/Kolkata';
export const calendarViews = { month: 'Month', week: 'Week', agenda: 'Agenda' } as const;
export type CalendarView = keyof typeof calendarViews;

const periodMonth = new Intl.DateTimeFormat('en-IN', { month: 'long', year: 'numeric', timeZone: calendarZone });
const periodWeek = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: calendarZone });
export const dayHeading = new Intl.DateTimeFormat('en-IN', {
  weekday: 'short', day: 'numeric', month: 'short', timeZone: calendarZone,
});
export const longDayHeading = new Intl.DateTimeFormat('en-IN', {
  weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: calendarZone,
});

export function validCalendarDate(value: string | null): value is string {
  if (!value || !/^[1-9]\d{3}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value);
  return !Number.isNaN(date.valueOf()) && date.toISOString().slice(0, 10) === value;
}

export function addDays(day: string, days: number) {
  const date = new Date(day);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function monday(day: string) {
  return addDays(day, -((new Date(day).getUTCDay() + 6) % 7));
}

function shiftMonth(day: string, months: number) {
  const date = new Date(day);
  const dayOfMonth = date.getUTCDate();
  date.setUTCDate(1);
  date.setUTCMonth(date.getUTCMonth() + months);
  const endOfMonth = new Date(date);
  endOfMonth.setUTCMonth(date.getUTCMonth() + 1, 0);
  date.setUTCDate(Math.min(dayOfMonth, endOfMonth.getUTCDate()));
  return date.toISOString().slice(0, 10);
}

export function calendarRange(anchor: string, view: CalendarView) {
  const monthStart = anchor.slice(0, 7) + '-01';
  if (view === 'agenda') return { from: monthStart, to: shiftMonth(monthStart, 1) };
  const from = monday(view === 'month' ? monthStart : anchor);
  return { from, to: addDays(from, view === 'month' ? 42 : 7) };
}

export function shiftPeriod(anchor: string, view: CalendarView, direction: number) {
  return view === 'week' ? addDays(anchor, direction * 7) : shiftMonth(anchor, direction);
}

export function periodLabel(anchor: string, view: CalendarView) {
  if (view !== 'week') return periodMonth.format(new Date(anchor));
  const from = monday(anchor);
  return periodWeek.formatRange(new Date(from), new Date(addDays(from, 6)));
}

const groupsByCategory: Record<EventCategory, EventGroup> = {
  CPI: 'MACRO', GDP: 'MACRO', IIP: 'MACRO', PMI: 'MACRO', PPI: 'MACRO', EMPLOYMENT: 'MACRO',
  MPC: 'CENTRAL_BANKS', FED_DECISION: 'CENTRAL_BANKS', FED_MEETING: 'CENTRAL_BANKS', FED_MINUTES: 'CENTRAL_BANKS',
  EARNINGS: 'EARNINGS', COMMODITIES: 'COMMODITIES', EXPIRY: 'EXPIRIES', HOLIDAY: 'HOLIDAYS', INDEX_REBALANCE: 'INDEX_REBALANCES',
};

export function groupOf(event: MarketEvent) {
  return event.group ?? groupsByCategory[event.category];
}

export function eventClock(event: MarketEvent) {
  if (event.timing === 'ALL_DAY') return 'All day';
  return event.startsAt ? clock.format(new Date(event.startsAt)) : 'Time TBD';
}

export function eventsOnDate(events: MarketEvent[], day: string) {
  const midnight = Date.parse(day + 'T00:00:00+05:30');
  return events.filter((event) => event.displayDate === day || (event.displayDate < day
    && ((event.endDate && event.endDate > day) || (event.endsAt && Date.parse(event.endsAt) > midnight))));
}
