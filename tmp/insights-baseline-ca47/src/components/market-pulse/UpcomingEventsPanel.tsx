import { CalendarDots } from '@phosphor-icons/react';
import { useState } from 'react';
import { MarketLink } from '@/components/chrome/MarketLink';
import { eventCountries, eventSources, type MarketEventsDataService } from '@/features/market-pulse/marketEventsDataService';
import { useMarketEvents } from '@/features/market-pulse/useMarketEvents';
import { clock, eventDate } from '@/features/market-pulse/marketFormat';
import { EmptyMessage, Panel, PanelFeedback } from './Panel';
import { Skeleton } from './Skeleton';

const dayHeading = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric',
});
const eventTime = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit', hour12: true,
});
const query = { days: 30, limit: 5 };

export function UpcomingEventsPanel({ service, revision }: { service: MarketEventsDataService; revision: number }) {
  const [attempt, setAttempt] = useState(0);
  const { data, status } = useMarketEvents(service, revision + attempt, query);
  const loading = status === 'loading' && !data;
  let message;
  if (status === 'unavailable') message = data
    ? 'Calendar refresh failed. Showing the last loaded schedule.' : 'Scheduled events are temporarily unavailable.';
  else if (!loading && !data?.events.length) message = data?.sources.length && data.sources.every((source) => !source.lastSuccessfulSyncAt)
    ? 'Waiting for calendar sources to sync.' : 'No scheduled events';

  return <Panel title="Upcoming Events" icon={<CalendarDots weight="fill" />} className="mp-events" busy={loading}
    accessory={<MarketLink href="/calendar" className="mp-calendar-button">View calendar</MarketLink>}>
    <div className="mp-events-body" role="group" aria-label="Scheduled events" tabIndex={0}>
      {message && <PanelFeedback retry={status === 'unavailable' ? () => setAttempt((value) => value + 1) : undefined}>
        {message}
      </PanelFeedback>}
      {data?.demo && <EmptyMessage>Demo schedule</EmptyMessage>}
      {(loading || !!data?.events.length) && <ul className="mp-event-list" aria-hidden={loading || undefined}>
        {loading ? Array.from({ length: query.limit }, (_, index) => <li key={index}>
          <div className="mp-event-when"><Skeleton width="8ch" /><Skeleton width="6ch" /></div>
          <div className="mp-event-details"><Skeleton width={index % 2 ? 'min(40%, 22ch)' : 'min(53%, 28ch)'} />
            <div className="mp-event-meta"><Skeleton width="10ch" /></div>
          </div>
        </li>) : data?.events.map((event) => <li key={event.eventKey}>
          <div className="mp-event-when">
            <time dateTime={event.displayDate}>{eventDate.format(new Date(event.displayDate))}</time>
            {event.startsAt
              ? <time dateTime={event.startsAt}>{eventTime.format(new Date(event.startsAt))} IST</time>
              : <span>{event.timing === 'ALL_DAY' ? 'All day' : 'Time TBD'}</span>}
          </div>
          <div className="mp-event-details">
            {event.sourceUrl
              ? <a href={event.sourceUrl} target="_blank" rel="noopener noreferrer">{event.title}</a>
              : <strong>{event.title}</strong>}
            <div className="mp-event-meta">
              <span>{eventCountries[event.country]}</span>
              {event.status === 'TENTATIVE' && <span className="mp-event-tentative">Tentative</span>}
            </div>
          </div>
        </li>)}
      </ul>}
      {!!data?.sources.length && <details className="mp-calendar-freshness"
        key={status === 'unavailable' ? 'stale' : 'current'} open={status === 'unavailable' || undefined}>
        <summary>Source freshness</summary>
        <ul className="mp-event-sources" aria-label="Source freshness">
          {data.sources.map(({ source, lastSuccessfulSyncAt: timestamp }) => <li key={source}>
            <strong>{eventSources[source]}</strong>{' '}
            {timestamp ? <>Last synced <time dateTime={timestamp}>
              {dayHeading.format(new Date(timestamp))}, {clock.format(new Date(timestamp))} IST
            </time></> : 'Awaiting first sync'}
          </li>)}
        </ul>
      </details>}
    </div>
  </Panel>;
}
