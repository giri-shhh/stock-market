import { ArrowsLeftRight, Briefcase, CalendarDots, ChartBar, ChartLine, CurrencyBtc, Database, Flag, FunnelSimple, House, NewspaperClipping, Sliders, Stack, Sword, Toolbox } from '@phosphor-icons/react';
import { BookOpen, type Icon } from '@phosphor-icons/react';
import { matchPath, Outlet, useLocation } from 'react-router-dom';
import type { ReactNode } from 'react';
import { MarketLink } from './MarketLink';
import './ViewNavigation.css';

type View = { label: string; href: string; Icon: Icon };

const overview: View = { label: 'Overview', href: '/', Icon: House };
const groups: { heading: string; items: View[] }[] = [
  {
    heading: 'Markets',
    items: [
      { label: 'Indices', href: '/indices', Icon: ChartBar },
      { label: 'Stocks', href: '/stocks', Icon: Stack },
      { label: 'Forex', href: '/forex', Icon: ArrowsLeftRight },
      { label: 'Cryptos', href: '/cryptos', Icon: CurrencyBtc },
      { label: 'Commodities', href: '/commodities', Icon: Toolbox },
      { label: 'Mutual Funds', href: '/mutual-funds', Icon: Database },
      { label: 'IPOs', href: '/ipos', Icon: Flag },
    ],
  },
  {
    heading: 'Research',
    items: [
      { label: 'News', href: '/news', Icon: NewspaperClipping },
      { label: 'Calendar', href: '/calendar', Icon: CalendarDots },
      { label: 'Screener', href: '/screener', Icon: FunnelSimple },
    ],
  },
  {
    heading: 'Trading Tools',
    items: [
      { label: 'TradingView', href: '/tradingview-chart', Icon: Sliders },
      { label: 'Order Flow', href: '/order-flow.html', Icon: ChartLine },
      { label: 'Market Wars', href: '/market-wars', Icon: Sword },
    ],
  },
  {
    heading: 'My Workspace',
    items: [
      { label: 'Portfolio', href: '/portfolio', Icon: Briefcase },
      { label: 'Trade Journal', href: '/trade-journal', Icon: BookOpen },
    ],
  },
];
const views = [overview, ...groups.flatMap(({ items }) => items)];

function ViewNavigation({ documentLinks }: { documentLinks: boolean }) {
  const { pathname } = useLocation();
  const current = views.find(({ href }) => matchPath({ path: href, end: href === '/' }, pathname)) ?? overview;
  const ItemLink = documentLinks ? 'a' : MarketLink;
  const renderItem = ({ label, href, Icon }: View) => (
    <ItemLink key={href} href={href} title={label} aria-current={href === current.href ? 'page' : undefined}>
      <Icon aria-hidden="true" size={20} weight={href === overview.href ? 'fill' : 'regular'} />
      <span>{label}</span>
    </ItemLink>
  );

  return (
    <nav className="view-navigation" aria-label="Market views">
      {renderItem(overview)}
      {groups.map(({ heading, items }) => items.length > 0 && (
        <div className="view-navigation-group" key={heading}>
          <h2>{heading}</h2>
          {items.map(renderItem)}
        </div>
      ))}
    </nav>
  );
}

export function MarketLayout({ children, header, documentLinks = false }: {
  children?: ReactNode; header?: ReactNode; documentLinks?: boolean;
}) {
  return (
    <div className={header ? 'view-layout view-layout--header' : 'view-layout'}>
      {header}
      <ViewNavigation documentLinks={documentLinks} />
      {children ?? <Outlet />}
    </div>
  );
}
