import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { Prospectuses } from './Prospectuses';
import type { Detail } from './ipoApi';

const detail = { ipo: { id: 'acme' }, rhpUrl: null, drhpUrl: 'https://example.test/draft' } as Detail;
const pdf = {
  id: 'draft', type: 'DRHP', version: 1, active: true, preliminary: true, available: true,
  totalPages: 21, fileSizeBytes: 1048576, lastCheckedAt: '2026-12-19T06:00:00Z',
  viewUrl: '/view', downloadUrl: '/download',
};
const result = { ipoId: 'acme', documents: [pdf], jobs: [{ type: 'DRHP', status: 'FAILED', downloadStatus: 'INVALID_DOCUMENT' }] };

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('keeps an available draft usable after failed refresh and opens the native viewer', async () => {
  const fetch = vi.fn().mockResolvedValueOnce(Response.json(result))
    .mockResolvedValueOnce(new Response(null, { headers: { 'Content-Type': 'application/pdf' } }));
  vi.stubGlobal('fetch', fetch);
  render(<Prospectuses detail={detail} company="Acme" />);
  expect(screen.getByLabelText('Loading prospectuses')).toBeVisible();
  expect(await screen.findByText('Preliminary')).toBeVisible();
  expect(screen.getByText('Available')).toBeVisible();
  expect(screen.getByText('Document could not be verified')).toBeVisible();
  expect(screen.getByText(/11:30.*IST/)).toBeVisible();
  expect(screen.getByRole('link', { name: 'Download' })).toHaveAttribute('href', '/download');
  fireEvent.click(screen.getByText('View PDF'));
  const dialog = within(screen.getByRole('dialog'));
  expect(await dialog.findByTitle('DRHP prospectus')).toHaveAttribute('src', '/view#page=1');
  expect(dialog.getByText('Original source')).toHaveAttribute('href', detail.drhpUrl);
  fireEvent.click(dialog.getByLabelText('Close viewer'));
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('reports viewer failures and shows waiting for an unpublished prospectus', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json(result)).mockResolvedValueOnce(new Response(null, { status: 404 })));
  render(<Prospectuses detail={detail} company="Acme" />);
  fireEvent.click(await screen.findByText('View PDF'));
  expect(await screen.findByRole('alert')).toHaveTextContent('Unable to open');
  expect(screen.getByText('RHP not yet published.')).toBeVisible();
});

it('pauses polling in hidden tabs, stops at terminal state and aborts on selection changes', async () => {
  vi.useFakeTimers();
  const visible = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  const fetch = vi.fn().mockResolvedValueOnce(Response.json({ ...result, documents: [], jobs: [
    { type: 'DRHP', status: 'RUNNING', downloadStatus: 'DOWNLOADING', totalBytes: 100, progress: 40 },
  ] })).mockResolvedValueOnce(Response.json(result)).mockResolvedValueOnce(Response.json({ ipoId: 'other', documents: [], jobs: [] }));
  vi.stubGlobal('fetch', fetch);
  const view = render(<Prospectuses detail={detail} company="Acme" />);
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(screen.getByRole('progressbar')).toHaveAttribute('value', '40');
  visible.mockReturnValue(true);
  fireEvent(document, new Event('visibilitychange'));
  await act(() => vi.advanceTimersByTimeAsync(5100));
  expect(fetch).toHaveBeenCalledTimes(1);
  visible.mockReturnValue(false);
  fireEvent(document, new Event('visibilitychange'));
  await act(() => vi.advanceTimersByTimeAsync(16000));
  expect(fetch).toHaveBeenCalledTimes(2);
  view.rerender(<Prospectuses detail={{ ...detail, drhpUrl: null, ipo: { ...detail.ipo, id: 'other' } }} company="Other" />);
  expect(fetch.mock.calls[0][1].signal.aborted).toBe(true);
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(screen.getByText('Prospectus not yet published.')).toBeVisible();
  view.unmount();
  expect(fetch.mock.calls[2][1].signal.aborted).toBe(true);
});

it('shows a blocked source and picks up a rediscovered document without reloading', async () => {
  vi.useFakeTimers();
  const fetch = vi.fn().mockResolvedValueOnce(Response.json({ ...result, documents: [], jobs: [
    { type: 'DRHP', status: 'FAILED', downloadStatus: 'FAILED', errorCode: 'UNTRUSTED_HOST' },
  ] })).mockResolvedValueOnce(Response.json({ ...result, jobs: [
    { type: 'DRHP', status: 'QUEUED', downloadStatus: 'QUEUED' },
  ], documents: [] })).mockResolvedValueOnce(Response.json({ ...result, jobs: [
    { type: 'DRHP', status: 'COMPLETED', downloadStatus: 'AVAILABLE' },
  ] }));
  vi.stubGlobal('fetch', fetch);
  render(<Prospectuses detail={detail} company="Acme" />);
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(screen.getByText(/outside the download allowlist/)).toBeVisible();
  expect(screen.getByRole('link', { name: 'Original source' })).toHaveAttribute('href', detail.drhpUrl);
  await act(() => vi.advanceTimersByTimeAsync(5000));
  expect(screen.getByText('Queued')).toBeVisible();
  await act(() => vi.advanceTimersByTimeAsync(15000));
  expect(screen.getByText('View PDF')).toBeVisible();
  expect(fetch).toHaveBeenCalledTimes(3);
});

it('limits status retries', async () => {
  vi.useFakeTimers();
  const fetch = vi.fn().mockRejectedValue(new Error('offline'));
  vi.stubGlobal('fetch', fetch);
  render(<Prospectuses detail={detail} company="Acme" />);
  await act(() => vi.advanceTimersByTimeAsync(30000));
  expect(fetch).toHaveBeenCalledTimes(3);
  expect(screen.getByText('Document status unavailable.')).toBeVisible();
});
