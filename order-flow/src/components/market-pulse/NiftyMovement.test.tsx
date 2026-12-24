import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { useNiftyMovement } from '@/features/market-pulse/useNiftyMovement';
import { GroupedMovement } from './GroupedMovement';
import { MarketBreadth } from './MarketBreadth';
import { MovementRangeSlider } from './MovementRangeSlider';
import { MovementSelection } from './MovementSelection';
import { NiftyMovement } from './NiftyMovement';

afterEach(() => vi.unstubAllGlobals());

function TestMovement({ marketClosed, breadth = false }: { marketClosed: boolean; breadth?: boolean }) {
  const movement = useNiftyMovement([], marketClosed);
  return <MemoryRouter><NiftyMovement movement={movement} />{breadth && <MarketBreadth movement={movement} />}
    <Location /></MemoryRouter>;
}

function Location() {
  return <output aria-label="Current route">{useLocation().pathname}</output>;
}

it('inspects partial quotes and reuses one batch of daily closes across periods', async () => {
  const key = 'NSE_EQ|IN0000000001';
  const roster = [
    { symbol: 'ULTRACEMCO', name: 'UltraTech Cement', sector: 'Cement', instrumentKey: key,
      quote: { value: 102, changePercent: 2, session: '2026-11-30', marketState: 'CLOSED' } },
    { symbol: 'BANK', name: 'Bank', sector: 'Finance', instrumentKey: 'NSE_EQ|IN0000000002', quote: null },
  ];
  const history = { loading: false, sessions: [
    { date: '2026-11-23', closes: { [key]: 104 } }, { date: '2026-10-30', closes: { [key]: 102 } },
  ] };
  const fetcher = vi.fn(async (url: string) => Response.json(url.endsWith('/constituents') ? roster : history));
  vi.stubGlobal('fetch', fetcher);
  render(<TestMovement marketClosed breadth />);
  const tile = await screen.findByRole('link', { name: 'ULTRACEMCO, 1D change +2.00%' });
  expect(within(tile).getByText('ULTRACEMCO')).toBeVisible();
  expect(tile.querySelector('img')).toBeNull();
  const breadth = within(screen.getByRole('region', { name: 'Market Breadth' }));
  const metric = (label: string) => breadth.getByText(label).nextElementSibling;
  const period = within(screen.getByRole('group', { name: 'Movement period' }));
  expect(period.getByRole('button', { name: '1D' })).toHaveAttribute('aria-pressed', 'true');
  expect(screen.getByRole('link', { name: 'BANK, 1D change unavailable' })).toHaveTextContent('—');
  expect(breadth.getByText('Market closed')).toBeVisible();
  expect(breadth.getByText('1 of 2 available')).toBeVisible();
  expect(metric('Advancing')).toHaveTextContent('1');
  expect(metric('Declining')).toHaveTextContent('0');
  expect(metric('A/D ratio')).toHaveTextContent('—');
  expect(metric('Net advances')).toHaveTextContent('+1');
  expect(fetcher).toHaveBeenCalledTimes(2);
  fireEvent.focus(tile);
  expect(screen.queryByRole('dialog')).toBeNull();
  fireEvent.click(period.getByRole('button', { name: '1W' }));
  expect(await screen.findByRole('link', { name: 'ULTRACEMCO, 1W change −1.92%' })).toBeVisible();
  expect(metric('Declining')).toHaveTextContent('1');
  expect(metric('A/D ratio')).toHaveTextContent('0.00');
  fireEvent.click(period.getByRole('button', { name: '1M' }));
  expect(screen.getByRole('link', { name: 'ULTRACEMCO, 1M change 0.00%' })).toBeVisible();
  expect(metric('Unchanged')).toHaveTextContent('1');
  expect(metric('Net advances')).toHaveTextContent('0');
  fireEvent.click(period.getByRole('button', { name: '1D' }));
  fireEvent.click(period.getByRole('button', { name: '1W' }));
  expect(screen.getByRole('link', { name: 'ULTRACEMCO, 1W change −1.92%' })).toBeVisible();
  expect(fetcher).toHaveBeenCalledTimes(2);
});

