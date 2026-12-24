const {chromium}=require('../order-flow/node_modules/playwright');
const assert=require('node:assert/strict');
(async()=>{
 const browser=await chromium.launch();
 try {
 const p=await browser.newPage({ignoreHTTPSErrors:true,viewport:{width:1600,height:850}});
 p.setDefaultTimeout(18000);
 await p.addInitScript(()=>{localStorage.setItem('preferredTheme','dark'); if(!localStorage.getItem('mp.screener.mode'))localStorage.setItem('mp.screener.mode','table')});
 await p.route('**/src/features/screener/StockScatter3D.tsx*',r=>r.fulfill({status:504,body:'Outdated Optimize Dep'}),{times:1});
 await p.goto('https://localhost:5195/screener',{waitUntil:'domcontentloaded'});
 await p.getByRole('button',{name:'3D View',exact:true}).click();
 await p.getByRole('button',{name:'Reload 3D View'}).waitFor();
 console.log('failure',await p.locator('.sc-chips').allTextContents());
 await p.getByRole('button',{name:'Reload 3D View'}).click();
 await p.locator('.sc-overlay').waitFor();
 await p.locator('.sc-row[aria-selected]').first().waitFor();
 await p.waitForTimeout(1200);
 console.log('retry',await p.locator('.sc-legend').innerText());
 await p.screenshot({path:'tmp/screener-5195.png'});
 for(let i=0;i<3;i++){
 await p.getByRole('button',{name:'Table',exact:true}).click();
 await p.getByRole('button',{name:'3D View',exact:true}).click();
 await p.locator('.sc-overlay').waitFor();
 }
 await p.waitForTimeout(1300);
 assert.equal(await p.locator('.sc-scene canvas').count(),2);
 assert.equal(await p.locator('.sc-chips').count(),0);
 console.log('three switches passed');
 }finally{await browser.close()}
})()
