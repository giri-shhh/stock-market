import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { MarketPulseRoutes } from '@/features/market-pulse/MarketPulseRoutes';
import type { Application, Detail, Ipo, Page } from './ipoApi';

const market = '/api/v1/market/ipos';
const portfolio = '/api/v1/portfolio/';
const newIpo: Ipo = {
  id: 'future-ipo', name: 'Future Industries', symbol: 'FUTURE', industry: 'Industrial machinery',
  status: 'upcoming', issueType: 'sme', minimumPrice: null, maximumPrice: null,
  biddingStart: null, biddingEnd: null, totalSubscription: null,
};
const listedIpo: Ipo = {
  ...newIpo, id: 'example-ipo', name: 'Example Industries', status: 'listed', issueType: 'regular',
  minimumPrice: '245', maximumPrice: '258', biddingStart: '2026-11-24', biddingEnd: '2026-11-26',
  totalSubscription: '12.84',
};
const blankDetail: Detail = {
  ipo: newIpo, lotSize: null, minimumQuantity: null, minimumBid: null, issueSizeCrores: null, exchanges: [],
  dailyStartTime: null, dailyEndTime: null, allotmentDate: null, listingDate: null, listingPrice: null, registrar: null,
  rhpUrl: null, drhpUrl: null,
};
const listedDetail: Detail = {
  ...blankDetail, ipo: { ...listedIpo, totalSubscription: null }, listingPrice: '273.3', minimumBid: '14964',
  lotSize: 58, minimumQuantity: 58,
  issueSizeCrores: '812.5', exchanges: ['NSE', 'BSE'], allotmentDate: '2026-11-27', listingDate: '2026-12-01',
  dailyStartTime: '10:00', dailyEndTime: '17:00', rhpUrl: 'https://example.test/issuer.pdf',
  registrar: { name: 'KFin Technologies', website: 'https://www.kfintech.com/', contactName: null,
    email: null, phone: null, allotmentUrl: 'https://ris.kfintech.com/ipostatus/' },
};

function page<T>(items: T[], overrides: Partial<Page<T>> = {}): Page<T> {
  return { items, page: 1, totalPages: items.length ? 1 : 0, totalRecords: items.length, partial: false, ...overrides };
}

function respond(value: unknown, status = 200) {
  return new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });
}

function open(path: string, source: (url: URL, init?: RequestInit) => Response) {
  const fetch = vi.fn(async (url: string, init?: RequestInit) => source(new URL(url, window.location.origin), init));
  vi.stubGlobal('fetch', fetch);
  render(<MemoryRouter initialEntries={[path]}><MarketPulseRoutes /></MemoryRouter>);
  return fetch;
}

afterEach(() => vi.unstubAllGlobals());

it('renders the tracker through the sidebar route and shows unavailable data without fake numbers', async () => {
  open('/ipos', ({ pathname }) => {
    if (pathname === market) return respond(page([newIpo, listedIpo]));
    if (pathname === market + '/future-ipo') return respond(blankDetail);
    if (pathname === market + '/example-ipo') return respond(listedDetail);
    return respond([]);
  });
  expect(screen.getByRole('link', { name: 'IPOs', current: 'page' })).toBeVisible();
  expect(screen.getByRole('link', { name: 'IPO Tracker', current: 'page' })).toBeVisible();
  const details = within(screen.getByRole('region', { name: 'IPO details' }));
  expect(await details.findByRole('heading', { name: 'Future Industries' })).toBeVisible();
  expect(details.getAllByText('Unavailable').length).toBeGreaterThan(4);
  expect(details.queryByRole('link', { name: 'Check allotment' })).toBeNull();

  fireEvent.click(screen.getByRole('button', { name: 'Example Industries' }));
  expect(await details.findByRole('heading', { name: 'Example Industries' })).toBeVisible();
  expect(details.getByText('₹14,964')).toBeVisible();
  expect(details.getByText('₹273.3')).toBeVisible();
  expect(details.getByText('12.84×')).toBeVisible();
  expect(details.getByText(/10:00.*17:00 IST/)).toBeVisible();
  expect(details.getByRole('link', { name: 'Check allotment' })).toHaveAttribute('href', listedDetail.registrar?.allotmentUrl);
  expect(details.getByRole('link', { name: 'RHP' })).toHaveAttribute('href', listedDetail.rhpUrl);
});

