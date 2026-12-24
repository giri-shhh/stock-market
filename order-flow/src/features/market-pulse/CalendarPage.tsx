import { Dropdown } from '@/components/common/Dropdown';
import { CalendarBlank, CaretLeft, CaretRight, X } from '@phosphor-icons/react';
import { useEffect, useId, useMemo, useState, useSyncExternalStore, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { useLocation, useSearchParams } from 'react-router-dom';
import { useDialog } from '@/components/common/useDialog';
import { MarketCalendarGrid } from './MarketCalendarGrid';
import {
  eventCategories, eventCountries, eventGroups, eventSources, marketEventsDataService,
  type EventCountry, type EventGroup, type MarketEvent, type MarketEventsDataService,
  type MarketEventsRangeQuery, type MarketEventsResponse,
} from './marketEventsDataService';
import {
  addDays, calendarRange, calendarViews, dayHeading, eventClock, eventsOnDate, groupOf,
  longDayHeading, periodLabel, shiftPeriod, validCalendarDate, type CalendarView,
} from './marketCalendarModel';
import { clock, eventDate, istDate, snapshotDate } from './marketFormat';
import { useMarketEvents, type MarketEventsState } from './useMarketEvents';
import '@/styles/market-calendar.css';

const allGroups = Object.keys(eventGroups) as EventGroup[];
const exchanges = ['BSE', 'MCX', 'NASDAQ', 'NSE', 'NYSE'];
const filterCode = /^[A-Z0-9][A-Z0-9.&_-]{0,31}$/;
const narrowQuery = '(max-width: 640px)';
const noEvents = 'No events match your filters in this period.';
const emptyEvents: MarketEvent[] = [];
const eventStatus = {
  CONFIRMED: 'Confirmed', SCHEDULED: 'Scheduled', TENTATIVE: 'Tentative', RESCHEDULED: 'Rescheduled', CANCELLED: 'Cancelled',
} as const;

function subscribeViewport(listener: () => void) {
  const media = window.matchMedia?.(narrowQuery);
  media?.addEventListener('change', listener);
  return () => media?.removeEventListener('change', listener);
}

function isNarrow() { return window.matchMedia?.(narrowQuery).matches ?? false; }

function freshness(source: MarketEventsResponse['sources'][number]) {
  const successful = source.lastSuccessfulSyncAt;
  const failed = source.lastFailedSyncAt;
  if (!successful) return failed ? 'Sync failed' : 'Awaiting first sync';
  const hours = source.source === 'UPSTOX_MCX' ? 6 : source.source === 'BLS' || source.source.startsWith('UPSTOX_') ? 36 : null;
  const lastSuccess = Date.parse(successful);
  if ((failed && Date.parse(failed) > lastSuccess) || (hours && Date.now() - lastSuccess > hours * 3_600_000)) return 'Stale';
  return 'Synced';
}

function calendarFeedback({ data, status }: MarketEventsState, groups: EventGroup[], missing: EventGroup[]) {
  if (status === 'loading') return data ? 'Refreshing calendar…' : 'Loading market events…';
  if (status === 'unavailable') return data
    ? 'Calendar refresh failed. Showing the last loaded schedule.' : 'Market events are temporarily unavailable.';
  if (missing.length) return 'No configured source for ' + missing.map((group) => eventGroups[group]).join(', ') + '.';
  const sources = data?.sources.filter((source) => !groups.length || source.group && groups.includes(source.group));
  if (sources?.length && sources.every((source) => !source.lastSuccessfulSyncAt) && !data?.events.length) {
    return sources.some((source) => source.lastFailedSyncAt)
      ? 'Calendar sources have no data yet. Check source freshness for sync failures.'
      : 'Waiting for calendar sources to sync.';
  }
  if (!data?.events.length) return noEvents;
}

function Rows({ events, onEvent, upcoming }: { events: MarketEvent[]; onEvent: (event: MarketEvent) => void; upcoming?: boolean }) {
  return <ul className="mc-event-list">
    {events.map((event) => <li key={event.eventKey}>
      <button type="button" onClick={() => onEvent(event)} aria-haspopup="dialog">
        <span className="mc-event-line">
          <span className="mc-event-when">{upcoming ? eventDate.format(new Date(event.displayDate)) : eventClock(event)}</span>
          <span className="mc-event-separator" aria-hidden="true">·</span>
          <strong className={event.status === 'CANCELLED' ? 'mc-cancelled' : undefined}>{event.title}</strong>
        </span>
        <span className="mc-category-tag" data-group={groupOf(event)}>{eventGroups[groupOf(event)]}</span>
        {['TENTATIVE', 'CANCELLED', 'RESCHEDULED'].includes(event.status) && <small>{eventStatus[event.status]}</small>}
      </button>
    </li>)}
  </ul>;
}

function EventDetails({ event, close }: { event: MarketEvent; close: () => void }) {
  const id = useId();
  const dialog = useDialog<HTMLElement>(true, close);
  const group = groupOf(event);
  const source = event.source && eventSources[event.source];
  const updated = event.lastVerifiedAt && new Date(event.lastVerifiedAt);
  const date = longDayHeading.format(new Date(event.displayDate));
  const ends = event.endsAt && new Date(event.endsAt);
  const values = event.values;
  return createPortal(<div className="mp-calendar-overlay">
    <div className="mp-calendar-scrim" onClick={close} aria-hidden="true" />
    <section ref={dialog} role="dialog" aria-modal="true" tabIndex={-1} aria-labelledby={id} className="mp-panel mp-calendar mc-details">
      <header className="mp-panel-head">
        <h2 id={id}>{event.title}</h2>
        <button type="button" className="mp-calendar-button mp-calendar-close" aria-label="Close event details" onClick={close}>
          <X size={18} aria-hidden="true" />
        </button>
      </header>
      <div className="mc-details-body">
        <p>{date} · {eventClock(event)}{event.startsAt && ' IST'}
          {ends && <> – {istDate.format(ends) !== event.displayDate && snapshotDate.format(ends) + ', '}{clock.format(ends)} IST</>}
          {event.endDate && event.endDate > addDays(event.displayDate, 1)
            && <> through {longDayHeading.format(new Date(addDays(event.endDate, -1)))}</>}
        </p>
        <span className="mc-category-tag" data-group={group}>{eventGroups[group]}</span>
        <dl>
          <dt>Event type</dt><dd>{eventCategories[event.category]}</dd>
          <dt>Status</dt><dd>{eventStatus[event.status]}</dd>
          <dt>Impact</dt><dd className="mc-impact">{(event.impact ?? 'UNKNOWN').toLowerCase()}</dd>
          <dt>Market</dt><dd>{[eventCountries[event.country], event.exchange, event.ticker].filter(Boolean).join(' · ')}</dd>
          {!!event.instrumentIds?.length && <><dt>Instruments</dt><dd>{event.instrumentIds.join(', ')}</dd></>}
          {event.referencePeriod && <><dt>Reference period</dt><dd>{event.referencePeriod}</dd></>}
          {event.sourceTimezone && <><dt>Source time zone</dt><dd>{event.sourceTimezone}</dd></>}
          <dt>Source</dt><dd>{event.sourceUrl
            ? <a href={event.sourceUrl} target="_blank" rel="noopener noreferrer">{source ?? 'Provider schedule'}</a>
            : source ?? 'Unavailable'}</dd>
          <dt>Last updated</dt><dd>{updated
            ? <time dateTime={event.lastVerifiedAt}>{snapshotDate.format(updated)}, {clock.format(updated)} IST</time>
            : 'Unavailable'}</dd>
        </dl>
        {(group === 'MACRO' || values) && <dl className="mc-release-values">
          <div><dt>Actual</dt><dd>{values?.actual ?? '—'}</dd></div>
          <div><dt>Forecast</dt><dd>{values?.forecast ?? '—'}</dd></div>
          <div><dt>Previous</dt><dd>{values?.previous ?? '—'}</dd></div>
        </dl>}
      </div>
    </section>
  </div>, document.body);
}

export default function CalendarPage({ service = marketEventsDataService }: { service?: MarketEventsDataService }) {
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const narrow = useSyncExternalStore(subscribeViewport, isNarrow, () => false);
  const [revision, setRevision] = useState(0);
  const [details, setDetails] = useState<{ key: string; event: MarketEvent }>();
  const today = istDate.format(new Date());
  const queryDay = params.get('date');
  const date = validCalendarDate(queryDay) ? queryDay : today;
  const requestedView = params.get('view');
  const view = requestedView && Object.hasOwn(calendarViews, requestedView) ? requestedView as CalendarView : narrow ? 'agenda' : 'month';
  const queryAnchor = params.get('period');
  const possibleAnchor = validCalendarDate(queryAnchor) ? queryAnchor : date;
  const possibleRange = calendarRange(possibleAnchor, view);
  const anchor = date >= possibleRange.from && date < possibleRange.to ? possibleAnchor : date;
  const { from, to } = calendarRange(anchor, view);
  const categoryParam = (params.get('groups') ?? '').split(',');
  const groups = allGroups.filter((group) => categoryParam.includes(group));
  const groupFilter = groups.join(',');
  const high = params.get('impact') === 'HIGH';
  const countryParam = params.get('country');
  const country = countryParam && Object.hasOwn(eventCountries, countryParam) ? countryParam as EventCountry : undefined;
  const exchange = params.get('exchange') ?? '';
  const tickerParam = (params.get('ticker') ?? '').toUpperCase();
  const ticker = filterCode.test(tickerParam) ? tickerParam : '';
  const exchangeFilter = exchanges.includes(exchange) ? exchange : '';
  const filters = useMemo(() => ({
    groups: groupFilter || undefined, impact: high ? 'HIGH' as const : undefined, country,
    exchange: exchangeFilter || undefined, ticker: ticker || undefined,
  }), [groupFilter, high, country, exchangeFilter, ticker]);
  const request = useMemo<MarketEventsRangeQuery>(() => ({ from, to, ...filters }), [from, to, filters]);
  const range = useMarketEvents(service, revision, request);
  const upcomingFrom = addDays(date, 1);
  const upcomingQuery = useMemo<MarketEventsRangeQuery>(() => ({ from: upcomingFrom, to: addDays(upcomingFrom, 30), ...filters }),
    [upcomingFrom, filters]);
  const upcoming = useMarketEvents(service, revision, upcomingQuery);
  const events = range.data?.events ?? emptyEvents;
  const selectedEvents = eventsOnDate(events, date);
  const nextEvents = upcoming.data?.events.filter((event) => event.status !== 'CANCELLED' && event.displayDate >= upcomingFrom).slice(0, 4) ?? [];
  const sources = range.data?.sources ?? [];
  const sourceStatuses = sources.map((source) => ({ source, status: freshness(source) }));
  const missing = range.data && !range.data.demo ? (groups.length ? groups : allGroups).filter((group) =>
    !sources.some((source) => source.group === group) && !events.some((event) => groupOf(event) === group)) : [];
  const feedback = calendarFeedback(range, groups, groups.length ? missing : []);
  const activeEvent = details?.key === location.key ? details.event : undefined;

  useEffect(() => {
    const previous = document.title;
    document.title = 'Market Calendar | Market Pulse';
    return () => { document.title = previous; };
  }, []);

  function update(changes: Record<string, string>) {
    const next = new URLSearchParams(params);
    next.set('date', date);
    next.set('view', view);
    for (const [key, value] of Object.entries(changes)) {
      if (value) next.set(key, value);
      else next.delete(key);
    }
    if (next.toString() !== params.toString()) setParams(next);
  }

  function navigate(day: string, targetView = view) {
    if (validCalendarDate(day)) update({ date: day, view: targetView, period: '' });
  }

  function selectDay(day: string) {
    if (day === date) return;
    const nextRange = calendarRange(day, view);
    update({ date: day, period: nextRange.from === from ? '' : anchor });
  }

  function toggleGroup(group: EventGroup) {
    const enabled = groups.includes(group) ? groups.filter((item) => item !== group) : [...groups, group];
    update({ groups: allGroups.filter((item) => enabled.includes(item)).join(',') });
  }

  function setTicker(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = String(new FormData(event.currentTarget).get('ticker') ?? '').trim().toUpperCase();
    if (!value || filterCode.test(value)) update({ ticker: value });
  }

  function openEvent(event: MarketEvent) { setDetails({ key: location.key, event }); }

  return <main className="mp-app mc-page" aria-labelledby="market-calendar-title">
    <div className="mc-toolbar">
      <div className="mc-navigation" role="group" aria-label="Calendar navigation">
        <button type="button" onClick={() => navigate(today)}>Today</button>
        <div className="mc-pager">
          <button type="button" aria-label="Previous period" onClick={() => navigate(shiftPeriod(anchor, view, -1))}>
            <CaretLeft size={18} aria-hidden="true" />
          </button>
          <button type="button" aria-label="Next period" onClick={() => navigate(shiftPeriod(anchor, view, 1))}>
            <CaretRight size={18} aria-hidden="true" />
          </button>
        </div>
        <label className="mc-date-picker">
          <span aria-hidden="true">{periodLabel(anchor, view)} <CalendarBlank size={17} /></span>
          <input type="date" aria-label="Choose calendar date" value={date}
            onClick={(event) => event.currentTarget.showPicker?.()} onChange={(event) => navigate(event.currentTarget.value)} />
        </label>
      </div>
      <div className="mc-view-switch" role="group" aria-label="Calendar view">
        {(Object.entries(calendarViews) as [CalendarView, string][]).map(([key, label]) => <button key={key} type="button"
          aria-pressed={view === key} onClick={() => { if (key !== view || !requestedView) navigate(date, key); }}>
          {label}
        </button>)}
      </div>
      <div className="mc-market-filters">
        <label><span className="mp-sr-only">Country</span><Dropdown value={country ?? ''} onChange={(event) => update({ country: event.target.value })}>
          <option value="">All countries</option>
          {Object.entries(eventCountries).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </Dropdown></label>
        <label><span className="mp-sr-only">Exchange</span><Dropdown value={exchangeFilter} onChange={(event) => update({ exchange: event.target.value })}>
          <option value="">All exchanges</option>
          {exchanges.map((value) => <option key={value}>{value}</option>)}
        </Dropdown></label>
        <form key={ticker} onSubmit={setTicker}>
          <input aria-label="Ticker" name="ticker" type="search" placeholder="Ticker" defaultValue={ticker}
            maxLength={32} pattern="[A-Za-z0-9][A-Za-z0-9.&amp;_\-]{0,31}"
            onChange={(event) => { if (ticker && !event.currentTarget.value) update({ ticker: '' }); }} />
          <button type="submit">Apply</button>
        </form>
        <button type="button" className="mc-refresh" onClick={() => setRevision((value) => value + 1)}>Refresh</button>
      </div>
    </div>

    <div className="mc-filters">
      <div className="mc-group-filters" role="group" aria-label="Event categories">
        {allGroups.map((group) => <button key={group} type="button" className="mc-filter-chip"
          data-group={group} aria-pressed={groups.includes(group)} onClick={() => toggleGroup(group)}>
          {eventGroups[group]}
        </button>)}
        {groupFilter && <button type="button" className="mc-clear" onClick={() => update({ groups: '' })}>Clear categories</button>}
      </div>
      <label className="mc-high"><input type="checkbox" checked={high}
        onChange={(event) => update({ impact: event.currentTarget.checked ? 'HIGH' : '' })} /> High impact only</label>
    </div>

    <div className="mc-layout">
      <div className="mc-main">
        {feedback && (view !== 'agenda' || events.length > 0) && <p className="mc-grid-feedback" role="status">{feedback}</p>}
        <div className="mc-grid-scroll" role="region" aria-label={calendarViews[view] + ' calendar'} tabIndex={view === 'agenda' ? undefined : 0}>
          <div className={'mc-grid mc-grid-' + view} aria-busy={range.status === 'loading'}>
            <MarketCalendarGrid key={view + '-' + from + '-' + to} anchor={anchor} selected={date} view={view}
              events={events} feedback={feedback} onDate={selectDay} onEvent={openEvent} />
          </div>
        </div>
      </div>
      <aside className="mc-side" aria-label="Calendar agenda">
        <section className="mc-side-card" aria-labelledby="mc-selected-day">
          <h2 id="mc-selected-day" aria-live="polite">{dayHeading.format(new Date(date))}</h2>
          {selectedEvents.length ? <Rows events={selectedEvents} onEvent={openEvent} />
            : <p>{range.status === 'loading' ? 'Loading day…' : range.data ? 'No events for this day.' : 'Schedule unavailable.'}</p>}
        </section>
        <section className="mc-side-card" aria-labelledby="mc-upcoming">
          <h2 id="mc-upcoming">Upcoming</h2>
          {upcoming.status === 'unavailable' && <p role="status">{upcoming.data ? 'Showing the last loaded schedule.' : 'Upcoming events unavailable.'}</p>}
          {nextEvents.length ? <Rows events={nextEvents} onEvent={openEvent} upcoming />
            : upcoming.status !== 'unavailable' && <p>{upcoming.status === 'loading' ? 'Loading upcoming events…' : 'No upcoming events in the next 30 days.'}</p>}
        </section>
      </aside>
    </div>

    <footer className="mc-footer">
      {!range.data?.demo && <>
        {sourceStatuses.some(({ status }) => status === 'Stale')
          && <span className="mc-warning" role="status">Some sources are stale. Showing their last synced events.</span>}
        {!!sources.length && <details>
          <summary>Source freshness
            {sourceStatuses.some(({ status }) => status === 'Sync failed') && ' · Source sync failed'}
            {sourceStatuses.some(({ status }) => status === 'Awaiting first sync') && ' · Some sources awaiting data'}
          </summary>
          <ul>
            {sourceStatuses.map(({ source, status }) => <li key={source.source}>
              {eventSources[source.source]}{' · '}{status}
              {source.lastSuccessfulSyncAt && <> · <time dateTime={source.lastSuccessfulSyncAt}>
                {snapshotDate.format(new Date(source.lastSuccessfulSyncAt))}, {clock.format(new Date(source.lastSuccessfulSyncAt))} IST
              </time></>}
            </li>)}
          </ul>
        </details>}
        {missing.length > 0 && !groupFilter && <span>No source for {missing.map((group) => eventGroups[group]).join(', ')}.</span>}
      </>}
      {(range.data?.truncated || upcoming.data?.truncated) && <span role="status">Event limit reached. Apply filters to narrow the results.</span>}
    </footer>
    {activeEvent && <EventDetails event={activeEvent} close={() => setDetails(undefined)} />}
  </main>;
}
