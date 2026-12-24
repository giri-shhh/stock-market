import {chromium} from '../order-flow/node_modules/playwright/index.mjs';
import {preview} from '../order-flow/node_modules/vite/dist/node/index.js';
const server = await preview({preview: {host:'127.0.0.1',port:42671,strictPort:true}});
const browser = await chromium.launch();
try {
const pdf = {id:'abcd', type:'RHP', version:2, totalPages:360, available:true,viewUrl:'/view',downloadUrl:'/download'};
const sections = ['OUR_BUSINESS','RISK_FACTORS','OBJECTS_OF_OFFER','BASIS_FOR_OFFER_PRICE','INDUSTRY_OVERVIEW','FINANCIAL_INFORMATION','PROMOTERS','OUTSTANDING_LITIGATION'].map((name,i)=>({
 id:'s'+i,sectionType:name,title:name.replaceAll('_',' '),startPage:10+i*35,endPage:44+i*35,tableCount:i,children:[]
}));
const run = {id:'run',status:'COMPLETED',detectedSections:8,detectedTables:28,qualityScore:92,ocrRequired:0,failedPages:0,warnings:[]};
for(const theme of ['dark','light']){
const page = await browser.newPage({viewport:{width:1440,height:900}});
page.on('pageerror',console.error);
await page.addInitScript(t=>localStorage.setItem('preferredTheme',t),theme);
await page.route('**/*',route=>{
 const url=new URL(route.request().url());
 if(url.hostname!=='127.0.0.1') return route.abort();
 const path=url.pathname;
 if(!path.startsWith('/api/')) return route.continue();
 let json=path.endsWith('/documents')?[pdf]:path.endsWith('/extraction')?{companyName:'Example Industries Limited',status:run.status,enabled:true,latest:run,active:run}:path.endsWith('/sections')?sections:path.includes('/sections/')?{status:'EXTRACTED',pageNumber:10,text:'OUR BUSINESS\n\nSample document for interface testing.',tables:[]}:null;
 return json?route.fulfill({json}):route.fulfill({status:404});
});
await page.goto('http://127.0.0.1:42671/ipos/acme/documents/abcd/explore');
await page.getByText('Business overview',{exact:true}).waitFor({timeout:5000});
await page.screenshot({path:'../verification/explorer-'+theme+'.png'});
await page.getByText('Business overview',{exact:true}).click();
await page.getByText('Source p. 10').waitFor();
await page.setViewportSize({width:390,height:840});
console.log(theme,await page.evaluate(()=>[document.documentElement.scrollWidth,innerWidth]));
await page.close();
}
} finally {await browser.close();server.httpServer.close();}
