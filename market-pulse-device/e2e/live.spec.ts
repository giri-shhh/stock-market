import { expect, test, type Page } from '@playwright/test';

const timestamp = Date.parse('2026-12-24T04:38:37Z');

function batch(sequence = 10, epoch = 'boot-a') {
  const serverTime = new Date(timestamp + (sequence - 10) * 1000).toISOString();
  const instruments = ['NIFTY50', 'SENSEX', 'GOLD', 'SILVER'].map((symbol, i) => ({
    symbol, displayName: i === 0 ? 'NIFTY 50' : symbol, exchange: ['NSE', 'BSE', 'MCX', 'MCX'][i],
    source: 'UPSTOX', sessionDate: '2026-12-24', lastUpdated: serverTime, marketStatus: 'OPEN',
    currentPrice: [25842.30, 84510.75, 132480, 186250][i] as number | null,
    previousClose: [25683.06, 84056.85, 132852, 184150][i],
    change: [159.24, 453.90, -372, 2100][i], changePercent: [.62, .54, -.28, 1.14][i],
    decimalPlaces: i < 2 ? 2 : 0, dataStatus: 'FRESH', staleAfterMs: 90000,
    contract: i < 2 ? null : {
      instrumentKey: 'MCX_FO|' + (1000 + i), expiry: '2027-01-05', tradingSymbol: symbol + ' FUT 05 JAN 27',
      quoteUnit: i === 2 ? 'INR/10 g' : 'INR/kg', lotSize: i === 2 ? 1 : 30,
    },
  }));
  return { serverTime, epoch, sequence, providerStatus: 'CONNECTED', instruments };
}
type Batch = ReturnType<typeof batch>;

declare global {
  interface Window {
    fixture: {
      emit: (frame: Batch, event?: string) => void;
      network: (online: boolean) => void;
      reset: (frame: Batch) => void;
      stats: { active: number; peak: number; history: number; snapshots: number };
    };
  }
}

async function start(page: Page, archiveLag = false) {
  await page.setViewportSize({ width: 2304, height: 1080 });
  await page.clock.install({ time: new Date(timestamp - 5000) });
  await page.clock.pauseAt(new Date(timestamp));
  await page.addInitScript(({ initial, archiveLag }) => {
    let state = initial;
    if (archiveLag) state.instruments.forEach(q => { q.marketStatus = 'CLOSED'; q.dataStatus = 'CACHED'; });
    let channel: ReadableStreamDefaultController<Uint8Array> | undefined;
    const stats = { active: 0, peak: 0, history: 0, snapshots: 0 };
    let online = true;
    Object.defineProperty(navigator, 'onLine', { get: () => online });
    const emit = (frame: Batch, event = 'MARKET_UPDATE') => {
      state = frame;
      const bytes = new TextEncoder().encode('event:' + event + '\r\ndata:' + JSON.stringify(frame) + '\r\n\r\n');
      channel!.enqueue(bytes.slice(0, 15));
      channel!.enqueue(bytes.slice(15));
    };
    window.fixture = {
      emit, stats, reset: frame => { state = frame; },
      network(value) {
        online = value;
        window.dispatchEvent(new Event(value ? 'online' : 'offline'));
      },
    };
    const original = window.fetch;
    window.fetch = async (input, init) => {
      const path = String(input);
      if (path.endsWith('/stream')) {
        return new Response(new ReadableStream({
          start(controller) {
            stats.peak = Math.max(++stats.active, stats.peak);
            channel = controller;
            init!.signal!.addEventListener('abort', () => { stats.active--; controller.close(); }, { once: true });
            emit(state, 'SNAPSHOT');
          },
        }), { headers: { 'Content-Type': 'text/event-stream' } });
      }
      if (path.endsWith('/snapshot')) {
        stats.snapshots++;
        const old = structuredClone(state);
        old.sequence--;
        old.instruments[0]!.currentPrice = 1;
        await new Promise(resolve => setTimeout(resolve, 200));
        return Response.json(old);
      }
      if (path.includes('/history?')) {
        stats.history++;
        let seed = 83;
        const instruments = state.instruments.map((q, i) => {
          let price = q.previousClose!;
          const points = Array.from({ length: 50 }, (_, j) => {
            seed = Math.imul(seed, 1664525) + 1013904223 >>> 0;
            price += q.change! / 50 + (seed / 4294967296 - .5) * Math.abs(q.change!) * .15;
            return { timestamp: Date.parse(q.lastUpdated) - (50 - j) * 60000, price: price + i };
          });
          if (archiveLag && stats.history === 1) {
            if (i === 1) return { ...q, sessionDate: '2026-12-23', points };
            if (i === 2) return { ...q, contract: { ...q.contract, expiry: '2027-02-05' }, points };
            if (i === 3) return { ...q, points: [] };
          }
          return { ...q, points };
        }).filter(q => !path.includes('&symbols=') || path.split('&symbols=')[1]!.split(',').includes(q.symbol));
        return Response.json({ ...state, instruments });
      }
      return original(input, init);
    };
  }, { initial: batch(), archiveLag });
  await page.goto('/simulator');
  await page.getByRole('button', { name: 'Simulator controls' }).click();
  await page.getByLabel('Data mode').selectOption('LIVE');
  await expect(page.locator('.feed-state')).toHaveText(archiveLag ? 'MARKET CLOSED' : 'LIVE');
  await expect(page.locator('.sparkline path[stroke]')).toHaveCount(archiveLag ? 1 : 4);
  await page.clock.runFor(300);
  await expect(page.locator('.price').first()).toHaveText('25,842.30');
}

