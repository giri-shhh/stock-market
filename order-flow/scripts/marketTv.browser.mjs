// Run after npm run build. This checks actual container widths and iframe identity in Chromium.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';

const browser = await chromium.launch();
const items = Array.from({ length: 10 }, (_, i) => ({
  videoId: 'testvideo0' + i, channelId: 'test', title: 'Index analysis ' + i, thumbnailUrl: '/test.svg',
  publishedAt: new Date().toISOString(), channelName: 'Example', durationSeconds: 125,
  categories: ['INDIA'], relatedSymbols: [], liveBroadcastContent: i ? 'none' : 'live',
}));
try {
  const page = await browser.newPage();
  await page.route('**/*', route => {
    const { origin, pathname } = new URL(route.request().url());
    if (pathname === '/iframe_api') return route.fulfill({ contentType: 'application/javascript', body: `
      window.YT = { Player: class {
        constructor(slot, options) {
          this.frame = document.createElement('iframe');
          slot.replaceWith(this.frame);
          options.events.onReady();
        }
        destroy() { this.frame.remove(); }
      }};
      window.onYouTubeIframeAPIReady();
    ` });
    if (pathname === '/test.svg') return route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg"/>' });
    if (pathname.startsWith('/api/youtube/')) {
      if (process.env.TV_PREVIEW) return route.fetch({ url: process.env.TV_PREVIEW + pathname + new URL(route.request().url()).search })
        .then(response => route.fulfill({ response }));
      const json = pathname.endsWith('/dashboard') ? { live: items.slice(0, 1), latest: { items: items.slice(1) } }
        : pathname.endsWith('/channels') ? [] : { items };
      return route.fulfill({ json });
    }
    if (origin !== 'http://localhost') return process.env.TV_PREVIEW && /\.(ytimg|ggpht)\.com$/.test(new URL(origin).hostname)
      ? route.continue() : route.abort();
    if (pathname.startsWith('/api/')) return route.fulfill({ json: [] });
    return route.fulfill({ path: 'dist' + (pathname === '/' ? '/index.html' : pathname) });
  });
  await page.goto('http://localhost/', { waitUntil: 'domcontentloaded' });
  const section = page.locator('.tv-section');
  const first = section.locator('.tv-open').first();
  await first.waitFor({ timeout: 15000 });
  assert.equal(await page.locator('.mp-news-events + .tv-section').count(), 1);
  for (const [width, expected] of [[1920,6],[1440,5],[1280,4],[820,3],[390,1],[320,1]]) {
    await page.setViewportSize({ width, height: 900 });
    await section.scrollIntoViewIfNeeded();
    const result = await section.locator('.tv-rail').evaluate(rail => ({
      width: rail.clientWidth, count: Math.round((rail.clientWidth + 14) / (rail.firstElementChild.offsetWidth + 14)),
    }));
    console.log(width, result);
    assert.equal(result.count, expected);
    assert.ok(result.width < width);
    if (process.env.TV_PREVIEW && [1920,390].includes(width)) {
      await page.waitForTimeout(1400);
      for (const theme of ['light', 'dark']) {
        await page.evaluate(value => { document.documentElement.dataset.theme = value; }, theme);
        await section.screenshot({ path: '../verification/market-tv-' + width + '-' + theme + '.png' });
      }
    }
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await first.click();
  const frame = page.locator('.tv-frame iframe');
  await frame.waitFor();
  const original = await frame.elementHandle();
  await page.getByLabel('Minimize', { exact: true }).click();
  await section.getByText('View All').click();
  await page.locator('.tv-grid .tv-open').first().waitFor();
  assert.ok(await original.evaluate(node => node.isConnected));
  const box = await frame.boundingBox();
  assert.ok(box.width >= 200 && box.height >= 200);
  await page.getByLabel('Restore', { exact: true }).click();
  assert.ok(await original.evaluate(node => node.isConnected));
  await page.getByLabel('Close player').click();
  assert.equal(await frame.count(), 0);

  // Check the full page independently. Its outer .mp-app also declares a named container.
  for (const [width, expected] of [[2048,6],[1920,5],[1440,4],[1280,4],[820,2],[390,1],[320,1]]) {
    await page.setViewportSize({ width, height: 900 });
    const result = await page.locator('.tv-grid').evaluate(grid => {
      const thumb = grid.querySelector('.tv-thumb').getBoundingClientRect();
      return {
        columns: getComputedStyle(grid).gridTemplateColumns.split(' ').length,
        ratio: thumb.width / thumb.height,
        overflow: document.documentElement.scrollWidth - innerWidth,
      };
    });
    assert.equal(result.columns, expected, 'Market TV columns at ' + width);
    assert.ok(Math.abs(result.ratio - 16 / 9) < .01);
    assert.equal(result.overflow, 0);
  }
  await page.getByRole('button', { name: 'Filters' }).click();
  await page.getByLabel('Language', { exact: true }).selectOption('hi');
  await page.getByText('Clear filters').click();
  await page.getByRole('button', { name: 'More categories' }).click();
  await page.getByRole('button', { name: 'Previous categories' }).waitFor();
} finally {
  await browser.close();
}
