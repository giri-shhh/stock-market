import { useMemo } from 'react';
import FullCalendar from '@fullcalendar/react';
import dayGrid from '@fullcalendar/react/daygrid';
import interaction from '@fullcalendar/react/interaction';
import list from '@fullcalendar/react/list';
import timeGrid from '@fullcalendar/react/timegrid';
import classicTheme from '@fullcalendar/react/themes/classic';
import '@fullcalendar/react/skeleton.css';
import '@fullcalendar/react/themes/classic/theme.css';
import '@fullcalendar/react/themes/classic/palette.css';
import { calendarRange, calendarZone, eventClock, groupOf, type CalendarView } from './marketCalendarModel';
import { eventGroups, type MarketEvent } from './marketEventsDataService';
import { istDate } from './marketFormat';

const plugins = [dayGrid, timeGrid, list, interaction, classicTheme];
const calendarViews = { month: 'dayGridMonth', week: 'timeGridWeek', agenda: 'listMonth' };
const agendaDayFormat = { weekday: 'long', month: 'short', day: 'numeric' } as const;
const weekdayFormat = { weekday: 'short' } as const;
const slotFormat = { hour: '2-digit', minute: '2-digit', hour12: false } as const;
const eventOrder = 'start,title,id';
const monthBoundary = new Intl.DateTimeFormat('en-US', { timeZone: calendarZone, month: 'short', day: 'numeric' });

export function MarketCalendarGrid({ anchor, selected, view, events, feedback, onDate, onEvent }: {
  anchor: string;
  selected: string;
  view: CalendarView;
  events: MarketEvent[];
  feedback: string | undefined;
  onDate: (day: string) => void;
  onEvent: (event: MarketEvent) => void;
}) {
  const entries = useMemo(() => events.map((event) => {
    const color = 'var(--mc-' + groupOf(event).toLowerCase() + ')';
    return {
      id: event.eventKey,
      title: event.title,
      start: event.startsAt ?? event.displayDate,
      end: event.endsAt ?? event.endDate,
      allDay: !event.startsAt,
      color: 'color-mix(in srgb, ' + color + ' 29%, var(--mc-surface))',
      contrastColor: 'var(--mc-text)',
      extendedProps: { marketEvent: event },
    };
  }), [events]);

  function select(date: Date) { onDate(istDate.format(date)); }
  function isSelected(date: Date) { return istDate.format(date) === selected; }
  const monthStart = calendarRange(anchor, 'month').from;

  return <FullCalendar
    plugins={plugins}
    initialView={calendarViews[view]}
    initialDate={anchor}
    timeZone={calendarZone}
    firstDay={1}
    fixedWeekCount
    showNonCurrentDates
    height={view === 'agenda' ? 'auto' : '100%'}
    expandRows
    headerToolbar={false}
    dayMaxEvents={view === 'month'}
    dayHeaderFormat={view === 'month' ? weekdayFormat : undefined}
    dayHeaderContent={({ date, text }) => <span className={view === 'week' && isSelected(date) ? 'mc-selected-label' : undefined}>
      {text}
    </span>}
    dayCellTopContent={({ date, text, isToday }) => {
      const day = istDate.format(date);
      const classes = [day === selected && 'mc-selected-label', isToday && 'mc-today-label'].filter(Boolean).join(' ');
      return <span className={classes || undefined}>
        {day === monthStart || day.endsWith('-01') ? monthBoundary.format(date) : text}
      </span>;
    }}
    dayCellDidMount={({ el, isOther, date }) => {
      if (isOther) el.dataset.otherMonth = 'true';
      const weekday = new Date(istDate.format(date)).getUTCDay();
      if (weekday === 0 || weekday === 6) el.dataset.weekend = 'true';
    }}
    navLinks
    navLinkDayClick={select}
    dateClick={({ date }) => select(date)}
    moreLinkClick={({ date }) => { select(date); return 'popover'; }}
    moreLinkText={(count) => '+' + count + ' more'}
    popoverClass="mc-popover"
    listDayFormat={agendaDayFormat}
    listDayAltFormat={false}
    listDayHeaderContent={({ date, text }) => <span className={isSelected(date) ? 'mc-selected-label' : undefined}>{text}</span>}
    noEventsContent={() => <span role="status">{feedback ?? 'No events match your filters in this period.'}</span>}
    allDayText="All day / TBD"
    slotHeaderFormat={slotFormat}
    slotHeaderInterval="01:00"
    scrollTime="08:00"
    slotMinHeight={18}
    nowIndicator={view === 'week'}
    events={entries}
    eventOrder={eventOrder}
    eventOrderStrict
    eventDisplay={view === 'month' ? 'block' : 'auto'}
    displayEventTime={false}
    defaultTimedEventDuration="00:30"
    eventMinHeight={24}
    eventInteractive
    eventClick={({ event }) => onEvent(event.extendedProps.marketEvent as MarketEvent)}
    eventDidMount={({ el, event }) => {
      const marketEvent = event.extendedProps.marketEvent as MarketEvent;
      el.title = event.title + ' · ' + eventClock(marketEvent) + ' · ' + eventGroups[groupOf(marketEvent)];
    }}
    eventContent={({ event }) => {
      const marketEvent = event.extendedProps.marketEvent as MarketEvent;
      return <span className={'mc-grid-event' + (marketEvent.status === 'CANCELLED' ? ' mc-cancelled' : '')}
        data-group={groupOf(marketEvent)}>
        <span className={view === 'month' && !marketEvent.startsAt ? 'mp-sr-only' : 'mc-grid-time'}>{eventClock(marketEvent)}</span>
        <span className="mc-grid-title">{event.title}</span>
        <span className={view === 'agenda' ? 'mc-category-tag' : 'mp-sr-only'}>{eventGroups[groupOf(marketEvent)]}</span>
        {marketEvent.status === 'CANCELLED' && <span className="mp-sr-only">Cancelled</span>}
      </span>;
    }}
  />;
}
