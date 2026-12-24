const {spawn} = require('node:child_process');
const server=spawn(process.execPath,['server/index.mjs'],{cwd:'order-flow',windowsHide:true,env:{...process.env, HOST:'127.0.0.1', PORT:'19788',MF_PROVIDER:'demo',MF_DATA_DIR:'../tmp/sc-node-demo'}});
server.stderr.on('data',b=>console.log(b.toString().slice(0,160)));
const stop=setTimeout(()=>server.kill(),25000);
server.stdout.once('data',async()=>{
try {
const base='http://127.0.0.1:19788/api/v1/screener/';
for (const endpoint of ['search','export','visualization','metrics','universes','saved']) {
 const init=['search','export','visualization'].includes(endpoint)?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({universe:'nifty-50',filters:[{metric:'price',operator:'GT',value:100}]})}:{};
 const r=await fetch(base+endpoint,init);const body=await r.text();
 console.log(endpoint,r.status,r.headers.get('content-type'),body.length,body.slice(0,40));
}
}finally {clearTimeout(stop);server.kill();}
});
