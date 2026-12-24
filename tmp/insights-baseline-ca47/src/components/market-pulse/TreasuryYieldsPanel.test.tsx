import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useTreasuryMarket, type TreasuryDataService, treasuryDataService } from '@/features/market-pulse/treasuryDataService';
import { TreasuryYieldsPanel as Panel } from './TreasuryYieldsPanel';

function TreasuryYieldsPanel({ service, revision }: { service: TreasuryDataService; revision: number }) {
  return <Panel state={useTreasuryMarket(service, revision)} />;
}

const earlier = { date: '2026-11-23', value: 4.21 };
const prior = { date: '2026-11-24', value: 4.20 };
const latest = { date: '2026-11-27', value: 4.25 };
const tenYear = {
  seriesId: 'DGS10', source: 'FRED', unit: 'PERCENT', status: 'READY',
  latest, previous: prior, changeBps: 5, history: [earlier, prior, latest],
};
const twoYear = {
  seriesId: 'DGS2', source: 'FRED', unit: 'PERCENT', status: 'READY',
  latest: { date: '2026-11-25', value: 4.30 }, previous: null, changeBps: null, history: [],
};
const spread = {
  seriesId: 'T10Y2Y', source: 'FRED', unit: 'PERCENTAGE_POINTS', status: 'DELAYED',
  latest: { date: '2026-11-27', value: -0.08 }, previous: { date: '2026-11-25', value: -0.12 },
  changeBps: 4, history: [],
};

describe('U.S. Treasury Yields', () => {
  afterEach(() => vi.restoreAllMocks());

  it('displays dated yields and signed basis-point changes with one card status button', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json([tenYear, twoYear, spread]));
    render(<TreasuryYieldsPanel service={treasuryDataService} revision={0} />);
    const tile = screen.getByRole('region', { name: 'U.S. Treasury Yields' });
    const panel = within(tile);
    expect(tile).toHaveAttribute('aria-busy', 'true');
    expect(panel.getByText('US 10Y').closest('li')?.querySelector('.mp-skeleton')).toHaveAttribute('aria-hidden', 'true');
    expect(await panel.findByText('4.25%')).toBeVisible();
    expect(tile).not.toHaveAttribute('aria-busy');
    expect(panel.getByText('FRED · Daily')).toBeVisible();
    expect(panel.getByText('+5 bps')).toHaveClass('mp-up');
    expect(panel.getByText('−8 bps')).toBeVisible();
    expect(panel.getByText('+4 bps')).toHaveClass('mp-up');

    const ten = panel.getByText('US 10Y').closest('li')!;
    const two = panel.getByText('US 2Y').closest('li')!;
    expect(within(ten).getByText('27 Nov 2026')).toHaveAttribute('datetime', '2026-11-27');
    expect(within(two).getByText('25 Nov 2026')).toHaveAttribute('datetime', '2026-11-25');
    expect(within(two).getByText('4.30%')).toBeVisible();
    expect(within(two).getByText('—')).toHaveClass('mp-flat');
    const info = panel.getByRole('button', { name: 'U.S. Treasury Yields quote status: Mixed statuses' });
    expect(panel.getAllByRole('button')).toEqual([info]);
    fireEvent.click(info);
    const spreadStatus = within(screen.getByRole('tooltip')).getByText('10Y–2Y').closest('li');
    expect(spreadStatus).toHaveTextContent('Stale');
    expect(spreadStatus?.querySelector('time')).toHaveAttribute('datetime', latest.date);
    expect(fetcher).toHaveBeenCalledWith('/api/v1/market/treasury-yields',
      expect.objectContaining({ signal: expect.any(AbortSignal) }));
  });

  it('shows a shared observation date and keeps the last loaded values on dashboard refresh failure', async () => {
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(Response.json([tenYear, { ...twoYear, latest: { date: latest.date, value: 4.30 } }, spread]))
      .mockResolvedValueOnce(Response.json({ error: 'Unavailable' }, { status: 503 }))
      .mockResolvedValueOnce(Response.json([{
        ...tenYear, status: 'UNAVAILABLE', latest: null, previous: null, changeBps: null, history: [],
      }]));
    const view = render(<TreasuryYieldsPanel service={treasuryDataService} revision={0} />);
    expect(await screen.findByText('27 Nov 2026')).toHaveAttribute('datetime', latest.date);
    const info = screen.getByRole('button', { name: 'U.S. Treasury Yields quote status: Mixed statuses' });
    fireEvent.click(info);
    const tenYearStatus = () => within(screen.getByRole('tooltip')).getByText('US 10Y').closest('li');
    expect(tenYearStatus()).toHaveTextContent('Snapshot');

    view.rerender(<TreasuryYieldsPanel service={treasuryDataService} revision={1} />);
    expect(await screen.findByRole('button', { name: 'U.S. Treasury Yields quote status: Stale' })).toBe(info);
    expect(tenYearStatus()).toHaveTextContent('Stale');
    expect(screen.getByText('4.25%')).toBeVisible();

    view.rerender(<TreasuryYieldsPanel service={treasuryDataService} revision={2} />);
    expect(await screen.findByText('FRED · Unavailable')).toBeVisible();
    expect(screen.queryByText('4.25%')).toBeNull();
  });
});
