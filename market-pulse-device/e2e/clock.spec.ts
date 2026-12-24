import { expect, test, type Page } from '@playwright/test';

async function display(page: Page, route = '/', time = '2026-12-24T04:38:37Z') {
  // Hold the product at the reference time for repeatable pictures.
  await page.clock.install({ time: new Date(Date.parse(time) - 5000) });
  await page.clock.pauseAt(new Date(time));
  await page.goto(route);
  await expect(page.locator('.price')).toHaveCount(4);
  await page.evaluate(() => document.fonts.ready);
}

async function checkViewport(page: Page) {
  expect(await page.evaluate(() => {
    const root = document.documentElement;
    return root.scrollHeight === innerHeight && root.scrollWidth === innerWidth;
  })).toBe(true);
}

for (const [width, height] of [[1920, 720], [1280, 480], [2560, 960], [1920, 1080], [2560, 1440]] as const) {
  test(`fits ${width} × ${height} with a circular dial`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme: width === 1280 ? 'light' : 'dark' });
    await display(page);
    await checkViewport(page);
    const size = width * 3 / 8;
    expect(await page.locator('main').boundingBox()).toEqual({ x: 0, y: (height - size) / 2, width, height: size });
    expect(await page.locator('.clock').boundingBox()).toMatchObject({ width: size, height: size });
    expect(await page.locator('.market-row').evaluateAll(rows => rows.every(row => {
      const price = row.querySelector('.price')!.getBoundingClientRect();
      const chart = row.querySelector('svg')!.getBoundingClientRect();
      return row.scrollHeight <= row.clientHeight && price.right < chart.left
        && chart.right <= row.getBoundingClientRect().right + 1;
    }))).toBe(true);
    if (height === 480 || height === 720) {
      await page.screenshot({ path: `screenshots/clock-${width}x${height}.png` });
    }
  });
}

test('renders the four ordered instruments, matching colours and distinct charts', async ({ page }) => {
  const external: string[] = [];
  page.on('request', request => {
    if (new URL(request.url()).hostname !== '127.0.0.1') external.push(request.url());
  });
  await display(page);
  await expect(page.locator('h2')).toHaveText(['NIFTY 50', 'SENSEX', 'GOLD', 'SILVER']);
  await expect(page.locator('.price')).toHaveText(['25,842.30', '84,510.75', '₹1,32,480', '₹1,86,250']);
  await expect(page.locator('.change')).toHaveText(['+0.62%', '+0.54%', '-0.28%', '+1.14%']);
  await expect(page.getByRole('status')).toHaveText('DEMO');
  await expect(page.locator('.clock line')).toHaveCount(63);
  const white = 'rgb(245, 245, 245)';
  const green = 'rgb(0, 237, 104)';
  const red = 'rgb(255, 84, 91)';
  const names = [white, white, 'rgb(235, 200, 117)', 'rgb(206, 212, 218)'];
  for (const [i, color] of names.entries()) {
    const row = page.getByRole('listitem').nth(i);
    await expect(row.locator('h2')).toHaveCSS('color', color);
    await expect(row.locator('.change')).toHaveCSS('color', i === 2 ? red : green);
    await expect(row.locator('path[stroke]')).toHaveCSS('stroke', i === 2 ? red : green);
  }
  for (const [selector, attr] of [['path[stroke]', 'd'], ['linearGradient', 'id']] as const) {
    const values = await page.locator('.sparkline ' + selector).evaluateAll(
      (nodes, attr) => nodes.map(node => node.getAttribute(attr)), attr,
    );
    expect(new Set(values).size).toBe(4);
  }
  expect(external).toEqual([]);
});

