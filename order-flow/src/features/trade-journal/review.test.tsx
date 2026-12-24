import { afterEach, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { JournalTradeChart } from './JournalTradeChart';
import { JournalDailyChecklist, JournalTradeReflection, useReview } from './Review';
import type { Session, Trade } from './journal';

vi.mock('@/components/market-pulse/NiftyCandlestickChart', () => ({
  NiftyCandlestickChart: ({ candles, instrument }: { candles: unknown[]; instrument: string }) => (
    <div>
      {instrument} · {candles.length}
    </div>
  ),
}));

const session: Session = { token: 'test', account: 'Manual', cache: new Map(), expire: vi.fn() };
const trade = {
  key: 'first',
  fields: {},
  version: 0,
  position: {
    symbol: 'ABC',
    key: 'NSE_EQ|ABC',
    fills: [{ id: '1', units: 1, price: 20, time: '2025-03-03T09:25:00+05:30' }],
  },
  result: { entry: 20, quantity: 1, complete: false, net: null },
} as Trade;
afterEach(() => {
  vi.unstubAllGlobals();
  session.cache.clear();
});

it('aborts a stale instrument and advances replay one candle at a time', async () => {
  let signal: AbortSignal | undefined;
  const bars = Array.from({ length: 30 }, (_, i) => ({
    start: Date.parse('2025-03-03T09:15:00+05:30') + i * 60000,
    open: 20,
    close: 21,
    high: 22,
    low: 19,
    volume: 100,
  }));
  vi.stubGlobal(
    'fetch',
    vi
      .fn()
      .mockImplementationOnce((_: string, options: RequestInit) => {
        signal = options.signal!;
        return new Promise(() => {});
      })
      .mockResolvedValue(Response.json(bars)),
  );
  const props = { session, date: '2025-03-03', replay: false, setReplay: vi.fn() };
  const view = render(<JournalTradeChart {...props} trade={trade} />);
  const other = { ...trade, key: 'other', position: { ...trade.position, key: 'NSE_EQ|XYZ' } };
  view.rerender(<JournalTradeChart {...props} trade={other} />);
  expect(signal?.aborted).toBe(true);
  await screen.findByText('NSE_EQ|XYZ · 6');
  fireEvent.click(screen.getByText('Replay'));
  expect(props.setReplay).toHaveBeenCalledWith(true);
  view.rerender(<JournalTradeChart {...props} replay trade={other} />);
  fireEvent.click(screen.getByLabelText('Next candle'));
  expect(screen.getByText('NSE_EQ|XYZ · 1')).toBeTruthy();
  fireEvent.click(screen.getByText('Restart'));
  expect(screen.getByText(/Ready to reveal/)).toBeTruthy();
});

function Checklist() {
  const empty = { key: '2025-03-03', fields: {}, version: null };
  const review = useReview(session, empty, empty, vi.fn());
  return <JournalDailyChecklist review={review} />;
}

it('rolls a failed checklist save back and stores a snapshot on retry', async () => {
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ detail: 'Conflict' }, { status: 409 }))
    .mockImplementation(async (_: string, opts: RequestInit) =>
      Response.json({ ...JSON.parse(String(opts.body)), version: 1 }),
    );
  vi.stubGlobal('fetch', fetcher);
  render(<Checklist />);
  const input = screen.getByLabelText('Respected stop-loss') as HTMLInputElement;
  fireEvent.click(input);
  await screen.findByText('Conflict');
  expect(input.checked).toBe(false);
  fireEvent.click(input);
  await screen.findByText('Saved');
  const saved = JSON.parse(fetcher.mock.calls[1][1].body);
  expect(saved.fields.checked).toBe('Respected stop-loss');
  expect(saved.fields.items.split('\n')).toHaveLength(8);
});

it('saves a versioned reflection with a planned stop', async () => {
  const fetcher = vi.fn().mockResolvedValue(Response.json({ ...trade, version: 1 }));
  vi.stubGlobal('fetch', fetcher);
  const refresh = vi.fn();
  render(<JournalTradeReflection trade={trade} session={session} refresh={refresh} />);
  const dialog = document.querySelector('dialog')!;
  dialog.showModal = () => dialog.setAttribute('open', '');
  dialog.close = () => dialog.removeAttribute('open');
  fireEvent.click(screen.getByTitle('Edit reflection'));
  fireEvent.change(screen.getByLabelText('Planned stop-loss'), { target: { value: '15' } });
  const save = screen.getByRole('button', { name: 'Save' });
  expect(save.classList.contains('pf-button--primary')).toBe(true);
  fireEvent.click(save);
  await waitFor(() => expect(refresh).toHaveBeenCalled());
  expect(JSON.parse(fetcher.mock.calls[0][1].body)).toMatchObject({
    key: 'first',
    version: 0,
    fields: { stop: '15' },
  });
});
