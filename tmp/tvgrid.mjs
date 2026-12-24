import {chromium} from '../order-flow/node_modules/playwright/index.mjs';
const browser=await chromium.launch();
const page=await browser.newPage({viewport:{width:2048,height:940}});
await page.route('http://localhost/**',async route=>{
 const {pathname,search}=new URL(route.request().url());
 if(pathname.startsWith('/api/youtube/')) return route.fulfill({response:await route.fetch({url:'http://localhost:8080'+pathname+search})});
 if(pathname.startsWith('/api/')) return route.fulfill({json:[]});
 return route.fulfill({path:'dist'+(pathname==='/market-tv'?'/index.html':pathname)});
});
await page.goto('http://localhost/market-tv',{waitUntil:'domcontentloaded'});
await page.waitForSelector('.tv-grid .tv-card',{timeout:8000});
for(const w of [2048,1920,1440,1280,820,390,320]){
 await page.setViewportSize({width:w,height:900});
 console.log(w,await page.evaluate(()=>[getComputedStyle(document.querySelector('.tv-page')).container, getComputedStyle(document.querySelector('.tv-grid')).gridTemplateColumns, document.documentElement.scrollWidth]));
 if([1440,390,1920].includes(w)&&process.env.SAVE){
 await page.waitForTimeout(1200);
 for(const t of ['light','dark']){
 await page.evaluate(t=>document.documentElement.dataset.theme=t,t);
 await page.screenshot({path:'../verification/market-tv-grid-'+w+'-'+t+'.png'});
 }
 }
}
await browser.close();

