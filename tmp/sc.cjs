const {chromium}=require('../order-flow/node_modules/playwright');
(async()=>{
const browser=await chromium.launch({args:['--enable-unsafe-swiftshader','--ignore-gpu-blocklist']});
try {
const p=await browser.newPage({ignoreHTTPSErrors:true, viewport:{width:1920,height:1080}});
p.on('pageerror',e=>console.log('ERR',e.message.slice(0,300)));
p.on('console',e=>{if(e.type()==='error'||e.type()==='warning') console.log(e.text().slice(0,210))});
p.on('response',r=>{if(r.status()>=400)console.log(r.url().slice(0,100),r.status())});
await p.addInitScript(()=>localStorage.setItem('preferredTheme','dark'));
await p.goto('https://localhost:5198/screener',{waitUntil:'domcontentloaded'});
await p.locator('.sc-row[aria-selected]').first().waitFor({timeout:24000});
await p.waitForTimeout(1800);
console.log((await p.locator('body').innerText()).slice(0,650));
await p.screenshot({path:'tmp/sc.png'});
if(await p.locator('.sc-row[aria-selected]').count()){
await p.locator('.sc-row[aria-selected]').nth(1).click({position:{x:260,y:16}});
console.log(await p.locator('.sc-identity').innerText());
await p.locator('.sc-tools select').nth(2).selectOption("changePct");
await p.locator('.sc-tools select').nth(0).selectOption("roe");
await p.waitForTimeout(1500);
await p.screenshot({path:'tmp/sc-alt.png'});
await p.evaluate(async()=>{const {applyTheme}=await import('/src/lib/applyTheme.ts');applyTheme('light')});
await p.waitForTimeout(1000);
await p.screenshot({path:'tmp/sc-light.png'});
await p.setViewportSize({width:390,height:844});
await p.waitForTimeout(600);await p.screenshot({path:'tmp/sc-mobile.png'});
}
}finally{await browser.close()}
})()
