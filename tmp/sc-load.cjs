const {chromium}=require('../order-flow/node_modules/playwright');
(async()=>{
const browser=await chromium.launch({args:['--enable-unsafe-swiftshader']});
try{
const p=await browser.newPage({ignoreHTTPSErrors:true,viewport:{width:1920,height:1080}});
const rows=Array.from({length:5000},(_,i)=>({id:'test-'+i, symbol:'TEST'+i,company:'Test fixture '+i,exchange:'NSE',pe:i%89,roce:i%67,revenue:i%29,marketCap:1+i%1000,changePct:2-i%5}));
const ranges={pe:{min:0,max:88},roce:{min:0,max:66},revenue:{min:0,max:28},marketCap:{min:1,max:1000},changePct:{min:-2,max:2}};
p.on('pageerror',e=>console.log('ERROR',e.message));p.setDefaultTimeout(12000);
await p.route('**/api/v1/screener/search',r=>r.fulfill({json:{rows,total:5000,ranges}}));
await p.goto('https://localhost:5198/screener',{waitUntil:'domcontentloaded'});
await p.locator('.sc-overlay').waitFor();await p.waitForTimeout(1700);
console.log(await p.locator('.sc-results header small').first().innerText(),await p.locator('.sc-legend').innerText(),await p.locator('.sc-row').count(),'mounted');
await p.locator('.sc-scroll').evaluate(el=>el.scrollTop=el.scrollHeight); await p.getByText('TEST4999',{exact:true}).waitFor();
console.log('Last result reached');
await p.evaluate(()=>{const gl=document.querySelector('.sc-scene canvas').getContext('webgl2');gl.getExtension('WEBGL_lose_context').loseContext()});
await p.getByText('3D unavailable.',{exact:false}).waitFor();
console.log('WebGL loss switched to table', await p.locator('.sc-scene').count());
await p.getByRole('button',{name:'Table',exact:true}).click();
let three=0;p.on('request',r=>{if(r.url().includes('StockScatter3D')||r.url().includes('react-three')) three++});
await p.reload({waitUntil:'domcontentloaded'});await p.locator('.sc-row[aria-selected]').first().waitFor();
console.log('Table only reload, 3D requests',three);
}finally{await browser.close()}
})()