it('replaces the archive skeleton with a retry when the follow-up request fails', async () => {
  let polls = 0;
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url.endsWith('/constituents')) return Response.json([{ symbol: 'BANK', name: 'Bank', sector: 'Finance', quote: null }]);
    return ++polls === 1 ? Response.json({ loading: true, sessions: [] }) : new Response(null, { status: 503 });
  }));
  vi.useFakeTimers();
  try {
    render(<TestMovement marketClosed={false} breadth />);
    await act(async () => {});
    fireEvent.click(screen.getByRole('button', { name: '1W' }));
    await act(async () => {});
    expect(screen.getByRole('region', { name: 'NIFTY 50 Movement' })).toHaveAttribute('aria-busy', 'true');
    await act(async () => { await vi.advanceTimersByTimeAsync(3_000); });
    expect(screen.getByText('Could not load constituent history.')).toBeVisible();
    expect(screen.getByText('Could not load trading dates.')).toBeVisible();
    expect(screen.getByRole('button', { name: 'BANK, 1W change unavailable' })).toBeVisible();
    const breadth = within(screen.getByRole('region', { name: 'Market Breadth' }));
    expect(breadth.getByText('0 of 1 available')).toBeVisible();
    expect(breadth.getByText('Net advances').nextElementSibling).toHaveTextContent('—');
  } finally {
    vi.useRealTimers();
  }
});

it('shows only the active day number while adjusting the date slider', () => {
  const buckets = ['2026-12-05', '2026-12-11', '2026-12-16'].map((date) => ({ start: date, end: date }));
  render(<MovementRangeSlider buckets={buckets} onCommit={vi.fn()} onReset={vi.fn()} />);
  const slider = screen.getByRole('group', { name: 'Historical date range' });
  const start = within(slider).getByRole('slider', { name: 'Start date' });
  const track = start.parentElement!;
  track.parentElement!.setPointerCapture = vi.fn();
  vi.spyOn(track, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 100, 4));
  expect(slider.textContent).toBe('');
  fireEvent.pointerDown(start, { pointerId: 1, button: 0, clientX: 50 });
  expect(slider.textContent).toBe('11');
  fireEvent.pointerMove(start, { pointerId: 1, clientX: 0 });
  expect(slider.textContent).toBe('5');
  expect(start).toHaveAttribute('aria-valuetext', '05 Dec 2026');
  fireEvent.pointerUp(start, { pointerId: 1 });
  expect(slider.textContent).toBe('');
});

it('snaps to available sessions, debounces keyboard changes and ignores superseded returns', async () => {
  const key = 'NSE_EQ|IN0000000001';
  const dates = ['2026-11-06', '2026-11-09', '2026-11-11', '2026-11-12', '2026-12-01'];
  const requests: { url: string; signal: AbortSignal; complete: (response: Response) => void }[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, { signal }: RequestInit) => {
    if (url.endsWith('/constituents')) {
      return Response.json([{ symbol: 'BANK', name: 'Bank', sector: 'Finance', instrumentKey: key,
        quote: { value: 120, changePercent: 2 } }]);
    }
    if (url.endsWith('/constituent-history')) {
      return Response.json({ loading: false, sessions: dates.map((date) => ({ date, closes: {} })) });
    }
    return new Promise<Response>((complete) => requests.push({ url, signal: signal!, complete }));
  }));
  vi.useFakeTimers();
  try {
    render(<TestMovement marketClosed={false} />);
    await act(async () => {});
    const start = screen.getByRole('slider', { name: 'Start date' });
    const end = screen.getByRole('slider', { name: 'End date' });
    expect(screen.getByRole('group', { name: '1D constituent returns' })).toAppearBefore(start);
    expect(end).toAppearBefore(screen.getByRole('img', { name: /Heatmap scale/ }));
    fireEvent.keyDown(start, { key: 'ArrowLeft' });
    fireEvent.keyDown(end, { key: 'ArrowLeft' });
    expect(end).toHaveAttribute('aria-valuetext', '12 Nov 2026');
    const dateRange = screen.getByRole('group', { name: 'Historical date range' });
    expect(dateRange.textContent).toBe('12');
    fireEvent.keyUp(end, { key: 'ArrowLeft' });
    expect(dateRange.textContent).toBe('');
    expect(requests).toHaveLength(0);
    await act(async () => { await vi.advanceTimersByTimeAsync(180); });
    expect(requests[0].url).toContain('start=2026-11-11&end=2026-11-12');
    fireEvent.keyDown(start, { key: 'End' });
    expect(start).toHaveAttribute('aria-valuenow', end.getAttribute('aria-valuenow'));
    expect(requests[0].signal.aborted).toBe(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(180); });
    expect(requests[1].url).toContain('start=2026-11-12&end=2026-11-12');
    await act(async () => { requests[1].complete(Response.json({ loading: false, returns: { [key]: 5 } })); });
    await act(async () => { requests[0].complete(Response.json({ loading: false, returns: { [key]: 50 } })); });
    expect(screen.getByRole('link', { name: 'BANK, Range change +5.00%' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '1W' }));
    expect(requests[2].url).toContain('start=2026-11-09&end=2026-11-12');
    fireEvent.click(screen.getByRole('button', { name: '1M' }));
    fireEvent.keyDown(screen.getByRole('slider', { name: 'End date' }), { key: 'End' });
    await act(async () => { await vi.advanceTimersByTimeAsync(180); });
    expect(requests.at(-1)?.url).toContain('start=2026-11-06&end=2026-12-01');
    const slider = within(screen.getByRole('group', { name: 'Historical date range' }));
    const reset = slider.getByRole('button', { name: 'Back to latest' });
    expect(reset.textContent).toBe('');
    fireEvent.click(reset);
    expect(screen.queryByRole('button', { name: 'Back to latest' })).toBeNull();
    expect(slider.getByRole('slider', { name: 'End date' })).toHaveFocus();
    expect(requests.at(-1)?.signal.aborted).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: '1D' }));
    expect(screen.getByRole('link', { name: 'BANK, 1D change +2.00%' })).toBeVisible();
  } finally {
    vi.useRealTimers();
  }
});

