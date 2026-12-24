import { render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { GrowwTrades } from './GrowwTrades';
import { request, today } from './journal';

vi.mock('./journal', async (original) => ({
  ...(await original<typeof import('./journal')>()),
  request: vi.fn(),
}));

it('separates current Groww shorts from the selected day of executions', async () => {
  const session = { token: 'test', account: 'GROWW:primary', cache: new Map(), expire: vi.fn() };
  vi.mocked(request)
    .mockResolvedValueOnce([
      { providerId: 'a', name: 'SHORT', quantity: -5, groww: { exchange: 'NSE', product: 'MIS' } },
    ])
    .mockResolvedValueOnce({
      stale: true,
      fills: [{ id: 'b', symbol: 'PAST', side: 'BUY', time: '2025-01-01T05:00Z', price: '20', quantity: 1 }],
    });
  render(<GrowwTrades session={session} date="2025-01-01" />);
  expect(await screen.findByText('-5')).toBeTruthy();
  expect(await screen.findByText('PAST')).toBeTruthy();
  expect(screen.getByRole('alert').textContent).toContain('incomplete');
  expect(request).toHaveBeenCalledWith(session, 'groww/history?date=2025-01-01', {}, expect.any(AbortSignal));
});

it('refreshes performance when current Groww fills have been archived', async () => {
  const session = { token: 'test', account: 'GROWW:primary', cache: new Map(), expire: vi.fn() };
  const sync = vi.fn();
  const fills = [{ id: 'a', symbol: 'SYNCED', side: 'BUY', time: '2025-01-01T05:00Z', price: '20', quantity: 1 }];
  vi.mocked(request).mockResolvedValueOnce([]).mockResolvedValueOnce({ stale: false, fills });
  render(<GrowwTrades session={session} date={today()} onSync={sync} />);
  expect(await screen.findByText('SYNCED')).toBeTruthy();
  expect(sync).toHaveBeenCalledWith(JSON.stringify(fills));
});
