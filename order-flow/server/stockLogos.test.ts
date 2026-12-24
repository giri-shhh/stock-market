// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest';
import { serveStockLogo } from './stockLogos.mjs';

afterEach(() => vi.unstubAllGlobals());

async function request(isin: string) {
  const res = { writeHead: vi.fn().mockReturnThis(), end: vi.fn() };
  await serveStockLogo({ method: 'GET', url: '/stock-logos/' + isin + '.svg' }, res);
  return res;
}

it('shares and caches SVG downloads and isolates the image document', async () => {
  const fetcher = vi.fn(async () => new Response('<svg />', { headers: { 'content-type': 'image/svg+xml' } }));
  vi.stubGlobal('fetch', fetcher);
  const [res] = await Promise.all([request('INE0LXG01040'), request('INE0LXG01040')]);
  await request('INE0LXG01040');
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(res.writeHead).toHaveBeenCalledWith(200, expect.objectContaining({
    'Content-Security-Policy': expect.stringContaining('sandbox'),
  }));
  expect(res.end.mock.calls[0][0].toString()).toBe('<svg />');
});

it('rejects invalid identifiers, placeholders and non-images', async () => {
  const fetcher = vi.fn()
    .mockResolvedValueOnce(new Response('<svg />', { headers: { 'content-type': 'image/svg+xml', 'x-logo-fallback': 'missing' } }))
    .mockResolvedValueOnce(new Response('<html />'));
  vi.stubGlobal('fetch', fetcher);
  for (const id of ['bad/path', 'INE775A08105', 'INE775A08105', 'INE213A01029']) {
    expect((await request(id)).writeHead.mock.calls[0][0]).toBe(404);
  }
  expect(fetcher).toHaveBeenCalledTimes(2);
});
