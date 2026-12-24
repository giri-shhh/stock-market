import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { NewsQuotes, NewsRail } from './NewsMarketContext';
import { NewsPage } from './NewsPage';

const newsPath = '/api/market-news/latest?size=100';
const eventsPath = '/api/market-events?days=30&limit=4';
const articles = Array.from({ length: 12 }, (_, index) => ({
  id: `story-${index}`,
  title: `${index % 2 === 0 ? 'Indian' : 'Global'} market story ${index}`,
  description: `Story ${index} summary`,
  articleUrl: `https://example.test/story/${index}`,
  imageUrl: `https://example.test/story/${index}.jpg`,
  source: 'Market Desk',
  publishedAt: new Date(Date.UTC(2026, 11, 1, 4, 30 - index)).toISOString(),
  category: index % 2 === 0 ? 'EARNINGS' : 'COMMODITIES',
  entities: [{ symbol: index % 2 === 0 ? 'TCS.NS' : 'BRENT', country: index % 2 === 0 ? 'IN' : 'US' }],
  impact: index % 4 === 0 ? 'HIGH' : index % 4 === 1 ? 'MEDIUM' : undefined,
  sentiment: 'BULLISH',
}));
const events = [
  { eventKey: 'timed', title: 'US jobs report', startsAt: '2026-12-02T12:30:00Z', timing: 'TIMED', impact: 'HIGH' },
  { eventKey: 'all-day', title: 'India holiday', timing: 'ALL_DAY' },
  { eventKey: 'tbd', title: 'RBI decision', timing: 'TIME_TBD' },
].map((event) => ({ displayDate: '2026-12-02', status: 'CONFIRMED', ...event }));

function fixtures(overrides: Record<string, unknown> = {}) {
  const data: Record<string, unknown> = {
    [newsPath]: articles,
    [eventsPath]: { events, sources: [] },
    '/api/v1/market/upstox': { connection: 'CONNECTED', revision: 1, freshnessMs: 90_000, quotes: [
      { id: 'nifty-50', provider: 'Upstox', unit: 'points', value: 25100, sessionChangePercent: 1.25,
        timestamp: Date.now() - 300_000, marketState: 'OPEN', delivery: 'SNAPSHOT' },
    ] },
    ...overrides,
  };
  vi.stubGlobal('fetch', vi.fn(async (url: string) => data[url] == null
    ? new Response(null, { status: 503 }) : Response.json(data[url])));
}

function Navigation() {
  const navigate = useNavigate();
  return <><output aria-label="URL query">{useLocation().search}</output>
    <button onClick={() => navigate(-1)}>Back</button><button onClick={() => navigate(1)}>Forward</button></>;
}

function open(url = '/news') {
  return render(<MemoryRouter initialEntries={[url]}><Navigation /><NewsPage /></MemoryRouter>);
}

const story = (index: number) => screen.getByRole('link', {
  name: `${index % 2 === 0 ? 'Indian' : 'Global'} market story ${index}`,
});

afterEach(() => vi.unstubAllGlobals());

it('shows distinct stories with all tickers and removes missing or broken covers entirely', async () => {
  const first = { ...articles[0], entities: [...articles[0].entities, ...articles[1].entities] };
  fixtures({ [newsPath]: {
    articles: [
      ...articles,
      { ...first, id: 'duplicate', articleUrl: `${first.articleUrl}?utm_source=test#body` },
    ],
    featured: [first, { ...articles[5], impact: 'LOW', imageUrl: null }],
  } });
  open();
  const feed = within(await screen.findByRole('region', { name: 'News stories' }));
  expect(feed.getAllByRole('article')).toHaveLength(12);
  expect(feed.getAllByRole('link', { name: first.title })).toHaveLength(1);
  const card = story(0).closest('article')!;
  expect(within(card).getByText('Earnings')).toBeVisible();
  expect(within(card).getByText(first.source)).toBeVisible();
  expect(card.querySelector('time')).toHaveAttribute('datetime', first.publishedAt);
  expect(within(card).getAllByRole('listitem').map(item => item.textContent)).toEqual(['TCS.NS', 'BRENT']);
  const image = card.querySelector('img')!;
  expect(image).toHaveAttribute('src', first.imageUrl);
  fireEvent.error(image);
  expect(card.querySelector('.mp-feed-image')).toBeNull();
  expect(within(card).getByText(first.description)).toBeVisible();
  const textOnly = story(5).closest('article')!;
  expect(textOnly.querySelector('.mp-feed-image')).toBeNull();
  expect(within(textOnly).getByText(articles[5].description)).toBeVisible();
});