it('keeps board and lifecycle filters across pages and sends search for the whole filtered result', async () => {
  const fetch = open('/ipos', ({ pathname, searchParams }) => {
    if (pathname.startsWith(market + '/')) return respond(blankDetail);
    if (pathname !== market) return respond([]);
    if (searchParams.has('search')) return respond(page([]));
    return respond(page([newIpo], { page: Number(searchParams.get('page')), totalRecords: 13, totalPages: 2 }));
  });
  fireEvent.change(screen.getByRole('combobox', { name: 'Issue type' }), { target: { value: 'sme' } });
  fireEvent.click(screen.getByRole('button', { name: 'Upcoming' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Next page' }));
  expect(await screen.findByText('Page 2 of 2')).toBeVisible();
  expect(fetch).toHaveBeenCalledWith(market + '?status=upcoming&page=2&records=10&issueType=sme', expect.anything());

  fireEvent.change(screen.getByRole('searchbox', { name: 'Search IPOs' }), { target: { value: 'machinery' } });
  expect(await screen.findByText('No IPOs match your search.')).toBeVisible();
  expect(fetch).toHaveBeenCalledWith(
    market + '?status=upcoming&page=1&records=10&issueType=sme&search=machinery', expect.anything(),
  );
});

it('returns from the explorer to the selected tracker page and filters', async () => {
  const pdf = { id: 'ab-cd', version: 1, type: 'RHP', active: true, available: true, totalPages: 12,
    fileSizeBytes: 1000, lastCheckedAt: '2026-12-19T06:00:00Z', viewUrl: '/view', downloadUrl: '/download' };
  open('/ipos', ({ pathname, searchParams }) => {
    if (pathname === market) return respond(page([newIpo, listedIpo],
      { page: Number(searchParams.get('page')), totalRecords: 13, totalPages: 2 }));
    if (pathname === market + '/future-ipo') return respond(blankDetail);
    if (pathname === market + '/example-ipo') return respond(listedDetail);
    if (pathname.endsWith('/documents/status')) return respond({ ipoId: pathname.split('/')[5], documents: [pdf], jobs: [] });
    if (pathname.endsWith('/documents')) return respond([pdf]);
    if (pathname.endsWith('/extraction')) return respond({ companyName: listedIpo.name, enabled: false, status: 'NOT_STARTED' });
    return respond([]);
  });
  fireEvent.change(screen.getByRole('combobox', { name: 'Issue type' }), { target: { value: 'regular' } });
  fireEvent.click(await screen.findByRole('button', { name: 'Next page' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Example Industries' }));
  fireEvent.click(await screen.findByText('Explore RHP'));
  fireEvent.click(await screen.findByText('Back to IPO Tracker'));
  expect(await screen.findByText('Page 2 of 2')).toBeVisible();
  expect(screen.getByRole('combobox', { name: 'Issue type' })).toHaveValue('regular');
  expect(screen.getByRole('button', { name: 'Example Industries', pressed: true })).toBeVisible();
});

it('shows the Upstox reconnect state and retries the tracker', async () => {
  let authorized = false;
  open('/ipos', ({ pathname }) => pathname === market ? authorized ? respond(page([])) : respond({}, 412) : respond([]));
  expect(await screen.findByRole('alert')).toHaveTextContent('Reconnect Upstox');
  authorized = true;
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  expect(await screen.findByText('No IPOs for the selected filters.')).toBeVisible();
});

it('opens the issuer matched by canonical ID even when it is outside the first tracker page', async () => {
  const fetch = open('/ipos?ipo=example-ipo', ({ pathname }) => {
    if (pathname === market + '/example-ipo') return respond(listedDetail);
    if (pathname === market + '/future-ipo') return respond(blankDetail);
    if (pathname === market) return respond(page([newIpo]));
    return respond([]);
  });
  const list = within(screen.getByRole('region', { name: 'IPO results' }));
  const details = within(screen.getByRole('region', { name: 'IPO details' }));
  expect(await details.findByRole('heading', { name: 'Example Industries' })).toBeVisible();
  expect(list.getByRole('button', { name: 'Example Industries', pressed: true })).toBeVisible();
  expect(fetch.mock.calls.some(([url]) => url.startsWith(`${market}?`))).toBe(false);
  fireEvent.click(list.getByRole('link', { name: 'Browse all IPOs' }));
  expect(await screen.findByRole('button', { name: 'Future Industries', pressed: true })).toBeVisible();
});

it('unlocks private applications, handles account changes, and clears rows when the portfolio session expires', async () => {
  const allotted: Application = {
    orderId: 'order', ipoId: 'example-ipo', symbol: 'ALLOTTEDCO', issueType: 'regular', createdDate: '2026-12-01',
    status: 'ALLOTTED', mandate: 'APPROVED', bidQuantities: [150], unitsAllotted: 75,
  };
  const pending: Application = {
    ...allotted, orderId: 'pending', symbol: 'PENDINGCO', status: 'PENDING_ALLOTMENT', unitsAllotted: null,
  };
  const rejected: Application = { ...pending, orderId: 'rejected', status: 'NOT_ALLOTTED' };
  const cancelled: Application = { ...pending, orderId: 'cancelled', status: 'CANCELLED' };
  const fetch = open('/ipos?tab=applications', ({ pathname, searchParams }, init) => {
    if (pathname === portfolio + 'unlock') return respond({ token: 'browser-session', expiresInSeconds: 100 });
    if (pathname === portfolio + 'ipo-accounts') return respond(['UPSTOX:primary', 'UPSTOX:secondary']);
    if (pathname === portfolio + 'ipo-applications') {
      if (searchParams.get('account') === 'UPSTOX:secondary') return respond({}, 401);
      expect(new Headers(init?.headers).get('X-Portfolio-Session')).toBe('browser-session');
      expect(init?.cache).toBe('no-store');
      return respond(page([allotted, pending, rejected, cancelled]));
    }
    return respond([]);
  });

  expect(screen.getByRole('link', { name: 'My Applications', current: 'page' })).toBeVisible();
  expect(fetch.mock.calls.some(([url]) => url.startsWith(portfolio))).toBe(false);
  fireEvent.change(screen.getByLabelText('Portfolio PIN'), { target: { value: '1234' } });
  fireEvent.click(screen.getByRole('button', { name: 'Unlock applications' }));
  const row = await screen.findByRole('row', { name: /ALLOTTEDCO/ });
  expect(within(row).getByText('Allotted')).toBeVisible();
  expect(within(row).getByText('75')).toBeVisible();
  expect(within(row).getByText('150')).toBeVisible();
  expect(screen.getByText('Pending allotment')).toBeVisible();
  expect(screen.getByText('Not allotted')).toHaveAttribute('data-tone', 'negative');
  expect(screen.getByText('Cancelled')).toHaveAttribute('data-tone', 'negative');
  fireEvent.change(screen.getByRole('combobox', { name: 'Account' }), { target: { value: 'UPSTOX:secondary' } });
  await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('portfolio session ended'));
  expect(screen.queryByText('ALLOTTEDCO')).toBeNull();
});
