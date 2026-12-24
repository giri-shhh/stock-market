// Run after npm run build. All account data and market traffic stay in the browser.
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright';

const output = process.env.CHART_SCREENSHOTS || '../chart-screenshots';
await mkdir(output, { recursive: true });
const browser = await chromium.launch();
const page = await browser.newPage({ ignoreHTTPSErrors: true, viewport: { width: 1920, height: 1080 } });
page.setDefaultTimeout(6500);
page.on('console', msg => { if (msg.type() === 'error') console.log(msg.text().slice(0,180)); });
page.on('requestfailed', req => console.log(req.url().slice(0,100), req.failure()));
const errors = [];
page.on('pageerror', e => { errors.push(e.message); console.error(e.message); });
const day = '2026-12-17', expiry = '2026-12-22', key = 'NSE_FO|123456';
const now = Date.parse(day + 'T15:27:20+05:30');
const option = { key, expiry, provider: 'upstox', strike: 25650, side: 'call' };
const instrument = { key, expiry, exchange: 'NSE', symbol: 'NIFTY 25,650 CE', strike: 25650, option: 'CE',
  underlying: 'NIFTY', currency: 'INR', multiplier: 1, lot: 65, tick: .05, units: 'UNITS' };
const candles = [];
let last = 147;
for (let n = 0; n <= 152; n++) {
  const close = n === 152 ? 175 : 147 + n * .18 + Math.sin(n / 5) * 1.55 + Math.cos(n * 1.47) * .54 + Math.sin(n ** 2) * .7;
  candles.push({ start: now - (152 - n) * 60000 - 20000, open: last, close, high: Math.max(last, close) + .4,
    low: Math.min(last, close) - .4, volume: 100, provisional: false, revision: 1 });
  last = close;
}
const position = { id: 'abc', instrument, product: 'PAPER', side: 'BUY', quantity: 65, average: 170,
  time: new Date(candles[120].start + 5000).toISOString() };
const order = { instrument, product: 'PAPER', positionId: position.id, side: 'SELL', status: 'OPEN', quantity: 65,
  remaining: 65, filled: 0, editable: true, validity: 'DAY' };