it('combines category, query and impact filters with sorting and browser history', async () => {
  fixtures();
  open('/news?q=tcs');
  await screen.findByRole('link', { name: articles[0].title });
  const sort = screen.getByRole('combobox', { name: 'Sort stories' });
  const impact = screen.getByRole('checkbox', { name: 'High impact' });
  const titles = () => screen.getAllByRole('link').map(link => link.textContent);
  expect(sort).toHaveValue('impact');
  expect(titles().slice(0, 3)).toEqual([0, 4, 8].map(i => articles[i].title));
  expect(screen.queryByText(articles[1].title)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Earnings' }));
  expect(screen.getByRole('button', { name: 'Earnings' })).toHaveAttribute('aria-pressed', 'true');
  fireEvent.change(sort, { target: { value: 'latest' } });
  expect(titles()[1]).toBe(articles[2].title);
  fireEvent.click(impact);
  expect(screen.getByRole('status', { name: 'URL query' })).toHaveTextContent('q=tcs&category=earnings&sort=latest&impact=high');
  expect(screen.queryByText(articles[2].title)).toBeNull();
  fireEvent.change(sort, { target: { value: 'oldest' } });
  expect(titles()[0]).toBe(articles[8].title);

  fireEvent.click(screen.getByRole('button', { name: 'Back' }));
  expect(sort).toHaveValue('latest');
  fireEvent.click(screen.getByRole('button', { name: 'Back' }));
  expect(impact).not.toBeChecked();
  expect(story(2)).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Forward' }));
  expect(impact).toBeChecked();
  fireEvent.click(screen.getByRole('button', { name: 'Global' }));
  expect(screen.getByText('No stories match these filters.')).toBeVisible();
});

it('remembers bookmarks across visits and allows removing them', async () => {
  fixtures();
  const visit = open();
  const name = `Bookmark ${articles[4].title}`;
  const button = await screen.findByRole('button', { name });
  fireEvent.click(button);
  expect(button).toHaveAttribute('aria-pressed', 'true');
  visit.unmount();

  open();
  const saved = await screen.findByRole('button', { name: `Remove bookmark ${articles[4].title}` });
  expect(saved).toHaveAttribute('aria-pressed', 'true');
  fireEvent.click(saved);
  expect(screen.getByRole('button', { name })).toHaveAttribute('aria-pressed', 'false');
});

it('appends the next stories when the scroll sentinel enters view', async () => {
  let intersect: () => void;
  const disconnect = vi.fn();
  vi.stubGlobal('IntersectionObserver', class {
    constructor(callback: (entries: Partial<IntersectionObserverEntry>[]) => void) {
      intersect = () => callback([{ isIntersecting: true }]);
    }
    observe() {}
    disconnect = disconnect;
  });
  fixtures({ [newsPath]: [...articles, { ...articles[0], id: 'extra', articleUrl: null }] });
  open();
  expect(await screen.findByText('Loading more stories…')).toBeVisible();
  expect(screen.getAllByRole('article')).toHaveLength(12);
  act(() => intersect());
  expect(screen.getAllByRole('article')).toHaveLength(13);
  expect(screen.queryByText('Loading more stories…')).toBeNull();
  expect(disconnect).toHaveBeenCalled();
});

it('keeps quotes and upcoming events usable when the news request fails', async () => {
  fixtures({ [newsPath]: null });
  render(<MemoryRouter><NewsQuotes /><NewsPage /><NewsRail status="unavailable" /></MemoryRouter>);
  expect(await screen.findByText('Market news is temporarily unavailable.')).toBeVisible();
  const quotes = within(screen.getByRole('region', { name: 'Market quotes' }));
  await waitFor(() => expect(quotes.getByText('+1.25%')).toBeVisible());
  expect(quotes.getByText('Stale')).toBeVisible();
  expect(quotes.getAllByText('Unavailable')).toHaveLength(5);
  expect(screen.getByText('No structured catalyst data available.')).toBeVisible();
  expect(screen.getByText('18:00 IST')).toBeVisible();
  expect(screen.getByText('All day')).toBeVisible();
  expect(screen.getByText('Time TBD')).toBeVisible();
  expect(screen.getByRole('link', { name: 'Open calendar' })).toHaveAttribute('href', '/calendar');
});
