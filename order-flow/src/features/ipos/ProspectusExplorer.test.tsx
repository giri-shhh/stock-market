import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { IpoPage } from './IpoPage';
import { TrackerProgress } from './extraction';

const pdf = { id: 'ab', type: 'RHP', version: 2, totalPages: 60, available: true, viewUrl: '/view', downloadUrl: '/download' };
const run = { id: 'run', status: 'PARTIALLY_COMPLETED', detectedSections: 2, detectedTables: 1,
  qualityScore: 72, ocrRequired: 2, failedPages: 0, warnings: ['OCR_REQUIRED'] };
const root = { id: 's1', title: 'Our Business', sectionType: 'OUR_BUSINESS', children: ['s2'], startPage: 12, endPage: 30, tableCount: 1 };
const child = { ...root, title: 'Customers', sectionType: 'CUSTOMERS', id: 's2', parentSectionId: root.id, children: [], startPage: 14 };
const table = { id: 't', title: 'Sales', tableType: 'OTHER', startPage: 15, warnings: [], units: [], periods: [], columnCount: 1,
  headers: ['Name'], rows: [[{ column: 0, text: 'Name' }], [{ column: 0, text: '<b>Revenue</b>' }]] };

function mount() {
  const request = vi.fn(async (url: string) => {
    const path = url.split('?')[0];
    if (path.endsWith('/documents')) return Response.json([pdf, { ...pdf, id: 'cd', version: 1 }]);
    if (path.endsWith('/extraction')) return Response.json({ companyName: 'Example', active: run, latest: run, status: run.status });
    if (path.endsWith('/sections')) return Response.json([root, child]);
    if (path.includes('/sections/')) return Response.json({ text: 'Page text', status: 'EXTRACTED', tables: [] });
    if (path.endsWith('/tables')) return Response.json([table]);
    if (path.endsWith('/tables/t')) return Response.json(table);
    if (path.endsWith('/search')) return Response.json({ total: 1, size: 20, term: 'revenue',
      items: [{ sectionId: 's2', pageNumber: 17, snippet: 'Net Revenue from operations' }] });
    return new Response(null, { status: 404 });
  });
  vi.stubGlobal('fetch', request);
  render(<MemoryRouter initialEntries={['/ipos/acme/documents/ab/explore']}>
    <Routes><Route path="/ipos/:issuer/documents/:documentId/explore" element={<IpoPage />} /></Routes>
  </MemoryRouter>);
  return request;
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  delete document.documentElement.dataset.theme;
});

it.each(['light', 'dark'])('opens a section and its physical page in %s mode', async theme => {
  document.documentElement.dataset.theme = theme;
  const request = mount();
  expect(screen.getByText('Loading prospectus…')).toBeVisible();
  fireEvent.click(await screen.findByText('Business overview'));
  expect(screen.getByText(/Incomplete extraction/)).toBeVisible();
  const nav = within(screen.getByLabelText('Section navigation'));
  fireEvent.click(nav.getByText('Collapse all'));
  expect(nav.queryByText('Customers')).toBeNull();
  fireEvent.click(nav.getByLabelText('Toggle Our Business'));
  fireEvent.click(nav.getByText('Customers'));
  fireEvent.click(await screen.findByText('Page text'));
  expect(screen.getByTitle('Original PDF page 14')).toHaveAttribute('src', '/view#page=14&zoom=100');
  fireEvent.change(screen.getByLabelText('Document version'), { target: { value: 'cd' } });
  expect(await screen.findByText('Business overview')).toBeVisible();
  expect(request.mock.calls.some(([url]) => url.endsWith('/cd/extraction'))).toBe(true);
  expect(screen.queryByTitle('Original PDF page 14')).toBeNull();
});

it('renders candidate cells as text and opens highlighted search matches', async () => {
  mount();
  fireEvent.click(await screen.findByText('Tables', { selector: 'button' }));
  fireEvent.click(await screen.findByText('Expand table'));
  expect(await screen.findByText('<b>Revenue</b>')).toBeVisible();
  fireEvent.click(screen.getByText('Search'));
  fireEvent.change(screen.getByLabelText('Search prospectus'), { target: { value: 'revenue' } });
  fireEvent.click(screen.getByText('Find'));
  expect(await screen.findByText('Revenue', { selector: 'mark' })).toBeVisible();
  fireEvent.click(screen.getByText('Customers'));
  expect(await screen.findByText('Source p. 17')).toBeVisible();
});

it('refreshes active extraction only and cancels a stale issuer request', async () => {
  vi.useFakeTimers();
  const request = vi.fn().mockResolvedValueOnce(Response.json({ enabled: true, status: 'PROCESSING',
    latest: { status: 'PROCESSING', totalPages: 60, processedPages: 12, progress: 20 } }))
    .mockResolvedValueOnce(Response.json({ enabled: true, status: run.status, latest: run }))
    .mockImplementation(() => new Promise(() => {}));
  vi.stubGlobal('fetch', request);
  const view = render(<TrackerProgress issuer="acme" id="ab" />);
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(screen.getByRole('progressbar')).toHaveValue(20);
  await act(() => vi.advanceTimersByTimeAsync(16000));
  expect(request).toHaveBeenCalledTimes(2);
  expect(screen.getByText(/2 pages need OCR/)).toBeVisible();
  view.rerender(<TrackerProgress issuer="other" id="cd" />);
  expect(request.mock.calls[1][1].signal.aborted).toBe(true);
  view.unmount();
  expect(request.mock.calls[2][1].signal.aborted).toBe(true);
});