const send = (page: Page, frame: Batch) => page.evaluate(f => window.fixture.emit(f), frame);
const network = (page: Page, value: boolean) => page.evaluate(v => window.fixture.network(v), value);

test('closed rows wait for matching dates and expiries, then recover without manual reload', async ({ page }) => {
  await start(page, true);
  await expect(page.getByText('History pending')).toHaveCount(3);
  await expect(page.locator('.change').nth(2)).toHaveText('-0.28%');
  await page.screenshot({ path: 'screenshots/history-pending-fixture.png', animations: 'disabled' });
  const closed = batch(21);
  closed.instruments.forEach(q => { q.marketStatus = 'CLOSED'; q.dataStatus = 'CACHED'; });
  await page.clock.fastForward(11000);
  await send(page, closed);
  await expect(page.getByText('History pending')).toHaveCount(3);
  await page.clock.fastForward(19000);
  await expect(page.getByText('History pending')).toHaveCount(0);
  await expect(page.locator('.sparkline path[stroke]')).toHaveCount(4);
  await expect(page.locator('[data-instrument="gold"] .sparkline.negative')).toHaveCount(1);
  expect(await page.evaluate(() => window.fixture.stats.history)).toBe(2);
});

test('full live batch, older REST, duplicates, independent flash and day colour', async ({ page }) => {
  await start(page);
  await page.getByRole('button', { name: 'Simulator controls' }).click();
  await page.evaluate(() => document.fonts.ready);
  await page.locator('.display').screenshot({ path: 'screenshots/live-fixture.png' });
  const next = batch(11);
  next.instruments[0]!.currentPrice = 25840;
  await send(page, next);
  await expect(page.locator('.price').first()).toHaveText('25,840.00');
  await expect(page.locator('.change').first()).toHaveCSS('color', 'rgb(0, 237, 104)');
  const flashes = await page.locator('.price').evaluateAll(nodes => nodes.map(n => n.getAnimations().length));
  expect(flashes).toEqual([1, 0, 0, 0]);
  await send(page, batch(11));
  await send(page, batch(10));
  await expect(page.locator('.price').first()).toHaveText('25,840.00');
  await page.getByLabel('NIFTY 50 quote details').click();
  await expect(page.locator('.details')).toContainText('25,683.06');
});

test('MCX trades after stock exchanges close, then all markets close', async ({ page }) => {
  await start(page);
  const frame = batch(11);
  for (const q of frame.instruments.slice(0, 2)) {
    q.marketStatus = 'CLOSED';
    q.dataStatus = 'CACHED';
  }
  await send(page, frame);
  await expect(page.locator('.closed')).toHaveCount(2);
  await expect(page.locator('.chart-slot').first()).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await expect(page.locator('.feed-state')).toHaveText('LIVE');
  await page.screenshot({ path: 'screenshots/mixed-session-fixture.png', animations: 'disabled' });
  frame.sequence++;
  frame.instruments.forEach(q => { q.marketStatus = 'CLOSED'; q.dataStatus = 'CACHED'; });
  await send(page, frame);
  await expect(page.locator('.feed-state')).toHaveText('MARKET CLOSED');
});

