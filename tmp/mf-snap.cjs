const { chromium } = require('../order-flow/node_modules/playwright');
(async()=>{
const browser=await chromium.launch({headless:true});
try{
const page=await browser.newPage({viewport:{width:2048,height:982},ignoreHTTPSErrors:true});
page.on('pageerror',err=>console.log(err.message));
await page.addInitScript(()=>localStorage.setItem('preferredTheme','light'));
await page.goto('https://localhost:5195/mutual-funds/119160',{waitUntil:'domcontentloaded'});
await page.waitForSelector('.mf-holdings-table',{timeout:15000});
const selectors=page.locator('.mf-filter-row select');
await selectors.nth(0).selectOption('equity-scheme-large-cap-fund');
await selectors.nth(1).selectOption('Direct');
await selectors.nth(2).selectOption('Growth');
await page.getByRole('button',{name:'NAV',exact:true}).click();
await page.getByRole('button',{name:'5Y'}).click();
await page.waitForTimeout(550);
for(const [width,height,theme] of [[2048,982,'light'],[2048,982,'dark'],[1440,900,'dark'],[1366,768,'light'],[1280,800,'light'],[1024,768,'light'],[390,844,'light'],[1920,1080,'dark'],[1920,1440,'light']]){
 await page.setViewportSize({width,height});
 if(await page.evaluate(()=>document.documentElement.dataset.theme)!==theme)await page.getByRole('switch',{name:/theme/i}).first().click({timeout:1000}).catch(()=>page.evaluate(t=>document.documentElement.dataset.theme=t,theme));
 await page.waitForTimeout(550);
 console.log(width,height,await page.evaluate(()=>[document.documentElement.scrollWidth,document.documentElement.scrollHeight,...['.mf-columns','.mf-result-list','.mf-list','.mf-detail-top','.mf-holdings','.mf-risk','.mf-source'].map(s=>{const a=document.querySelector(s); return [a.offsetWidth,a.clientHeight,a.scrollHeight].join('x')}),document.querySelectorAll('.mf-list tbody tr').length].join(' ')));
 await page.screenshot({path:'verification/mf-'+width+'-'+height+'-'+theme+'.png',fullPage:true});
 if(width===1440){
 await page.locator('[aria-label="Expand holdings"]').click();
 await page.locator('dialog input').fill('bank');
 console.log('matches',await page.locator('dialog tbody tr').count());
 await page.screenshot({path:'verification/mf-dialog.png'});
 await page.locator('[aria-label="Close holdings"]').click();
 }
 if(width===390){
 await page.locator('.mf-picker-toggle').click();
 await page.waitForTimeout(300);
 console.log('mobile picker',await page.locator('.mf-result-list').evaluate(n=>[n.clientHeight,n.scrollHeight]));
 await page.locator('.mf-picker-toggle').click();
 await page.locator('[aria-label="Expand holdings"]').click();
 await page.screenshot({path:'verification/mf-mobile-dialog.png'});
 await page.keyboard.press('Escape');
 await page.locator('dialog').waitFor({state:'detached',timeout:1200});
 }
}
}finally{await browser.close()}
})().catch(e=>{console.log(e);process.exitCode=1})
