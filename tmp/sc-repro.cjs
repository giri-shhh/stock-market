const {chromium}=require('../order-flow/node_modules/playwright');
(async()=>{
 const browser=await chromium.launch();
 try {
 for(const port of [5195,5198,8787]) {
 const p=await browser.newPage({ignoreHTTPSErrors:true, viewport:{width:1600,height:818},deviceScaleFactor:1.25});
 p.on('pageerror',e=>console.log(port,'error',e.message.slice(0,250)));
 p.on('console',e=>{if(e.type()==='error')console.log(port,e.text().slice(0,350))});
 p.on('response',r=>{if(r.status()>=400)console.log(port,r.url().slice(-110),r.status())});
 await p.addInitScript(()=>{localStorage.setItem('preferredTheme','dark');localStorage.setItem('mp.screener.mode','table')});
 await p.goto((port===8787?'http':'https')+'://localhost:'+port+'/screener',{waitUntil:'domcontentloaded'});
 await p.locator('.sc-switch button').last().click({timeout:10000});
 await p.waitForTimeout(2200);
 console.log(port,await p.locator('.sc-chips').allTextContents(),await p.locator('.sc-scene canvas').count());
 await p.close();
 }
 }finally{await browser.close()}
})()
