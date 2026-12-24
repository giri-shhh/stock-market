import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import CalendarPage from './CalendarPage';
import type { MarketEvent, MarketEventsDataService, MarketEventsResponse } from './marketEventsDataService';

const holiday: MarketEvent = {
  eventKey: 'NYSE:holiday', title: 'NYSE holiday', displayDate: '2026-11-26', eventDate: '2026-11-26',
  category: 'HOLIDAY', group: 'HOLIDAYS', timing: 'ALL_DAY', country: 'US', exchange: 'NYSE',
  status: 'SCHEDULED', source: 'NYSE', sourceTimezone: 'America/New_York',
};
const winterCpi: MarketEvent = {
  eventKey: 'BLS:winter', title: 'US CPI', displayDate: '2026-11-26', startsAt: '2026-11-26T13:30:00Z',
  category: 'CPI', group: 'MACRO', timing: 'TIMED', country: 'US', impact: 'HIGH', status: 'RESCHEDULED',
  source: 'BLS', sourceUrl: 'https://www.bls.gov/schedule/news_release/cpi.htm', lastVerifiedAt: '2026-11-25T01:30:00Z',
  values: { forecast: '2.7%' },
};
const summerCpi = {
  ...winterCpi, eventKey: 'BLS:summer', displayDate: '2026-07-14', startsAt: '2026-07-14T12:30:00Z',
};
const rbi: MarketEvent = {
  eventKey: 'RBI:policy', title: 'RBI decision', displayDate: '2026-11-27',
  category: 'MPC', group: 'CENTRAL_BANKS', timing: 'TIME_TBD', country: 'IN', impact: 'HIGH', status: 'TENTATIVE',
};
const sources: MarketEventsResponse['sources'] = [
  { source: 'BLS', group: 'MACRO', lastSuccessfulSyncAt: '2026-11-26T01:30:00Z' },
  { source: 'RBI', group: 'CENTRAL_BANKS', lastSuccessfulSyncAt: '2026-11-26T01:30:00Z' },
  { source: 'NYSE', group: 'HOLIDAYS', lastSuccessfulSyncAt: '2026-11-26T01:30:00Z' },
];

function serviceWith(events: MarketEvent[] = [holiday, winterCpi, rbi, summerCpi]) {
  const loadEvents = vi.fn<MarketEventsDataService['loadEvents']>(async (query) => ({
    sources,
    events: 'from' in query ? events.filter((event) => event.displayDate >= query.from && event.displayDate < query.to
      && (!query.groups || query.groups.split(',').includes(event.group!)) && (!query.impact || event.impact === query.impact)
      && (!query.country || query.country === event.country)) : [],
  }));
  return { loadEvents };
}

function History() {
  const navigate = useNavigate();
  const location = useLocation();
  return <>
    <button onClick={() => navigate(-1)}>Back</button>
    <button onClick={() => navigate(1)}>Forward</button>
    <output aria-label="Query">{location.search}</output>
  </>;
}

function open(search: string, service = serviceWith()) {
  render(<MemoryRouter initialEntries={['/calendar' + search]}><History /><CalendarPage service={service} /></MemoryRouter>);
  return service.loadEvents;
}

const dayPanel = () => within(screen.getByRole('region', { name: /^(Thu|Fri|Tue),/ }));
const viewButton = (name: string) => screen.getByRole('button', { name });

afterEach(() => vi.restoreAllMocks());

