import {expect,test,type Page} from '@playwright/test';

const key='market-pulse-device.preferences';
const screen=(page:Page,id:string)=>expect(page.locator('.viewport')).toHaveAttribute('data-active',id);
async function swipe(page:Page,x:number,y:number,dx:number,dy=0){
  await page.mouse.move(x,y);await page.mouse.down();await page.mouse.move(x+dx,y+dy,{steps:5});await page.mouse.up();
}
test.use({viewport:{width:1920,height:720}});

test.beforeEach(async({page})=>page.emulateMedia({reducedMotion:'reduce'}));
test('swipe cycle, launcher, chart pan, return and night restoration',async({page})=>{
  await page.goto('/');
  await screen(page,'CLASSIC');
  for(const id of ['DIGITAL','TRADER','COMMODITIES','CRYPTO','CHART','NEWS','WORLD_CLOCK','MINIMAL','CLASSIC']){
    await swipe(page,1240,55,-220);await screen(page,id);
    await expect(page.locator('main')).toBeVisible();
    await page.waitForTimeout(210);
  }
  await swipe(page,650,700,0,-200);
  await page.locator('[data-tile]').filter({hasText:'Trader'}).click();
  await screen(page,'TRADER');
  await page.locator('.small-market').first().click();
  await screen(page,'CHART');
  await expect(page.locator('.full-chart h1')).toHaveText('BANK NIFTY');
  await swipe(page,900,400,-290);await screen(page,'CHART');
  await page.keyboard.press('Escape');await screen(page,'TRADER');
  await page.keyboard.press('n');await screen(page,'NIGHT');
  await page.keyboard.press('n');await screen(page,'TRADER');
});

test('edge settings, face persistence, ordering, long press and reset',async({page})=>{
  await page.goto('/');
  await screen(page,'CLASSIC');
  await swipe(page,560,24,0,230);
  await page.getByLabel('Clock face').selectOption('Swiss');
  await page.reload();
  await expect(page.locator('.clock')).toHaveAttribute('data-face','Swiss');
  await page.locator('[data-instrument=gold] h2').hover();await page.mouse.down();await page.waitForTimeout(680);await page.mouse.up();
  await expect(page.locator('.selector button[aria-pressed=true]')).toContainText('GOLD');
  await page.getByRole('button',{name:'Screens',exact:true}).click();
  await page.getByLabel('Move up').nth(2).click();
  await page.keyboard.press('Escape');await page.keyboard.press('ArrowRight');await screen(page,'TRADER');
  await page.keyboard.press('q');await page.getByText('All settings').click();
  await page.getByRole('button',{name:'System'}).click();await page.getByText('Reset preferences').click();
  await page.getByText('Confirm').click();
  await expect(page.locator('.clock')).toHaveAttribute('data-face','Classic');
  await page.keyboard.press('ArrowRight');await screen(page,'DIGITAL');
});

test('rotation respects durations and stays paused on interactive charts',async({page})=>{
  await page.clock.install();await page.addInitScript(key=>localStorage.setItem(key,JSON.stringify({version:1,rotate:true,idle:10,rows:[{id:'CLASSIC',duration:10}]})),key);
  await page.goto('/');await screen(page,'CLASSIC');
  await page.clock.runFor(9000);await screen(page,'CLASSIC');
  await page.clock.runFor(1200);await screen(page,'DIGITAL');
  await page.locator('.market-row h2').first().click();
  await expect(page.locator('.canvas')).toBeVisible();await swipe(page,1000,300,200);
  await page.clock.runFor(45000);await screen(page,'CHART');
});
test('offline clock faces remain available and unsupported capabilities recover',async({page,context})=>{
  await page.goto('/simulator');await screen(page,'CLASSIC');
  await page.getByRole('button',{name:'Simulator controls'}).click();
  await page.getByRole('combobox',{name:'Unavailable'}).selectOption('DIGITAL');
  await page.getByRole('button',{name:'Simulator controls'}).click();
  await page.getByLabel('Rotary knob').click();await screen(page,'TRADER');
  await page.getByLabel('Rotary knob').dblclick();await screen(page,'CLASSIC');
  await context.setOffline(true);
  await page.keyboard.press('ArrowLeft');await screen(page,'MINIMAL');await expect(page.locator('.readout')).toBeVisible();
  await page.keyboard.press('n');await expect(page.locator('.night')).toBeVisible();
  await page.keyboard.press('Home');await screen(page,'CLASSIC');
});