test('five-minute outage, independent clock, cache restore and backend restart with lower sequence', async ({ page }) => {
  await start(page);
  await page.clock.fastForward(15000);
  await send(page, batch(25));
  await page.clock.fastForward(15000);
  await network(page, false);
  await page.clock.fastForward(300000);
  await expect(page.locator('.time')).toHaveText('10:14');
  await expect(page.locator('.feed-state')).toContainText('OFFLINE');
  await expect(page.locator('[data-freshness="CACHED"]')).toHaveCount(4);
  const fresh = batch(1, 'boot-b');
  fresh.instruments.forEach(q => { q.lastUpdated = new Date(timestamp + 330000).toISOString(); });
  fresh.serverTime = fresh.instruments[0]!.lastUpdated;
  fresh.instruments[0]!.currentPrice = 25999;
  await page.evaluate(f => window.fixture.reset(f), fresh);
  await network(page, true);
  await expect(page.locator('.price').first()).toHaveText('25,999.00');
  await expect(page.locator('.feed-state')).toHaveText('LIVE');
  expect(await page.evaluate(() => window.fixture.stats)).toMatchObject({ peak: 1, history: 2, snapshots: 2 });
  await page.reload();
  await page.getByRole('button', { name: 'Simulator controls' }).click();
  await network(page, false);
  await page.getByLabel('Data mode').selectOption('LIVE');
  await expect(page.locator('[data-freshness="CACHED"]')).toHaveCount(4);
  await expect(page.locator('.price').first()).toHaveText('25,842.30');
  page.once('dialog',d=>d.dismiss());
  await page.getByText('Clear cached market data').click();
  await expect(page.locator('.price').first()).toHaveText('25,842.30');
  page.once('dialog',d=>d.accept());
  await page.getByText('Clear cached market data').click();
  await expect(page.locator('.price').first()).toHaveText('—');
});

test('provider auth loss, partial commodity and delayed quotes are never green LIVE', async ({ page }) => {
  await start(page);
  const unavailable = batch(11);
  unavailable.providerStatus = 'AUTH_REQUIRED';
  unavailable.instruments.forEach(q => { q.currentPrice = null; q.dataStatus = 'UNAVAILABLE'; });
  await send(page, unavailable);
  await expect(page.locator('.feed-state')).toHaveText('STALE');
  await expect(page.locator('.price').first()).toHaveText('25,842.30');
  const partial = batch(12);
  Object.assign(partial.instruments[2]!, { currentPrice: null, dataStatus: 'UNAVAILABLE', contract: null });
  await send(page, partial);
  await expect(page.locator('.feed-state')).toHaveText('PARTIAL');
  await expect(page.locator('.price').nth(2)).toHaveText('—');
  const delayed = batch(13);
  delayed.instruments[0]!.dataStatus = 'DELAYED';
  await send(page, delayed);
  await expect(page.locator('.feed-state')).toHaveText('DELAYED');
});

test('contract rollover and session changes clear incompatible history', async ({ page }) => {
  await start(page);
  const next = batch(11);
  const gold = next.instruments[2]!;
  gold.contract!.instrumentKey = 'MCX_FO|8888';
  gold.contract!.expiry = '2027-02-05';
  gold.currentPrice = 140000;
  await send(page, next);
  await expect(page.getByText(/MCX_FO\|8888/)).toBeVisible();
  await expect(page.locator('.price').nth(2)).toHaveText('₹1,40,000');
  expect(await page.evaluate(() => window.fixture.stats.history)).toBe(2);
  next.sequence++;
  next.serverTime = new Date(timestamp + 86400000).toISOString();
  next.instruments.forEach(q => { q.lastUpdated = next.serverTime; q.sessionDate = '2026-12-25'; });
  await send(page, next);
  await expect.poll(() => page.evaluate(() => window.fixture.stats.history)).toBe(3);
});

test('heartbeat timeout, automatic retry, simulator isolation and repeated mode changes', async ({ page }) => {
  await start(page);
  await page.clock.fastForward(26000);
  await expect(page.locator('.feed-state')).toContainText('RECONNECTING');
  await page.evaluate(f => window.fixture.reset(f), batch(37));
  await page.clock.fastForward(1300);
  await expect(page.locator('.feed-state')).toHaveText('LIVE');
  const toggle = page.getByRole('switch', { name: 'Network offline' });
  await toggle.check();
  await expect(page.locator('.feed-state')).toContainText('OFFLINE');
  await page.evaluate(f => window.fixture.reset(f), batch(12));
  await toggle.uncheck();
  await expect(page.locator('.feed-state')).toContainText('RECONNECTING');
  await send(page, batch(38));
  await expect(page.locator('.feed-state')).toHaveText('LIVE');
  await page.evaluate(f => window.fixture.reset(f), batch(38));
  for (let i = 0; i < 3; i++) {
    await page.getByLabel('Data mode').selectOption('MOCK');
    await expect(page.locator('.feed-state')).toHaveText('DEMO');
    await page.getByLabel('Data mode').selectOption('LIVE');
    await expect(page.locator('.feed-state')).toHaveText('LIVE');
  }
  expect(await page.evaluate(() => window.fixture.stats)).toMatchObject({ peak: 1, active: 1 });
});

