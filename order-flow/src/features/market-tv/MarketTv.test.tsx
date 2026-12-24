import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MarketTvSection } from './MarketTvSection';
import MarketTvPage from './MarketTvPage';
import { YoutubePlayerProvider } from './YoutubePlayer';
import { duration, stats, type Video } from './youtube';

const item: Video = {
  videoId: 'testvideo01', title: 'Index levels', thumbnailUrl: '/thumbnail', channelId: 'example',
  channelName: 'Test station', publishedAt: '2026-01-01T00:00:00Z', durationSeconds: 754,
  liveBroadcastContent: 'none', viewCount: 1200000, categories: ['INDIA'], relatedSymbols: ['NIFTY50'],
};
const broadcast: Video = { ...item, videoId: 'testvideo02', title: 'Market open', liveBroadcastContent: 'live',
  concurrentViewers: 12000 };

function mount() {
  const fetcher = vi.fn(async (path: string) => Response.json(path.endsWith('dashboard')
    ? { live: [broadcast], latest: { items: [item] } } : path.endsWith('channels') ? [] : { items: [item] }));
  vi.stubGlobal('fetch', fetcher);
  render(<MemoryRouter><YoutubePlayerProvider><Routes>
    <Route path="/" element={<MarketTvSection />} /><Route path="/market-tv" element={<MarketTvPage />} />
  </Routes></YoutubePlayerProvider></MemoryRouter>);
  return fetcher;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.removeItem('marketTv.saved');
});

describe('Market TV', () => {
  it('prioritizes live broadcasts, shows real counts, scrolls and filters without a reload', async () => {
    const fetcher = mount();
    expect(screen.getByRole('group')).toHaveAttribute('aria-busy', 'true');
    expect(await screen.findByText('12K watching')).toBeVisible();
    expect(screen.getByText('12:34')).toBeVisible();
    expect(screen.getAllByRole('article')[0]).toHaveTextContent('Market open');
    const rail = screen.getByRole('group');
    rail.scrollBy = vi.fn();
    Object.defineProperties(rail, { clientWidth: { value: 600 }, scrollWidth: { value: 1200 } });
    fireEvent.scroll(rail);
    fireEvent.click(screen.getByRole('button', { name: 'Next videos' }));
    fireEvent.keyDown(rail, { key: 'ArrowLeft' });
    expect(rail.scrollBy).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole('button', { name: 'India' }));
    await screen.findByText('Index levels');
    expect(fetcher).toHaveBeenCalledWith('/api/youtube/videos?category=INDIA', expect.anything());
    expect(screen.queryByText('Market open')).toBeNull();
  });

  it('keeps one player through minimize, route change, restore and close', async () => {
    const destroy = vi.fn();
    const started = vi.fn();
    vi.stubGlobal('YT', { Player: class {
      constructor() { started(); }
      destroy = destroy;
    } });
    for (const key of ['show', 'showModal', 'close'] as const) {
      Object.defineProperty(HTMLDialogElement.prototype, key, { configurable: true, value(this: HTMLDialogElement) {
        this.open = key !== 'close';
      } });
    }
    mount();
    fireEvent.click(await screen.findByText('Market open'));
    await waitFor(() => expect(started).toHaveBeenCalledOnce());
    fireEvent.click(screen.getByLabelText('Minimize'));
    fireEvent.click(screen.getByText('View All'));
    expect(await screen.findByRole('searchbox')).toBeVisible();
    expect(screen.getByRole('dialog')).toHaveClass('tv-mini');
    fireEvent.click(screen.getByLabelText('Restore'));
    expect(screen.getByRole('dialog')).toHaveTextContent('Market open');
    expect(started).toHaveBeenCalledOnce();
    expect(destroy).not.toHaveBeenCalled();
    fireEvent.click(screen.getByLabelText('Close player'));
    expect(destroy).toHaveBeenCalledOnce();
  });

  it('keeps only saved IDs in this browser and filters Watch Later', async () => {
    const fetcher = mount();
    fireEvent.click((await screen.findAllByLabelText('Watch Later'))[1]);
    expect(localStorage.getItem('marketTv.saved')).toBe('["testvideo01"]');
    fireEvent.click(screen.getByText('View All'));
    fireEvent.click(await screen.findByText('Watch Later'));
    await waitFor(() => expect(fetcher).toHaveBeenCalledWith('/api/youtube/videos?sort=latest&ids=testvideo01', expect.anything()));
  });

  it('retains filters when collapsed and clears them without losing the active category', async () => {
    const fetcher = mount();
    fireEvent.click(await screen.findByText('View All'));
    fireEvent.click(await screen.findByRole('button', { name: 'Indian Markets' }));
    const toggle = screen.getByRole('button', { name: 'Filters' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(toggle);
    fireEvent.change(screen.getByLabelText('Language'), { target: { value: 'hi' } });
    fireEvent.click(toggle);
    expect(screen.getByLabelText('Language')).not.toBeVisible();
    expect(fetcher).toHaveBeenCalledWith('/api/youtube/videos?sort=latest&language=hi&category=INDIA', expect.anything());
    fireEvent.click(toggle);
    fireEvent.click(screen.getByText('Clear filters'));
    expect(fetcher).toHaveBeenLastCalledWith('/api/youtube/videos?sort=latest&category=INDIA', expect.anything());
  });

  it('recovers from failures and displays empty results', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValueOnce(Error()).mockResolvedValueOnce(Response.json({
      live: [], latest: { items: [] },
    })));
    render(<MarketTvSection />);
    fireEvent.click(await screen.findByText('Try again'));
    expect(await screen.findByText('No videos available yet.')).toBeVisible();
  });

  it('formats recordings without inventing missing statistics', () => {
    expect(duration(3723)).toEqual('1:02:03');
    expect(stats({ ...broadcast, concurrentViewers: null })).toBe('Live now');
    expect(stats(item, Date.parse(item.publishedAt) + 900000)).toBe('1.2M views · 15 minutes ago');
  });
});
