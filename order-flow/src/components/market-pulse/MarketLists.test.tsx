import { readFileSync } from 'node:fs';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { createDashboardFixture } from '@/features/market-pulse/dashboardFixtures';
import { MarketHeatmap } from './MarketLists';
import { StockHeatmap } from './StockHeatmap';

afterEach(() => vi.restoreAllMocks());

it('loads local logos for both heatmaps and keeps the ticker readable if artwork fails', async () => {
  const manifest = readFileSync('public/brand/underlyings/manifest.json', 'utf8');
  const fetchLogos = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(manifest));
  const demo = createDashboardFixture();
  const quotes = demo.quotes.filter((quote) => quote.group === 'us-stocks');

  render(<>
    <StockHeatmap title="Indian Stock Heatmap" currency="INR" range="1D" source="Upstox"
      tiles={[{ id: 'reliance', label: 'RELIANCE', price: '₹1,489.75', href: '/stocks/nse-reliance', status: 'Unavailable' }]} />
    <MarketHeatmap demo={demo} rows={[]} range="1D" loadHistory={vi.fn()} revision={0} />
  </>);

  const india = within(screen.getByRole('region', { name: 'Indian Stock Heatmap' }));
  const tileName = 'RELIANCE';
  const reliance = india.getByRole('link', { name: tileName });
  const relianceLogo = await within(reliance).findByAltText('');
  expect(relianceLogo).toHaveAttribute('src', '/brand/underlyings/RELIANCE.svg');
  expect(india.queryByRole('img')).toBeNull();

  const us = within(screen.getByRole('region', { name: 'US Stock Heatmap' }));
  expect(us.getAllByRole('listitem')).toHaveLength(quotes.length);
  const nvdaLogo = await within(us.getByRole('link', { name: /NVDA/ })).findByAltText('');
  expect(nvdaLogo).toHaveAttribute('src', '/brand/underlyings/NVDA.ico');
  expect(fetchLogos).toHaveBeenCalledExactlyOnceWith('/brand/underlyings/manifest.json');

  fireEvent.error(relianceLogo);
  expect(within(reliance).queryByAltText('')).toBeNull();
  expect(within(reliance).getByText('RE')).toBeVisible();
  expect(reliance).toHaveAccessibleName(tileName);
});
