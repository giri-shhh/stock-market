const {chromium}=require('../order-flow/node_modules/playwright');
const assert=require('node:assert/strict');
(async()=>{
 const browser=await chromium.launch();
 try {
 const p=await browser.newPage({ignoreHTTPSErrors:true,viewport:{width:1920,height:1080}});
 p.setDefaultTimeout(16000);
 await p.addInitScript(()=>localStorage.setItem('preferredTheme','dark'));
 await p.goto('https://localhost:5195/screener',{waitUntil:'domcontentloaded'});
 await p.locator('.sc-overlay').waitFor();
 const labels=['P/E Ratio','P/B Ratio','Revenue Growth YoY %','ROCE %','ROE %'];
 for(const item of labels) {
   const slider=p.getByRole('slider',{name:item+' lower bound',exact:true});
   await slider.waitFor();
   assert(await slider.isEnabled());
   console.log('slider',item,'enabled');
 }
 await p.waitForTimeout(1100);
 console.log('axes', await p.locator('.sc-tools select').evaluateAll(xs=>xs.map(x=>x.value)));
 await p.screenshot({path:'tmp/screener-restored.png'});
 const set=async(name,val)=>{
   const el=p.getByLabel(name,{exact:true});await el.fill(val);await el.press('Enter');
 };
 const response=p.waitForResponse(r=>r.url().endsWith('/screener/search') && r.request().postDataJSON().filters.length===3);
 await set('P/E Ratio maximum','100');
 await set('Revenue Growth YoY % minimum','0');
 await set('ROCE % minimum','5');
 const data=await (await response).json();
 assert(data.total>0);
 assert(data.rows.every(r=> r.pe<=100 && r.revenue>=0 && r.roce>=5));
 console.log('matches',data.total);
 await p.waitForTimeout(1200);
 console.log('legend',await p.locator('.sc-legend').innerText());
 await p.screenshot({path:'tmp/screener-fundamental-filters.png'});
 await p.getByRole('button',{name:'Reset All',exact:true}).click();
 await p.getByText('3,256 stocks',{exact:true}).waitFor();
 console.log('Reset OK');
 }finally{await browser.close()}
})()
