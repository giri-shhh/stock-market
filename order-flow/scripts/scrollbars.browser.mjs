// Run with node scripts/scrollbars.browser.mjs after npm run build.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';

const browser = await chromium.launch({ ignoreDefaultArgs: ['--hide-scrollbars'] });
const hidden = 'rgba(0, 0, 0, 0) rgba(0, 0, 0, 0)';
try {
  const page = await browser.newPage();
  await page.route('**/*', route => {
    const { origin, pathname } = new URL(route.request().url());
    if (origin !== 'http://localhost' || pathname.startsWith('/api/')) return route.fulfill({ json: [] });
    return route.fulfill({ path: 'dist' + (pathname === '/' ? '/index.html' : pathname) });
  });

  for (const path of ['/', '/order-flow.html']) {
    await page.goto('http://localhost' + path);
    const nav = page.locator('.view-navigation');
    await nav.waitFor();
    for (const width of [1366, 390]) {
      await page.setViewportSize({ width, height: 720 });
      if (path === '/') {
        const cards = page.locator('.mp-overview .mp-panel-scroll');
        assert.equal(await cards.count(), 6);
        const indices = cards.first();
        await indices.evaluate(el => { el.scrollTop = 0; });
        await indices.hover();
        await page.mouse.wheel(0, 100);
        await page.waitForFunction(() => document.querySelector('.mp-overview .mp-panel-scroll').scrollTop > 0,
          undefined, { timeout: 3000 });
      }
      const axes = await nav.evaluate(el => [el.scrollWidth > el.clientWidth, el.scrollHeight > el.clientHeight]);
      assert.deepEqual(axes, width === 390 ? [true, false] : [false, true], path + ' navigation at ' + width);
      for (const theme of ['dark', 'light']) {
        await page.waitForFunction(() => !document.querySelector('[data-scrolling]'), null, { timeout: 3000 });
        const mismatches = await page.evaluate(({ theme, hidden }) => {
          document.documentElement.dataset.theme = theme;
          return [...document.querySelectorAll('html, body *')].filter(el => {
            const style = getComputedStyle(el);
            if (el.matches('.mp-overview .mp-panel-scroll')) {
              return style.scrollbarWidth !== 'none' || style.overflowY !== 'auto';
            }
            return (el === document.documentElement || /scroll|auto/.test(style.overflow)) &&
              (style.scrollbarColor !== hidden || style.scrollbarWidth !== 'auto');
          }).map(el => el.className || el.tagName);
        }, { theme, hidden });
        assert.deepEqual(mismatches, [], path + ' scrollbars in ' + theme + ' at ' + width);

        const thumb = theme === 'dark' ? 'rgb(56, 63, 68)' : 'rgb(186, 197, 206)';
        const size = await nav.evaluate(el => [el.clientWidth, el.clientHeight]);
        await nav.hover();
        assert.equal(await nav.evaluate(el => getComputedStyle(el).scrollbarColor), hidden);
        const delta = theme === 'dark' ? 100 : -100;
        await page.mouse.wheel(axes[0] ? delta : 0, axes[1] ? delta : 0);
        await page.waitForFunction(color => getComputedStyle(document.querySelector('.view-navigation')).scrollbarColor === color,
          thumb + ' rgba(0, 0, 0, 0)', { timeout: 3000 });
        assert.deepEqual(await nav.evaluate(el => [el.clientWidth, el.clientHeight]), size);
        assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).scrollbarColor), hidden);
        await page.waitForFunction(color => getComputedStyle(document.querySelector('.view-navigation')).scrollbarColor === color,
          hidden, { timeout: 3000 });
      }
    }
  }
} finally {
  await browser.close();
}