test('simulates network loss, closure and recovery, retaining prices', async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await display(page, '/simulator');
  await expect(page.locator('.device')).toBeVisible();
  await checkViewport(page);
  await page.screenshot({ path: 'screenshots/simulator-1920x1080.png' });
  const prices = page.locator('.price');
  const initial = await prices.allTextContents();
  const controls = page.getByRole('button', { name: 'Simulator controls' });
  for (const [label, name] of [['Network offline', 'offline'], ['Market closed', 'closed']] as const) {
    await controls.click();
    const toggle = page.getByRole('switch', { name: label });
    await toggle.check();
    await controls.click();
    await page.clock.fastForward(5000);
    if (name === 'offline') {
      await expect(page.getByRole('status')).toContainText('OFFLINE');
      await expect(page.getByRole('status')).toContainText('Last updated 10:08:37');
    } else {
      await expect(page.getByText('CLOSED', { exact: true })).toHaveCount(4);
    }
    await expect(prices).toHaveText(initial);
    await page.screenshot({ path: `screenshots/${name}.png` });
    await controls.click();
    await toggle.uncheck();
    await controls.click();
  }
  await page.clock.fastForward(1000);
  await expect(prices).not.toHaveText(initial);
  await expect(page.getByRole('status')).toHaveText('DEMO');
});

test('clock keeps running while paused, resynchronizes and resets the feed', async ({ page }) => {
  await display(page, '/simulator');
  const prices = page.locator('.price');
  const initial = await prices.allTextContents();
  const hand = page.locator('.clock line').last();
  const angle = await hand.getAttribute('transform');
  await page.keyboard.press('Space');
  await page.clock.runFor(100);
  expect(await hand.getAttribute('transform')).not.toBe(angle);
  await page.clock.fastForward(60000);
  await expect(page.locator('.time')).toHaveText('10:09');
  await expect(prices).toHaveText(initial);
  await page.keyboard.press('Space');
  await page.clock.fastForward(1000);
  await expect(prices).not.toHaveText(initial);
  await page.keyboard.press('r');
  await expect(prices).toHaveText(initial);
});

test('simulator controls, persistence, form focus and fullscreen', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 480 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await display(page, '/simulator');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('s');
  await checkViewport(page);
  await expect(page.getByText('Reset settings')).toBeInViewport();
  await expect(page.getByRole('slider')).toHaveValue('95');
  await page.getByLabel('Resolution').selectOption('1280');
  expect(await page.locator('main').evaluate(node => node.clientWidth)).toBe(1280);
  await page.getByRole('slider').focus();
  await page.keyboard.press('s');
  await expect(page.getByRole('complementary')).toBeVisible();
  await page.getByRole('switch', { name: '12-hour time' }).check();
  await page.getByRole('switch', { name: 'Smooth second hand' }).uncheck();
  await page.getByRole('button', { name: 'Fullscreen' }).click();
  await expect(page.getByRole('button', { name: 'Exit fullscreen' })).toBeVisible();
  await page.getByRole('button', { name: 'Exit fullscreen' }).click();
  await page.reload();
  await expect(page.locator('.zone')).toHaveText('AM IST');
  await page.keyboard.press('s');
  await expect(page.getByRole('switch', { name: 'Smooth second hand' })).not.toBeChecked();
  await page.getByText('Reset settings').click();
  await expect(page.locator('.zone')).toHaveText('IST');
});

test('keeps hands behind the digital readout and respects reduced motion', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await display(page, '/', '2026-12-24T01:00:30Z');
  await expect(page.locator('.time')).toHaveText('06:30');
  const hand = page.locator('.clock line').last();
  const angle = await hand.getAttribute('transform');
  await page.clock.runFor(500);
  expect(await hand.getAttribute('transform')).toBe(angle);
  await expect(page.locator('.clock-text')).toHaveCSS('paint-order', 'stroke');
  await expect(page.locator('.price').first()).toHaveCSS('color', 'rgb(245, 245, 245)');
});

test('crosses IST midnight and keeps simulating without network access', async ({ page, context }) => {
  await display(page, '/', '2026-12-24T18:29:59Z');
  await context.setOffline(true);
  const previous = await page.locator('.price').allTextContents();
  await expect(page.locator('.time')).toHaveText('23:59');
  await page.clock.runFor(1100);
  await expect(page.locator('.time')).toHaveText('00:00');
  await expect(page.locator('.date')).toHaveText('FRI 25 DEC');
  await expect(page.locator('.price')).not.toHaveText(previous);
  const hand = page.locator('.clock line').last();
  const angle = await hand.getAttribute('transform');
  expect(parseFloat(angle!.slice('rotate('.length))).toBeLessThan(1);
});
