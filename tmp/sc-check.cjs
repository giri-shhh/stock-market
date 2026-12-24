const {chromium}=require('../order-flow/node_modules/playwright');
(async()=>{
const browser=await chromium.launch({args:['--enable-unsafe-swiftshader']});
try {
 const page=await browser.newPage({ignoreHTTPSErrors:true,viewport:{width:1920,height:1080}});
 page.on('console',e=>{if(e.type()==='error') console.log(e.text().slice(0,400))});
 page.on('pageerror', e=>console.log('ERROR',e.message));
 page.setDefaultTimeout(15000);
 await page.addInitScript(()=>localStorage.setItem('preferredTheme','dark'));
 await page.goto('https://localhost:5198/screener',{waitUntil:'domcontentloaded'});
 await page.locator('.sc-row[aria-selected]').first().waitFor();
 await page.waitForTimeout(1500);console.log(await page.locator('.sc-chips').allTextContents(),await page.locator('.sc-toolbar').innerText());
 await page.screenshot({path:'tmp/screener-default.png'});
 await page.locator('.sc-tools select').nth(2).selectOption('changePct');
 await page.locator('.sc-tools select').nth(0).selectOption('rsi');
 await page.getByRole('button',{name:'Plot settings'}).click();
 await page.getByLabel('Clip outer 2% per tail').check();
 await page.getByText('Done',{exact:true}).click();
 await page.waitForTimeout(1700);
 console.log('filters',await page.locator('.sc-legend').innerText());
 await page.screenshot({path:'tmp/screener-dark.png'});
 await page.evaluate(async()=>{const {applyTheme}=await import('/src/lib/applyTheme.ts');applyTheme('light')});
 await page.waitForTimeout(700);
 await page.screenshot({path:'tmp/screener-light.png'});
 const bounds=await page.locator('.sc-scene').boundingBox();
 for (let i = 0; i < 20 && !await page.locator('.sc-tip').count(); i++) {
   await page.mouse.move(bounds.x + bounds.width * .4 + i*10, bounds.y + bounds.height*.47);
   await page.waitForTimeout(60);
 }
 const tooltip = page.locator('.sc-tip strong');
 if (await tooltip.count()) {
   console.log('Hovered', await tooltip.innerText()); await page.mouse.down(); await page.mouse.up();
   await page.waitForTimeout(300);console.log('selected',await page.locator('.sc-row[aria-selected=true] a').allTextContents(),await page.locator('.sc-identity strong').first().innerText());
 }
 await page.setViewportSize({width:2560,height:1440});
 await page.waitForTimeout(500);
 console.log('2560',await page.locator('.sc-work').boundingBox());
 await page.getByRole('button',{name:'Table',exact:true}).click();
 console.log('table',await page.locator('.sc-scroll').boundingBox());
 await page.getByRole('searchbox',{name:'Search',exact:true}).fill('TCS');
 await page.waitForTimeout(1200);
 console.log('results',await page.locator('.sc-row').count());
 await page.getByRole('searchbox',{name:'Search',exact:true}).fill('');
 const field = page.getByLabel('P/E Ratio maximum');
 await field.fill('20');await field.press('Enter');
 await page.waitForTimeout(1000);
 console.log('after filter',await page.locator('.sc-chips').innerText(), await page.locator('.sc-results header').innerText());
 const file=page.waitForEvent('download');
 await page.getByRole('button',{name:'Export',exact:true}).click(); console.log('CSV',(await file).suggestedFilename());
 await page.getByRole('button',{name:'3D View'}).click();
 await page.locator('.sc-overlay').waitFor();
 await page.setViewportSize({width:390,height:844});await page.waitForTimeout(700);
 await page.screenshot({path:'tmp/screener-mobile.png'});
 console.log('mobile width', await page.evaluate(()=>document.body.scrollWidth));
 await page.locator('.sc-toolbar button[aria-pressed]').filter({hasText:'Filters'}).click();
 console.log('drawer',await page.locator('.sc-filters').boundingBox());
}finally{await browser.close()}
})()