describe('Market Calendar', () => {
  it('shows Monday first and fetches all 42 displayed days', async () => {
    const load = open('?date=2026-11-26&view=month');
    const calendar = within(screen.getByRole('region', { name: 'Month calendar' }));
    expect(calendar.getAllByRole('columnheader')[0]).toHaveTextContent('Mon');
    expect(calendar.getAllByRole('cell')).toHaveLength(42);
    expect(document.querySelector('[data-date="2026-10-26"]')).toBeInTheDocument();
    expect(document.querySelector('[data-date="2026-12-06"]')).toBeInTheDocument();
    expect(load).toHaveBeenCalledWith(expect.objectContaining({ from: '2026-10-26', to: '2026-12-07' }), expect.any(AbortSignal));
    expect(await dayPanel().findByRole('button', { name: /NYSE holiday/ })).toHaveTextContent('All day');
  });

  it('preserves exchange dates and shows IST times across US daylight saving and Time TBD', async () => {
    open('?date=2026-11-26&view=week');
    expect(await dayPanel().findByRole('button', { name: /US CPI/ })).toHaveTextContent('19:00');
    expect(dayPanel().getByRole('button', { name: /NYSE holiday/ })).toHaveTextContent('All day');
    const grid = within(screen.getByRole('region', { name: 'Week calendar' }));
    expect(grid.getByText('All day / TBD')).toBeVisible();
    expect(grid.getByText('RBI decision').parentElement).toHaveTextContent('Time TBD');
    fireEvent.change(screen.getByLabelText('Choose calendar date'), { target: { value: '2026-07-14' } });
    expect(await dayPanel().findByRole('button', { name: /US CPI/ })).toHaveTextContent('18:00');
  });

  it('restores the selected date, view, category, and impact via browser history', async () => {
    const load = open('?date=2026-11-26&view=month');
    await dayPanel().findByRole('button', { name: /US CPI/ });
    const grid = within(screen.getByRole('region', { name: 'Month calendar' }));
    fireEvent.click(grid.getByRole('link', { name: /November 27|27 November/ }));
    expect(dayPanel().getByRole('button', { name: /RBI decision/ })).toHaveTextContent('Time TBD');
    fireEvent.click(viewButton('Macro'));
    fireEvent.click(screen.getByLabelText('High impact only'));
    fireEvent.click(viewButton('Agenda'));
    await waitFor(() => expect(load).toHaveBeenCalledWith(expect.objectContaining({
      from: '2026-11-01', to: '2026-12-01', groups: 'MACRO', impact: 'HIGH',
    }), expect.any(AbortSignal)));
    expect(screen.getByLabelText('Query')).toHaveTextContent('date=2026-11-27&view=agenda&groups=MACRO&impact=HIGH');
    fireEvent.click(viewButton('Back'));
    expect(viewButton('Month')).toHaveAttribute('aria-pressed', 'true');
    expect(viewButton('Macro')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByLabelText('High impact only')).toBeChecked();
    fireEvent.click(viewButton('Back'));
    expect(screen.getByLabelText('High impact only')).not.toBeChecked();
    fireEvent.click(viewButton('Forward'));
    fireEvent.click(viewButton('Forward'));
    expect(viewButton('Agenda')).toHaveAttribute('aria-pressed', 'true');
    expect(dayPanel().getByRole('heading')).toHaveTextContent('Fri, 27 Nov');
    expect(screen.queryByText('NYSE holiday')).toBeNull();
  });

  it('defaults to Agenda on narrow screens and exposes details with keyboard focus restoration', async () => {
    const matchMedia = window.matchMedia;
    vi.spyOn(window, 'matchMedia').mockImplementation((query) => ({ ...matchMedia(query), matches: query.includes('640px') }));
    open('?date=2026-11-26');
    expect(viewButton('Agenda')).toHaveAttribute('aria-pressed', 'true');
    const opener = await dayPanel().findByRole('button', { name: /US CPI/ });
    opener.focus();
    fireEvent.click(opener);
    const dialog = within(screen.getByRole('dialog', { name: 'US CPI' }));
    expect(dialog.getByRole('link', { name: 'BLS' })).toHaveAttribute('href', winterCpi.sourceUrl);
    expect(dialog.getByText('Rescheduled')).toBeVisible();
    expect(dialog.getByText('2.7%')).toBeVisible();
    expect(dialog.getAllByText('—')).toHaveLength(2);
    expect(dialog.getByRole('button', { name: 'Close event details' })).toHaveFocus();
    fireEvent.keyDown(dialog.getByRole('button', { name: 'Close event details' }), { key: 'Escape' });
    expect(opener).toHaveFocus();
  });

  it('distinguishes loading, empty coverage, missing sources, and refresh failure', async () => {
    const service = serviceWith([]);
    let finish!: (value: MarketEventsResponse) => void;
    service.loadEvents.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    open('?date=2026-11-26&view=month', service);
    expect(screen.getByText('Loading market events…')).toBeVisible();
    await act(async () => finish({ events: [], sources }));
    expect(screen.getByText('No events match your filters in this period.')).toBeVisible();
    expect(screen.getByText('Some sources are stale. Showing their last synced events.')).toBeVisible();
    fireEvent.click(viewButton('Earnings'));
    expect(await screen.findByText('No configured source for Earnings.')).toBeVisible();
    fireEvent.click(viewButton('Clear categories'));
    expect(await screen.findByText('No events match your filters in this period.')).toBeVisible();
    service.loadEvents.mockRejectedValue(new Error('service failed'));
    fireEvent.click(viewButton('Refresh'));
    expect(await screen.findByText('Calendar refresh failed. Showing the last loaded schedule.')).toBeVisible();
  });

  it('distinguishes a failed first sync from sources awaiting their first attempt', async () => {
    const service = serviceWith([]);
    const failedSource = { ...sources[0], lastSuccessfulSyncAt: null, lastFailedSyncAt: '2026-11-26T01:30:00Z' };
    service.loadEvents.mockResolvedValue({ events: [], sources: [failedSource, ...sources.slice(1)] });
    open('?date=2026-11-26&view=month&groups=MACRO', service);
    const summary = await screen.findByText('Source freshness · Source sync failed');
    expect(screen.getByText('Calendar sources have no data yet. Check source freshness for sync failures.')).toBeVisible();
    expect(summary.closest('details')).toHaveTextContent('BLS · Sync failed');

    service.loadEvents.mockResolvedValue({ events: [], sources: [
      failedSource, { ...sources[1], lastSuccessfulSyncAt: null }, sources[2],
    ] });
    fireEvent.click(viewButton('Refresh'));
    expect(await screen.findByText('Source freshness · Source sync failed · Some sources awaiting data')).toBeVisible();
    expect(summary.closest('details')).toHaveTextContent('RBI · Awaiting first sync');
  });
});