test('a single device stream survives navigation, and private values expire',async({page})=>{
  await page.addInitScript(()=>localStorage.setItem('market-pulse-device.preferences',JSON.stringify({version:1,
    rows:[{id:'CLASSIC'},{id:'PORTFOLIO',on:true}]})));
  let requests=0;
  await page.route('**/device/portfolio',route=>{
    requests++;
    return route.fulfill({json:{validForMs:4000,summary:{equity:'123456',dayPnl:'50',dayPercent:'0.4'},history:[],allocation:{slices:[]},
      holdings:[{name:'Test holding',value:'500',investedValue:'400',unrealizedPnl:'100',dayPnl:'50'}]}});
  });
  await page.route('**/v1/market/**',route=>route.fulfill({status:503}));
  await start(page);
  await page.getByRole('button',{name:'Simulator controls'}).click();
  await page.keyboard.press('ArrowRight');
  await page.clock.runFor(500);
  await expect(page.getByText('View portfolio')).toBeVisible();
  expect(requests).toBe(0);
  await page.getByText('View portfolio').click();
  await expect(page.getByText('Test holding')).toBeVisible();
  await expect(page.locator('main')).not.toContainText('1,23,456');
  await page.clock.runFor(4100);
  await expect(page.getByText('Test holding')).toHaveCount(0);
  expect(await page.evaluate(()=>JSON.stringify(localStorage))).not.toContain('Test holding');
  for(let i=0;i<30;i++){
    await page.keyboard.press('ArrowRight');await page.clock.runFor(350);
    await expect(page.locator('main')).toHaveCount(1);
  }
  expect(await page.evaluate(()=>window.fixture.stats)).toMatchObject({peak:1,active:1,snapshots:1});
});

test('live adapter reads PCR, bars, contracts, spot pairs and deduplicated news',async({page})=>{
  await page.route('**/api/v1/market/**',route=>{
    const path=new URL(route.request().url()).pathname;
    const candle={start:timestamp-60000,open:25841,close:25842,high:25843,low:25839,volume:100};
    if(path.endsWith('/upstox'))return route.fulfill({json:{quotes:[{id:'bank-nifty',timestamp,value:55110,marketState:'OPEN',freshness:'LIVE'}]}});
    if(path.endsWith('/chain'))return route.fulfill({json:{expiry:'2026-12-29',pcr:{ratio:1.27,status:'COMPLETE'}}});
    if(path.endsWith('/summary'))return route.fulfill({json:{session:'2026-12-24',high:25990,low:25640}});
    if(path.endsWith('/contracts'))return route.fulfill({json:[{instrumentKey:'MCX_FO|23',product:'natural-gas',frontMonth:true,unit:'INR/MMBtu',expiry:'2026-12-30'}]});
    if(path.endsWith('/quotes'))return route.fulfill({json:{quotes:[{instrumentKey:'MCX_FO|23',value:354.45,expiry:'2026-12-30',marketState:'OPEN',timestamp}]}});
    if(path.endsWith('/quote'))return route.fulfill({json:{quoteCurrency:'INR',connected:true,freshnessMs:90000,
      quote:{priceTimestamp:new Date(timestamp),statisticsTimestamp:new Date(timestamp),lastPrice:500,change24h:3.47}}});
    if(path.endsWith('/candles'))return route.fulfill({json:{candles:[candle]}});
    return route.fulfill({status:503});
  });
  const article={title:'Headline fixture',source:'Wire',publishedAt:new Date(timestamp),impact:'HIGH'};
  await page.route('**/api/market-news/**',route=>route.fulfill({json:{articles:[article,article]}}));
  await start(page);
  await page.getByRole('button',{name:'Simulator controls'}).click();
  async function next(){
    await page.keyboard.press('ArrowRight');
    await page.clock.runFor(650);
  }
  await next();await next();
  await expect(page.locator('.pcr').first()).toContainText('1.27');
  await expect(page.locator('.pcr').first()).toContainText('2026-12-29');
  await expect(page.locator('.small-market').first()).toContainText('55,110');
  await page.locator('.feature').click();await page.clock.runFor(600);
  await page.getByLabel('Chart mode').selectOption('Candlestick');
  await page.getByRole('button',{name:'15m'}).click();
  await expect(page.locator('.canvas')).toBeVisible();
  await page.keyboard.press('Escape');
  await next();
  await expect(page.locator('[data-instrument=natural-gas]')).toContainText('354.45');
  await expect(page.locator('[data-instrument=crude-oil]')).toContainText('Unavailable');
  await next();
  await expect(page.locator('.feature')).toContainText('+3.47%');
  await next();await next();
  await expect(page.getByText('Headline fixture')).toHaveCount(1);
  expect(await page.evaluate(()=>window.fixture.stats.peak)).toBe(1);
});
