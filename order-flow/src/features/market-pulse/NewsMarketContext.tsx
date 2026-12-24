import { ArrowRight, CalendarDots } from '@phosphor-icons/react';
import { useEffect, useState } from 'react';
import { MarketLink } from '@/components/chrome/MarketLink';
import { ChangeIndicator } from '@/components/market-pulse/QuotePanel';
import { brentDataService } from './brentDataService';
import { eventClock } from './marketCalendarModel';
import { marketEventsDataService } from './marketEventsDataService';
import { eventDate, formatValue, istDate, quoteTime } from './marketFormat';
import { impactOf } from './marketNewsDataService';
import type { NewsCatalyst, NewsImpact } from './marketTypes';
import { upstoxDataService } from './upstoxDataService';
import { useBrentMarket } from './useBrentMarket';
import { useMarketEvents } from './useMarketEvents';
import { useUpstoxMarket } from './useUpstoxMarket';

const quoteInstruments = [
  { id: 'nifty-50', label: 'NIFTY 50', precision: 2 },
  { id: 'bank-nifty', label: 'BANK NIFTY', precision: 2 },
  { id: 'gift-nifty', label: 'GIFT NIFTY', precision: 2 },
  { id: 'usd-inr', label: 'USD/INR', precision: 2 },
  { id: 'brent', label: 'Brent', precision: 2, prefix: '$' },
  { id: 'gold', label: 'Gold', precision: 0, prefix: '₹' },
];

export function NewsQuotes() {
  const [now, setNow] = useState(Date.now);
  const market = useUpstoxMarket(upstoxDataService, 0, now, 'quotes');
  const brent = useBrentMarket(brentDataService, market.brentQuote, 0, market, now, false);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 5_000);
    return () => clearInterval(timer);
  }, []);

  return <section className="mp-news-quote-scroll" aria-label="Market quotes" tabIndex={0}>
    <dl className="mp-news-quotes">
      {quoteInstruments.map(({ id, label, precision, prefix }) => {
        const isBrent = id === 'brent';
        const row = market.rows.find((row) => row.id === id);
        const value = isBrent ? brent.quote?.price : row?.quote?.value;
        const change = isBrent ? brent.quote?.changePercent : row?.quote?.sessionChangePercent;
        const status = (isBrent ? brent.status : row?.status) ?? 'Unavailable';
        const loading = isBrent ? brent.loading : !market.quotesLoaded;
        const timestamp = isBrent ? brent.quote?.sourceTimestamp : row?.quote?.timestamp;
        const detail = id === 'gold' ? 'MCX Gold, INR per 10 g' : isBrent ? 'Brent Crude, USD per barrel' : label;
        const asOf = timestamp ? ` · ${quoteTime(new Date(timestamp).toISOString(), now)}` : '';

        return <div key={id} className="mp-news-quote" title={`${detail} · ${status}${asOf}`}>
          <dt>{label}{id === 'gold' && <span className="mp-news-quote-unit"> MCX</span>}</dt>
          <dd className="mp-news-quote-values">
            {value == null ? <span className="mp-news-meta">{loading ? 'Loading…' : 'Unavailable'}</span> : <>
              <strong>{prefix}{formatValue(value, precision)}</strong>
              <ChangeIndicator percent={change ?? null} arrows={false} />
            </>}
          </dd>
          {value != null && status !== 'Live' && status !== 'Snapshot' &&
            <dd className="mp-news-quote-status" data-status={status}>{status}</dd>}
        </div>;
      })}
    </dl>
  </section>;
}

function badgeLabel(label: string) {
  return label[0] + label.slice(1).toLowerCase();
}

export function NewsImpactBadge({ impact = 'UNKNOWN' }: { impact?: NewsImpact }) {
  return <span className="mp-news-badge" data-tone={impact}>{badgeLabel(impact)}</span>;
}

const eventsQuery = { days: 30, limit: 4 };

function NewsUpcomingEvents() {
  const [revision, setRevision] = useState(0);
  const { data, status } = useMarketEvents(marketEventsDataService, revision, eventsQuery);
  const events = data?.events ?? [];
  const today = istDate.format(Date.now());
  const sourceFailed = data?.sources.some(({ lastFailedSyncAt, lastSuccessfulSyncAt }) =>
    lastFailedSyncAt && (!lastSuccessfulSyncAt || Date.parse(lastFailedSyncAt) > Date.parse(lastSuccessfulSyncAt)));

  return <section aria-labelledby="mp-news-events-heading">
    <header className="mp-news-events-heading">
      <h2 id="mp-news-events-heading">Upcoming events</h2>
      {status === 'ready' && sourceFailed && <p className="mp-news-meta">Some calendar sources are out of date.</p>}
    </header>
    {data?.demo && <p className="mp-news-note">Demo schedule</p>}
    {status === 'loading' && <p className="mp-news-note" role="status">{data ? 'Refreshing events…' : 'Loading events…'}</p>}
    {status === 'unavailable' && <p className="mp-news-note" role="status">
      {data ? 'Showing the last loaded schedule.' : 'Calendar events are unavailable.'}{' '}
      <button className="mp-news-text-button" type="button" onClick={() => setRevision((value) => value + 1)}>Retry calendar</button>
    </p>}
    {status === 'ready' && !events.length && <p className="mp-news-note" role="status">No upcoming events.</p>}
    {events.length > 0 && <table className="mp-news-events">
      <thead><tr><th scope="col">Time (IST)</th><th scope="col">Event</th><th scope="col">Impact</th></tr></thead>
      <tbody>{events.map((event) => {
        const timing = event.timing === 'TIME_TBD' ? 'Time TBD' : eventClock(event);
        const timed = timing !== 'All day' && timing !== 'Time TBD';
        return <tr key={event.eventKey}>
          <td className="mp-news-event-time">
            {event.displayDate !== today && <time className="mp-news-meta" dateTime={event.displayDate}>
              {eventDate.format(new Date(event.displayDate))}
            </time>}
            {timed ? <time dateTime={event.startsAt}>{timing} IST</time> : <span>{timing}</span>}
          </td>
          <th scope="row">{event.title}{event.status === 'TENTATIVE' && <small className="mp-news-meta"> · Tentative</small>}</th>
          <td><NewsImpactBadge impact={impactOf(event.impact)} /></td>
        </tr>;
      })}</tbody>
    </table>}
    <MarketLink href="/calendar" className="mp-news-calendar-link">
      <CalendarDots size={17} aria-hidden="true" /> Open calendar <ArrowRight size={16} aria-hidden="true" />
    </MarketLink>
  </section>;
}

export function NewsRail({ catalysts = [], status }: { catalysts?: NewsCatalyst[]; status: 'loading' | 'ready' | 'unavailable' }) {
  return <aside className="mp-news-rail" aria-label="Market context">
    <section aria-labelledby="mp-news-impact-heading">
      <h2 id="mp-news-impact-heading">Market impact</h2>
      {catalysts.length > 0 ? <ul className="mp-news-catalysts">
        {catalysts.slice(0, 4).map(({ instrument, reason, direction }) =>
          <li key={`${instrument}:${reason}:${direction}`}>
            <strong>{instrument}</strong><span>{reason}</span>
            <span className="mp-news-badge" data-tone={direction}>{badgeLabel(direction)}</span>
          </li>)}
      </ul> : <p className="mp-news-note" role="status">
        {status === 'loading' ? 'Loading market catalysts…' : 'No structured catalyst data available.'}
      </p>}
    </section>
    <NewsUpcomingEvents />
  </aside>;
}
