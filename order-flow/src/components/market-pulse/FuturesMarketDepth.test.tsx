import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { FuturesMarketDepth } from './FuturesMarketDepth';

const now = Date.parse('2026-12-06T10:00:00Z');
const near = { key: 'NSE_FO|11', label: 'NIFTY DEC FUT', expiry: '2026-12-29' };
const far = { key: 'NSE_FO|12', label: 'NIFTY JAN FUT', expiry: '2027-01-25' };
const expired = { key: 'NSE_FO|13', label: 'NIFTY NOV FUT', expiry: '2026-11-24' };

class TestEventSource {
  static instances: TestEventSource[] = [];
  closed = false;
  listeners = new Map<string, (event: MessageEvent<string>) => void>();
  onerror?: () => void;
  constructor(readonly path: string) { TestEventSource.instances.push(this); }
  addEventListener(name: string, handler: (event: MessageEvent<string>) => void) { this.listeners.set(name, handler); }
  close() { this.closed = true; }
  depth(value: unknown) { this.listeners.get('depth')?.(new MessageEvent('depth', { data: JSON.stringify(value) })); }
}

afterEach(() => {
  TestEventSource.instances.length = 0;
  vi.unstubAllGlobals();
});

it('switches from NSE to BSE and closes the old index stream', async () => {
  const sensex = { ...near, key: 'BSE_FO|22', label: 'SENSEX FUT' };
  vi.stubGlobal('fetch', vi.fn(async (url: string) => Response.json(url.endsWith('/futures')
    ? [url.includes('/sensex/') ? sensex : near] : {})));
  vi.stubGlobal('EventSource', TestEventSource);
  const view = render(<FuturesMarketDepth marketClosed={false} now={now} />);
  await screen.findByText(near.label);
  const [old] = TestEventSource.instances;
  view.rerender(<FuturesMarketDepth marketClosed={false} now={now} scope={{
    id: 'sensex', label: 'Sensex', history: false, constituents: true, futuresDepth: true, depthStream: true,
  }} />);
  await screen.findByText(sensex.label);
  expect(old.closed).toBe(true);
  expect(TestEventSource.instances.at(-1)?.path).toContain('/sensex/depth/stream?contract=BSE_FO%7C22');
  expect(screen.queryByText(near.label)).toBeNull();
});

it('sorts available bids, uses shared quantity scaling, and shows cached time for a partial book', async () => {
  const partial = { ...near, timestamp: now - 60_000,
    bids: [{ price: 26190, quantity: 65 }, { price: 26210, quantity: 130 }, { price: 26200, quantity: 65 }],
    asks: [{ price: 26210.1, quantity: 65 }] };
  vi.stubGlobal('fetch', vi.fn(async (url: string) => Response.json(url.endsWith('/futures') ? [far, expired, near] : partial)));
  vi.stubGlobal('EventSource', TestEventSource);
  render(<FuturesMarketDepth now={now} marketClosed />);
  expect(await screen.findByRole('combobox', { name: 'Futures contract' })).toHaveValue(near.key);
  expect(screen.getAllByRole('option')).toHaveLength(2);
  const table = within(await screen.findByRole('table', { name: 'Futures order book' }));
  const [, first, second, third] = table.getAllByRole('row');
  expect(within(first).getAllByRole('cell').map((cell) => cell.textContent)).toEqual(['130', '26,210.00', '26,210.10', '65']);
  expect(within(second).getAllByRole('cell').map((cell) => cell.textContent)).toEqual(['65', '26,200.00', '—', '—']);
  expect(third).toHaveTextContent('26,190.00');
  expect(first.querySelector('[data-side="ask"] i')).toHaveStyle({ inlineSize: '50%' });
  expect(second.querySelector('[data-side="bid"] i')).toHaveStyle({ inlineSize: '50%' });
  expect(table.getByRole('columnheader', { name: 'Ask qty (units)' })).toBeVisible();
  expect(screen.getByText('Spread').nextElementSibling).toHaveTextContent('0.10 pts');
  expect(screen.getByText('Market closed')).toBeVisible();
  expect(screen.getByText('Last snapshot').querySelector('time')).toHaveAttribute('datetime', new Date(now - 60_000).toISOString());
});

it('clears rapid expiry changes, ignores late updates, and keeps one stream through reconnects and remounts', async () => {
  const live = (contract: typeof near, price: number) => ({ key: contract.key, status: 'LIVE',
    book: { ...contract, timestamp: now, bids: [{ price, quantity: 65 }], asks: [] } });
  const pending: { signal: AbortSignal; resolve: (response: Response) => void }[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, { signal }: { signal: AbortSignal }) => url.endsWith('/futures')
    ? Response.json([near, far]) : new Promise<Response>((resolve) => pending.push({ signal, resolve }))));
  vi.stubGlobal('EventSource', TestEventSource);
  const card = <FuturesMarketDepth now={now} marketClosed={false} />;
  const view = render(card);
  const select = await screen.findByRole('combobox', { name: 'Futures contract' });
  const [first] = TestEventSource.instances;
  const bestBid = screen.getByText('Best Bid').nextElementSibling;
  act(() => first.depth(live(near, 26101)));
  expect(bestBid).toHaveTextContent('26,101.00');
  expect(screen.getByText('Spread').nextElementSibling).toHaveTextContent('—');
  act(() => first.onerror?.());
  expect(screen.getByText('Reconnecting')).toBeVisible();
  act(() => first.depth(live(near, 26102)));
  expect(TestEventSource.instances).toHaveLength(1);
  expect(bestBid).toHaveTextContent('26,102.00');

  fireEvent.change(select, { target: { value: far.key } });
  expect(first.closed).toBe(true);
  expect(screen.queryByText('26,102.00')).not.toBeInTheDocument();
  const second = TestEventSource.instances.at(-1)!;
  fireEvent.change(select, { target: { value: near.key } });
  expect(second.closed).toBe(true);
  const latest = TestEventSource.instances.at(-1)!;
  expect(latest.path).toContain(encodeURIComponent(near.key));
  await act(async () => {
    first.depth(live(near, 26301));
    second.depth(live(far, 26302));
    latest.depth(live(far, 26303));
    expect(pending[0].signal.aborted).toBe(true);
    pending[0].resolve(Response.json(live(near, 26304).book));
  });
  expect(screen.queryByRole('table')).not.toBeInTheDocument();
  act(() => latest.depth(live(near, 26500)));
  expect(screen.getByText('Best Bid').nextElementSibling).toHaveTextContent('26,500.00');
  expect(TestEventSource.instances.filter(({ closed }) => !closed)).toEqual([latest]);
  view.unmount();
  expect(latest.closed).toBe(true);
  render(card);
  await screen.findByRole('combobox', { name: 'Futures contract' });
  await waitFor(() => expect(TestEventSource.instances.filter(({ closed }) => !closed)).toHaveLength(1));
});
