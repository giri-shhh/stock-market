import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { MarketLayout } from './ViewNavigation';

describe('ViewNavigation', () => {
  it('keeps every destination in order under the expected headings', () => {
    render(<MemoryRouter><MarketLayout /></MemoryRouter>);
    const navigation = within(screen.getByRole('navigation', { name: 'Market views' }));
    const groups = [
      ['Markets', ['Indices', 'Stocks', 'Forex', 'Cryptos', 'Commodities', 'Mutual Funds', 'IPOs']],
      ['Research', ['News', 'Calendar', 'Screener']],
      ['Trading Tools', ['TradingView', 'Order Flow', 'Market Wars']],
      ['My Workspace', ['Portfolio', 'Trade Journal']],
    ] as const;

    expect(navigation.getAllByRole('link').map((link) => link.textContent)).toEqual([
      'Overview', ...groups.flatMap(([, destinations]) => destinations),
    ]);
    expect(navigation.getAllByRole('heading').map((heading) => heading.textContent)).toEqual(
      groups.map(([heading]) => heading),
    );
    for (const [heading, destinations] of groups) {
      const group = navigation.getByRole('heading', { name: heading }).parentElement!;
      expect(within(group).getAllByRole('link').map((link) => link.textContent)).toEqual(destinations);
    }
  });

  it.each([
    ['/', 'Overview', 'Order Flow', '/order-flow.html'],
    ['/indices/nifty-50?tab=overview', 'Indices', 'Overview', '/'],
    ['/stocks', 'Stocks', 'News', '/news'],
    ['/cryptos', 'Cryptos', 'Stocks', '/stocks'],
    ['/commodities', 'Commodities', 'Cryptos', '/cryptos'],
    ['/forex', 'Forex', 'Commodities', '/commodities'],
    ['/mutual-funds/120716', 'Mutual Funds', 'Stocks', '/stocks'],
    ['/ipos?tab=applications', 'IPOs', 'Stocks', '/stocks'],
    ['/stocks/us/aapl', 'Stocks', 'TradingView', '/tradingview-chart'],
    ['/tradingview-chart', 'TradingView', 'Stocks', '/stocks'],
    ['/news', 'News', 'Calendar', '/calendar'],
    ['/calendar', 'Calendar', 'News', '/news'],
    ['/market-wars', 'Market Wars', 'Indices', '/indices'],
    ['/screener', 'Screener', 'Portfolio', '/portfolio'],
    ['/portfolio?tab=holdings', 'Portfolio', 'Stocks', '/stocks'],
    ['/trade-journal', 'Trade Journal', 'Portfolio', '/portfolio'],
    ['/order-flow.html', 'Order Flow', 'Overview', '/'],
  ] as const)('uses the shared layout and marks the active section for %s', (path, active, destination, href) => {
    render(<MemoryRouter initialEntries={[path]}><MarketLayout documentLinks={active === 'Order Flow'} /></MemoryRouter>);
    const sidebar = screen.getByRole('navigation', { name: 'Market views' });
    expect(sidebar.parentElement?.className).toBe('view-layout');
    const navigation = within(sidebar);
    expect(navigation.getByRole('link', { name: active, current: 'page' })).toBeVisible();
    expect(navigation.getByRole('link', { name: active, current: 'page' })).toHaveAttribute('title', active);
    expect(navigation.getAllByRole('link', { current: 'page' })).toHaveLength(1);
    expect(navigation.getByRole('link', { name: destination, current: false })).toHaveAttribute('href', href);
  });
});