const book = { mode: 'PAPER', account: 'Simulator', version: 1, positions: [position], orders: [
  { ...order, id: 't1', type: 'LIMIT', intent: 'TARGET', limit: 190 },
  { ...order, id: 'sl', type: 'SL-M', intent: 'STOP', trigger: 160 },
], executions: [{ ...position, price: 170, orderId: 'paper-1' }] };
await page.clock.setFixedTime(new Date(now));
await page.addInitScript(({ book, option, day, now }) => {
  const selection = { instrument: { id: 'upstox:' + option.key + ':' + option.expiry, option }, timeframe: '1m' };
  localStorage.setItem('marketPulse:chartWorkspace:v1', JSON.stringify({ version: 1, layout: 'single', active: 'primary',
    slots: { primary: selection, second: selection } }));
  window.commands = [];
  window.fillTarget = () => {
    book.version++;
    book.orders = book.orders.filter(o => o.id !== 't1');
    window.sendBook();
  };
  window.EventSource = class extends EventTarget {
    constructor(path) {
      super();
      if (path.includes('/chain/stream')) this.timer = setInterval(() => this.dispatchEvent(new MessageEvent('chain-prices',
        { data: JSON.stringify({ expiry: option.expiry, status: 'STREAMING', generation: 1, prices: [
          { key: option.key, ltp: 175, timestamp: now, revision: 1 }] }) })), 500);
    }
    close() { clearInterval(this.timer); }
  };
  const request = window.fetch;
  window.fetch = async (url, init) => {
    if (String(url).includes('/chart-orders/stream')) return new Response(new ReadableStream({
      start(controller) {
        window.disconnect = () => controller.close();
        window.sendBook = () => controller.enqueue(new TextEncoder().encode('event: snapshot\ndata: ' + JSON.stringify(book) + '\n\n'));
        window.sendBook();
      },
    }));
    if (String(url).includes('/chart-orders/command')) {
      const cmd = JSON.parse(init.body);
      if (window.rejectNext) {
        window.rejectNext = false;
        return Response.json({ detail: 'Order rejected by simulator' }, { status: 409 });
      }
      window.commands.push(cmd);
      book.version++;
      if (cmd.action === 'MODIFY') book.orders.find(o => o.id === cmd.subject).limit = cmd.limit;
      if (cmd.action === 'CANCEL') book.orders = book.orders.filter(o => o.id !== cmd.subject);
      if (cmd.action === 'EXIT') { book.orders = []; book.positions = []; }
      return Response.json(book);
    }
    return request(url, init);
  };
}, { book, option, day, now });
await page.route('http://127.0.0.1:5195/**', route => {
  const path = new URL(route.request().url()).pathname;
  if (path.startsWith('/api/')) return route.fallback();
  return route.fulfill({ path: 'dist' + (path === '/' ? '/index.html' : path) });
});
await page.route('**/api/**', route => {
  const path = new URL(route.request().url()).pathname;
  let json = [];
  if (path.endsWith('/simple/price')) json = Object.fromEntries(['bitcoin', 'ethereum', 'tether'].map((id, n) =>
    [id, { usd: [89560, 1491.98, .9998][n], last_updated_at: now / 1000, usd_24h_change: [1.21, 2.1, .01][n] }]));
  if (path.endsWith('/spot')) json = ['BTC', 'ETH', 'USDT'].map(asset => ({ asset, tracked: true, pair: asset + 'INR', quoteCurrency: 'INR' }));
  if (path.endsWith('/treasury-yields')) json = ['DGS10', 'DGS2', 'T10Y2Y'].map((seriesId, n) => ({ seriesId, source: 'FRED',
    status: 'READY', history: [], unit: n === 2 ? 'PERCENTAGE_POINTS' : 'PERCENT', latest: { date: day, value: [4.88, 4.69, .19][n] },
    previous: null, changeBps: [2, 8, -6][n] }));
  if (path.endsWith('/brent')) json = { symbol: 'BRENT', provider: 'UPSTOX', displayName: 'Brent Crude Oil', price: 89.18,
    change: 3, changePercent: 3.48, providerRefreshIntervalSeconds: 60, evaluatedAt: new Date(now).toISOString(),
    sourceTimestamp: new Date(now).toISOString(), marketStatus: 'OPEN', dataStatus: 'UPDATING' };
  if (path.endsWith('/unlock')) json = { token: 'isolated-browser-fixture', expiresInSeconds: 3600 };
  if (path.endsWith('/accounts')) json = [{ account: 'Simulator', mode: 'PAPER' }];
  if (path.endsWith('/instrument')) json = instrument;
  if (path.endsWith('/option-candles')) json = { status: 'AVAILABLE', candles };
  if (path.endsWith('/expiries')) json = [expiry];
  if (path.endsWith('/chain')) {
    const leg = (n, call) => ({ key: call && n === 0 ? key : 'NSE_FO|' + (123800 + n * 2 + Number(call)),
      label: 'NIFTY', ltp: +(175 * Math.exp((call ? -1 : 1) * n * .15)).toFixed(2), oi: Math.round(2e6 + 15e5 * Math.sin(n * (call ? .8 : .3))) });
    json = { expiry, fetchedAt: now, coverage: { expectedCalls: 27, expectedPuts: 27, quotedCalls: 27, quotedPuts: 27, callsWithOi: 27, putsWithOi: 27 },
      pcr: { status: 'UNAVAILABLE' }, strikes: Array.from({ length: 27 }, (_, k) => ({
        strike: 25650 + (k - 13) * 50, call: leg(k - 13, true), put: leg(k - 13, false) })) };
  }
  if (path.endsWith('/upstox')) json = { revision: 1, connection: 'CONNECTED', freshnessMs: 90000,
    quotes: [['nifty-50', 25660, -10], ['bank-nifty', 63579.75, 328.8], ['india-vix', 12.64, -.36],
      ['spx', 7195.92, 200.84], ['ndx', 24353.15, 883.65], ['gift-nifty', 25672, 40], ['usd-inr', 91.54, .21, 'INR'],
      ['wti', 84.2, 1.23, 'USD/bbl'], ['gold', 127006, 2603, 'INR/10 g']].map(([id, value, change, unit]) =>
      ({ id, provider: 'Upstox', unit: unit || 'points', value, previousClose: value - change, sessionChange: change,
        sessionChangePercent: change / (value - change) * 100, marketState: 'OPEN', session: day, timestamp: now })) };
  if (path.endsWith('/nifty-50/candles')) json = { instrumentId: 'nifty-50', interval: '1m', session: day, candles };
  return route.fulfill({ json });
});
const button = name => page.getByRole('button', { name, exact: true }).first();
async function selectInstrument(query) {
  await button('Chart instrument').click();
  const search = page.getByRole('combobox', { name: 'Search instruments' });
  await search.fill(query);
  await search.press('Enter');
}
const shot = name => page.screenshot({ path: output + '/' + name + '.png' });
try {
  await page.goto('http://127.0.0.1:5195/');
  await selectInstrument('upstox:' + key + ':' + expiry);
  await button('Orders').click();
  await page.locator('input[name=pin]').fill('0000');
  await button('Unlock orders').click();
  await button('New paper order').waitFor();
  await button('Done').click();
  await page.locator('.co-line').first().waitFor();
  assert.equal(await page.locator('.co-layer').count(), 1);
  await button('Orders').click();
  await button('Fit orders into visible range').click();
  await page.mouse.move(5, 5);
  await page.waitForTimeout(450);
  for (const [width, height] of [[1366, 768], [2560, 1440], [1920, 1080]]) {
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(400);
    await page.evaluate(() => window.scrollTo(0, 0));
    if (width === 1366) await page.locator('.mp-chart-workspace').scrollIntoViewIfNeeded();
    await shot('dashboard-' + width);
  }
  console.log(await page.locator('.co-layer').first().innerText());
  await page.locator('.mp-chart-workspace').screenshot({ path: output + '/chart.png' });
  const marker = await page.locator('.mp-nifty-plot').first().evaluate(root => {
    for (const canvas of root.querySelectorAll('canvas')) {
      const { width, height } = canvas;
      const rect = canvas.getBoundingClientRect();
      const data = canvas.getContext('2d').getImageData(0, 0, width, height).data;
      for (let n = 0; n < data.length; n += 4) {
        if (data[n] === 66 && data[n + 1] === 165 && data[n + 2] === 245)
          return { x: rect.x + (n / 4 % width), y: rect.y + Math.floor(n / 4 / width) + 2 };
      }
    }
  });
  assert.ok(marker);
  await page.mouse.click(marker.x, marker.y);
  await page.getByText(/paper-1/).first().waitFor();
  await button('Done').click();
  const aligned = async () => {
    await page.waitForTimeout(250);
    assert.ok(await page.locator('[data-line=p-abc]').first().evaluate(label => {
      const pane = label.closest('.mp-nifty-plot');
      const box = label.getBoundingClientRect();
      return Array.from(pane.querySelectorAll('canvas')).some(canvas => {
        const bounds = canvas.getBoundingClientRect();
        if (bounds.width < 250) return false;
        const y = Math.round((box.y + 12 - bounds.y) * canvas.height / bounds.height);
        const pixel = canvas.getContext('2d').getImageData(35, y - 2, 1, 5).data;
        return Array.from(pixel).some((_, i) => i % 4 === 0 && pixel[i] === 41 && pixel[i + 1] === 98 && pixel[i + 2] === 255);
      });
    }), 'Position is aligned to the native line');
  };
  await aligned();
  await page.emulateMedia({ colorScheme: 'light' });
  await page.mouse.move(4, 4);
  await page.locator('.mp-chart-workspace').screenshot({ path: output + '/light-preference.png' });
  await page.emulateMedia({ colorScheme: 'dark' });
  const plot = await page.locator('.co-layer').first().boundingBox();
  await page.mouse.move(plot.x + 105, plot.y + 80);
  await page.mouse.wheel(0, -90);
  await page.mouse.down();
  await page.mouse.move(plot.x + 80, plot.y + 80, { steps: 4 });
  await page.mouse.up();
  await aligned();
  await button('Fullscreen chart').click();
  await aligned();
  await button('Exit fullscreen').click();
  await page.waitForFunction(() => !document.fullscreenElement);
  await page.waitForTimeout(600);
  await aligned();
  const target = button('Target 65');
  await target.waitFor();
  assert.match(await page.locator('.co-layer').first().innerText(), /325\.00/);
  const drag = async () => {
    await page.waitForTimeout(400);
    const box = await target.boundingBox();
    assert.ok(box);
    await page.mouse.move(box.x + 10, box.y + 10);
    await page.mouse.down();
    await page.mouse.move(box.x + 10, box.y + 32, { steps: 6 });
  };
  await drag();
  await page.keyboard.press('Escape');
  await page.mouse.up();
  assert.equal(await page.locator('dialog[open]:not([data-tip])').count(), 0);
  await drag();
  await page.mouse.up();
  await button('Confirm modify order').waitFor();
  await shot('modify');
  await button('Cancel').click();
  assert.equal(await page.evaluate(() => window.commands.length), 0);
  await page.evaluate(() => { window.rejectNext = true; });
  await target.dblclick();
  await button('Confirm modify order').click();
  await page.getByText('Order rejected by simulator').waitFor();
  await button('Cancel').click();
  await page.evaluate(() => window.disconnect());
  await page.getByText(/Orders disconnected/).first().waitFor();
  await page.getByText(/Orders disconnected/).first().waitFor({ state: 'detached' });
  await target.dblclick();
  await button('Decrease Limit price').click();
  await button('Confirm modify order').click();
  await page.waitForFunction(() => window.commands.length === 1);
  assert.equal(await page.evaluate(() => window.commands[0].limit), 189.95);
  await drag();
  await page.evaluate(() => window.fillTarget());
  await page.mouse.up();
  await page.getByText(/Preview discarded/).waitFor();
  await page.getByText(/Preview discarded/).click();
  await selectInstrument('nifty-50');
  await page.locator('[data-line]').first().waitFor({ state: 'detached' });
  await selectInstrument('upstox:' + key + ':' + expiry);
  await page.locator('[data-line=p-abc]').waitFor();
  await button('Layout').click();
  await button('Two stacked').click();
  await page.waitForFunction(() => document.querySelectorAll('.co-layer').length === 2);
  await button('Cancel SL').click();
  await button('Confirm cancel order').click();
  await page.locator('[data-line=o-sl]').first().waitFor({ state: 'detached' });
  await button('Reverse position').click();
  assert.match(await page.locator('dialog[open]:not([data-tip])').innerText(), /130/);
  await button('Cancel').click();
  await button('Exit position').click();
  await button('Confirm exit position').click();
  await page.locator('[data-line]').first().waitFor({ state: 'detached' });
  assert.deepEqual(errors, []);
  console.log('Chart order interactions passed');
} catch (e) {
  await shot('failure');
  console.log((await page.locator('body').innerText()).slice(0, 950));
  throw e;
} finally { await browser.close(); }