it('changes grouping without touching period, historical dates, tile values or colors', async () => {
  const bank = 'NSE_EQ|IN0000000001';
  const other = 'NSE_EQ|IN0000000002';
  const fetcher = vi.fn(async (url: string) => {
    if (url.endsWith('/constituents')) return Response.json([
      { symbol: 'BANK', name: 'Bank', sector: 'Finance', instrumentKey: bank, stockId: 'nse-bank', quote: null },
      { symbol: 'OTHER', name: 'Other', instrumentKey: other, stockId: 'nse-other', quote: null },
    ]);
    if (url.endsWith('/constituent-history')) return Response.json({ loading: false, sessions: [
      { date: '2026-11-16', closes: {} }, { date: '2026-11-24', closes: {} }, { date: '2026-11-30', closes: {} },
    ] });
    if (url.includes('/constituent-movement?')) return Response.json({ loading: false, returns: { [bank]: 3, [other]: -2 } });
    if (url.endsWith('/nse-bank/financials')) return Response.json([
      { periodEnd: '2026-09-30', revenue: 120, netProfit: 90 }, { periodEnd: '2026-06-30', revenue: 100, netProfit: 100 },
    ]);
    if (url.endsWith('/nse-bank/fundamentals')) return Response.json([
      { label: 'ROE', value: '15%', fetchedAt: Date.parse('2026-12-08T03:00:00Z') },
      { label: 'P/E', value: '10', fetchedAt: Date.parse('2026-12-08T03:00:00Z') },
    ]);
    return Response.json([]);
  });
  vi.stubGlobal('fetch', fetcher);

  const { unmount } = render(<TestMovement marketClosed={false} breadth />);
  const select = screen.getByRole('combobox', { name: 'Group by' });
  expect(select).toHaveValue('Ungrouped');
  fireEvent.click(screen.getByRole('button', { name: '1W' }));
  const slider = await screen.findByRole('slider', { name: 'Start date' });
  fireEvent.keyDown(slider, { key: 'Home' });
  const bankTile = await screen.findByRole('link', { name: 'BANK, Range change +3.00%' });
  const breadth = within(screen.getByRole('region', { name: 'Market Breadth' }));
  expect(breadth.getByText('Advancing').nextElementSibling).toHaveTextContent('1');
  expect(breadth.getByText('Declining').nextElementSibling).toHaveTextContent('1');
  const otherTile = screen.getByRole('link', { name: /OTHER, Range change/ });
  const colors = [bankTile, otherTile].map((tile) => tile.style.getPropertyValue('--mp-movement-fill'));
  const dates = screen.getAllByRole('slider').map((handle) => handle.getAttribute('aria-valuetext'));

  fireEvent.focus(select);
  fireEvent.change(select, { target: { value: 'Sector' } });
  expect(within(screen.getByRole('group', { name: 'Finance' })).getByRole('link')).toHaveAccessibleName('BANK, Range change +3.00%');
  expect(within(screen.getByRole('group', { name: 'Unclassified' })).getByRole('link')).toHaveAccessibleName(/OTHER, Range change/);
  expect(screen.getByText('Current sector roster')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
  expect(screen.getByLabelText('Heatmap zoom level')).toHaveTextContent('120%');
  fireEvent.change(select, { target: { value: 'Growth' } });
  expect(await screen.findByRole('group', { name: 'Revenue growth ≥10%' })).toBeVisible();
  expect(screen.getByLabelText('Heatmap zoom level')).toHaveTextContent('100%');
  expect(within(screen.getByRole('group', { name: 'No data' })).getAllByRole('link')).toHaveLength(1);
  fireEvent.change(select, { target: { value: 'Strong Earnings' } });
  expect(screen.getByRole('group', { name: 'Other earnings' })).toBeVisible();
  fireEvent.change(select, { target: { value: 'Strong Fundamentals' } });
  expect(screen.getByRole('group', { name: 'Strong fundamentals' })).toBeVisible();
  expect(screen.getByText('8 Dec 2026', { selector: 'time' })).toBeVisible();
  expect(screen.getByRole('option', { name: /Dividend Yield.*No dividend yields/ })).toBeDisabled();
  expect(screen.getAllByRole('slider').map((handle) => handle.getAttribute('aria-valuetext'))).toEqual(dates);
  expect(screen.getByRole('button', { name: '1W' })).toHaveAttribute('aria-pressed', 'true');
  expect([screen.getByRole('link', { name: 'BANK, Range change +3.00%' }),
    screen.getByRole('link', { name: /OTHER, Range change/ })]
    .map((tile) => tile.style.getPropertyValue('--mp-movement-fill'))).toEqual(colors);
  expect(fetcher.mock.calls.filter(([url]) => url.includes('/constituent-movement?'))).toHaveLength(1);

  unmount();
  render(<TestMovement marketClosed={false} />);
  expect(screen.getByRole('combobox', { name: 'Group by' })).toHaveValue('Strong Fundamentals');
  expect(screen.getByRole('button', { name: '1D' })).toHaveAttribute('aria-pressed', 'true');
});

it('opens a stock on click and suppresses the click after a pan', () => {
  const stock = { id: 'stock', symbol: 'BANK', name: 'Bank', change: 2, timestamp: null, marketState: 'OPEN' };
  render(<MemoryRouter><MovementSelection stocks={[stock]}><GroupedMovement groups={[{ label: 'Finance', stocks: [stock] }]} stocks={[stock]}
    period="1D" historical={false} label="1D constituent returns" /></MovementSelection></MemoryRouter>);
  const tile = screen.getByRole('button', { name: 'BANK, 1D change +2.00%' });
  fireEvent.pointerDown(tile, { pointerId: 1, button: 0, clientX: 100, clientY: 100 });
  fireEvent.pointerMove(tile, { pointerId: 1, clientX: 140, clientY: 100 });
  fireEvent.pointerUp(tile, { pointerId: 1, clientX: 140, clientY: 100 });
  fireEvent.click(tile, { detail: 1 });
  expect(screen.queryByRole('dialog')).toBeNull();
  fireEvent.pointerDown(tile, { pointerId: 1, button: 0, clientX: 100, clientY: 100 });
  fireEvent.pointerMove(tile, { pointerId: 1, clientX: 102, clientY: 100 });
  fireEvent.pointerUp(tile, { pointerId: 1, clientX: 102, clientY: 100 });
  fireEvent.click(tile, { detail: 1 });
  expect(within(screen.getByRole('dialog', { name: 'BANK' })).getByText('Bank')).toBeVisible();
});

it('opens immediately, preserves modified clicks, restores focus and routes on double-click', async () => {
  const key = 'NSE_EQ|IN0000000091';
  const other = 'NSE_EQ|IN0000000092';
  const timestamp = Date.parse('2026-11-30T10:25:40Z');
  const requests: { signal: AbortSignal; complete: (response: Response) => void }[] = [];
  const fetcher = vi.fn(async (url: string, { signal }: RequestInit) => {
    if (url.endsWith('/constituents')) return Response.json([
      { stockId: 'nse-test-bank', instrumentKey: key, symbol: 'BANK', name: 'Test Bank', sector: 'Finance',
        quote: { value: 102, changePercent: 2, session: '2026-11-30', timestamp, marketState: 'CLOSED' } },
      { stockId: 'nse-test-other', instrumentKey: other, symbol: 'OTHER', name: 'Other Company' },
    ]);
    if (url.endsWith('/constituent-history')) return Response.json({ loading: false, sessions: [
      { date: '2026-10-30', closes: { [key]: 100 } }, { date: '2026-11-23', closes: { [key]: 104 } },
      { date: '2026-11-27', closes: { [key]: 101 } }, { date: '2026-11-30', closes: { [key]: 102 } },
    ] });
    if (url.endsWith('/nse-test-bank/stats')) {
      return new Promise<Response>((complete) => requests.push({ signal: signal!, complete }));
    }
    if (url.includes('/constituent-movement?')) return Response.json({ loading: false, returns: { [key]: 3 } });
    return new Response(null, { status: 404 });
  });
  vi.stubGlobal('fetch', fetcher);
  render(<TestMovement marketClosed />);
  const bank = await screen.findByRole('link', { name: 'BANK, 1D change +2.00%' });
  const otherTile = screen.getByRole('link', { name: 'OTHER, 1D change unavailable' });
  expect(bank).toHaveAttribute('href', '/stocks/nse-test-bank');
  expect(otherTile).toHaveAttribute('href', '/stocks/nse-test-other');
  const dialog = () => screen.getByRole('dialog');

  fireEvent.click(bank, { detail: 1 });
  expect(dialog()).toHaveAccessibleName('BANK');
  expect(dialog()).toHaveTextContent('Test Bank');
  expect(dialog()).toHaveTextContent('15:55:40 IST');
  expect(dialog()).toHaveTextContent('+2.00%');
  expect(within(dialog()).queryByRole('link')).toBeNull();
  fireEvent.click(bank, { detail: 1 });
  expect(screen.getAllByRole('dialog')).toHaveLength(1);

  for (const modifier of [{ ctrlKey: true }, { metaKey: true }]) {
    const target = vi.fn((event: MouseEvent) => {
      expect(event.defaultPrevented).toBe(false);
      event.preventDefault();
    });
    document.addEventListener('click', target, { once: true });
    fireEvent.click(otherTile, { ...modifier, detail: 1 });
    expect(target).toHaveBeenCalledOnce();
    expect(dialog()).toHaveAccessibleName('BANK');
    expect(screen.getByLabelText('Current route')).toHaveTextContent('/');
  }

  fireEvent.click(otherTile);
  expect(dialog()).toHaveAccessibleName('OTHER');
  expect(dialog().querySelector('.mp-spark')).toBeNull();
  expect(within(dialog()).getByText('Previous close').nextElementSibling).toHaveClass('mp-movement-missing');
  expect(requests[0].signal.aborted).toBe(true);
  await act(async () => requests[0].complete(Response.json({ session: '2026-11-30', open: 99, yearHigh: 123, yearLow: 70 })));
  expect(dialog()).toHaveAccessibleName('OTHER');
  expect(dialog()).not.toHaveTextContent('123.00');

  fireEvent.keyDown(dialog(), { key: 'Escape' });
  expect(otherTile).toHaveFocus();
  expect(screen.queryByRole('dialog')).toBeNull();
  fireEvent.keyDown(bank, { key: ' ' });
  expect(dialog()).toHaveFocus();
  fireEvent.click(within(dialog()).getByRole('button', { name: 'Close stock details' }));
  expect(bank).toHaveFocus();
  fireEvent.keyDown(bank, { key: 'Enter' });
  expect(dialog()).toHaveFocus();
  fireEvent.click(document.body);
  expect(screen.queryByRole('dialog')).toBeNull();

  for (const [period, change] of [['1W', '\u22121.92%'], ['1M', '+2.00%']]) {
    fireEvent.click(screen.getByRole('button', { name: period }));
    fireEvent.click(await screen.findByRole('link', { name: `BANK, ${period} change ${change}` }));
    expect(dialog()).toHaveTextContent(change);
    expect(dialog()).toHaveTextContent('Latest quote');
    expect(dialog()).toHaveTextContent('30 Nov 2026');
    expect(dialog().querySelector('.mp-spark')).toBeVisible();
  }

  fireEvent.click(screen.getByRole('button', { name: '1D' }));
  fireEvent.keyDown(screen.getByRole('slider', { name: 'Start date' }), { key: 'Home' });
  const custom = await screen.findByRole('link', { name: 'BANK, Range change +3.00%' });
  fireEvent.click(custom, { detail: 1 });
  expect(dialog()).toHaveTextContent('+3.00%');
  expect(dialog()).toHaveTextContent('Custom range');
  expect(dialog()).toHaveTextContent('30 Oct 2026');
  fireEvent.click(custom, { detail: 2 });
  fireEvent.doubleClick(custom, { detail: 2 });
  expect(screen.getByLabelText('Current route')).toHaveTextContent('/stocks/nse-test-bank');
  expect(screen.queryByRole('dialog')).toBeNull();
});
