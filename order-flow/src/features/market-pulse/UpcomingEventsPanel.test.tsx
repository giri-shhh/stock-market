import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { UpcomingEventsPanel } from '@/components/market-pulse/UpcomingEventsPanel';
import { marketEventsDataService, type MarketEventsResponse } from './marketEventsDataService';

const schedule: MarketEventsResponse = {
  events: [
    {
      eventKey: 'BLS:summer', title: 'Consumer Price Index', category: 'CPI', country: 'US',
      displayDate: '2026-07-14', startsAt: '2026-07-14T12:30:00Z', status: 'CONFIRMED',
      sourceUrl: 'https://www.bls.gov/schedule/news_release/cpi.htm',
    },
    {
      eventKey: 'RBI:meeting', title: 'RBI MPC decision', category: 'MPC', country: 'IN',
      displayDate: '2026-07-14', status: 'TENTATIVE',
      sourceUrl: 'https://www.rbi.org.in/Scripts/FS_PressRelease.aspx?prid=62422',
    },
    {
      eventKey: 'BLS:winter', title: 'Producer Price Index', category: 'PPI', country: 'US',
      displayDate: '2026-12-15', startsAt: '2026-12-15T13:30:00Z', status: 'CONFIRMED',
      sourceUrl: 'https://www.bls.gov/schedule/news_release/ppi.htm',
    },
  ],
  sources: [
    { source: 'BLS', lastSuccessfulSyncAt: '2026-07-14T00:30:00Z' },
    { source: 'RBI', lastSuccessfulSyncAt: null },
  ],
};

const panel = (revision = 0) => <UpcomingEventsPanel service={marketEventsDataService} revision={revision} />;

afterEach(() => vi.restoreAllMocks());

describe('scheduled market events', () => {
  it('shows IST times and tentative events, then retains the schedule and freshness on a failed refresh', async () => {
    const fetchEvents = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(Response.json(schedule))
      .mockResolvedValueOnce(Response.json({}, { status: 503 }));
    const { rerender } = render(panel());
    const events = screen.getByRole('region', { name: 'Upcoming Events' });
    expect(events).toHaveAttribute('aria-busy', 'true');
    expect(events.querySelectorAll('.mp-event-list li')).toHaveLength(5);
    expect(screen.queryByText('No scheduled events')).toBeNull();
    expect(await screen.findByText('6:00 PM IST')).toBeVisible();
    expect(events).not.toHaveAttribute('aria-busy');
    expect(screen.getByText('7:00 PM IST')).toBeVisible();
    expect(screen.getByText('Time TBD')).toBeVisible();
    expect(screen.getByText('Tentative')).toBeVisible();
    expect(screen.getByRole('link', { name: 'RBI MPC decision' })).toHaveAttribute('href', schedule.events[1].sourceUrl);
    expect(fetchEvents).toHaveBeenCalledWith('/api/market-events?days=30&limit=5', { signal: expect.any(AbortSignal) });

    rerender(panel(1));
    expect(await screen.findByText(/Calendar refresh failed/)).toBeVisible();
    expect(screen.getByText('Time TBD')).toBeVisible();
    expect(screen.getByText(/06:00 IST/)).toHaveAttribute('datetime', '2026-07-14T00:30:00Z');
  });

  it('links the schedule preview to the calendar page', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json(schedule));
    render(panel());
    await screen.findByText('Time TBD');
    expect(screen.getByRole('link', { name: 'View calendar' })).toHaveAttribute('href', '/calendar');
  });

  it('shows empty results only after a successful query', async () => {
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(Response.json({}, { status: 503 }))
      .mockResolvedValueOnce(Response.json({ events: [], sources: [] }));
    const { rerender } = render(panel());
    expect(await screen.findByText('Scheduled events are temporarily unavailable.')).toBeVisible();
    expect(screen.queryByText('No scheduled events')).toBeNull();
    rerender(panel(1));
    expect(await screen.findByText('No scheduled events')).toBeVisible();
  });

  it('reports an unsynced schedule separately from an empty calendar', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({
      events: [],
      sources: schedule.sources.map(({ source }) => ({ source, lastSuccessfulSyncAt: null })),
    }));
    render(panel());
    expect(await screen.findByText('Waiting for calendar sources to sync.')).toBeVisible();
    expect(screen.queryByText('No scheduled events')).toBeNull();
  });
});
