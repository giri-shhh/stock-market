import {useEffect,useState} from 'react';
import {LockKeyhole} from 'lucide-react';
import {config} from '../config';
import {prefs} from '../core/preferences';
import {nav,update} from '../core/navigation';
import {useDeviceStore} from '../stores/deviceStore';
import {useMarketStore} from '../stores/marketStore';
import {endpoint} from '../market/DeviceMarketApiClient';
import {read} from '../market/services';
import {SparklineChart} from '../market/SparklineChart';
import {formatPercent,direction} from '../market/quotes';
import {Unlock} from '../market/MarketPanel';
type Amount=string|null;
type View={validForMs:number;summary:{equity:Amount;dayPnl:Amount;dayPercent:Amount;demo:boolean;stale:boolean;equityPartial:boolean;dayPartial:boolean};
  holdings:{name:string;value:Amount;investedValue:Amount;unrealizedPnl:Amount;dayPnl:Amount}[];
  history:{equity:Amount;partial:boolean}[];allocation:{slices:{asset:string;percent:Amount}[]}};
const n=(v:Amount)=>v==null?NaN:Number(v);
function Holdings({data,lock}:{data:View;lock:()=>void}){
  const {hide,percentOnly}=prefs();
  const {summary:s,holdings,history,allocation}=data;
  const amount=(value:number)=>percentOnly?'':hide?'••••••':Number.isFinite(value)?'₹'+value.toLocaleString('en-IN',{maximumFractionDigits:2}):'—';
  const total=(key:'investedValue'|'unrealizedPnl')=>holdings.length?holdings.reduce((sum,h)=>sum+n(h[key]),0):NaN;
  const movers=holdings.map(h=>({name:h.name,percent:n(h.dayPnl)*100/(n(h.value)-n(h.dayPnl))})).filter(h=>Number.isFinite(h.percent)).sort((a,b)=>b.percent-a.percent);
  const prices=history.filter(h=>!h.partial&&Number.isFinite(n(h.equity))).map(h=>n(h.equity));
  return <main className="split portfolio"><section>
    <div className="between"><h1>Portfolio {s.demo?'· DEMO':''}</h1><button onClick={lock}>Lock</button></div>
    <small>{s.stale?'Stale · ':''}{s.equityPartial||s.dayPartial?'Partial coverage · ':''}Today</small>
    <strong>{percentOnly?formatPercent(n(s.dayPercent)):amount(n(s.equity))}</strong>
    <p className={direction(n(s.dayPnl))}>{amount(n(s.dayPnl))} {formatPercent(n(s.dayPercent))}</p>
    {!percentOnly&&<p>Invested　{amount(total('investedValue'))}</p>}
    <p>Unrealized　{amount(total('unrealizedPnl'))} {formatPercent(total('unrealizedPnl')*100/total('investedValue'))}</p>
    {prices.length>1&&<SparklineChart prices={prices} percent={prices.at(-1)!-prices[0]!}/>}
  </section><aside>{['Gainers','Losers'].map((label,i)=>{
    const group=i?movers.filter(m=>m.percent<0).reverse():movers.filter(m=>m.percent>0);
    return <div key={label}><small>{label}</small>{group.length===0?'—':group.slice(0,3).map((m,j)=><p className="between" key={j}><span>{m.name}</span><span className={direction(m.percent)}>{formatPercent(m.percent)}</span></p>)}</div>
  })}<small>{allocation.slices.slice(0,4).map(x=>x.asset+' '+x.percent+'%').join(' · ')}</small></aside></main>
}
export default function Portfolio(){
  const {private:privacy,autoHide,idle}=prefs();
  const last=nav(s=>s.last),hidden=nav(s=>s.hidden||!!s.overlay);
  const live=useMarketStore(s=>s.live),mode=useMarketStore(s=>s.mode),backend=useMarketStore(s=>s.health.backend);
  const offline=useDeviceStore(s=>s.offline);
  const [open,reveal]=useState(!privacy);
  const [data,save]=useState<View>();
  const [error,fail]=useState(false);
  const active=open&&!hidden&&!offline&&mode==='LIVE'&&backend==='CONNECTED';
  useEffect(()=>{
    if(!active){save(undefined);return}
    const c=new AbortController();
    let timer:number,expiry:number;
    async function load(){
      const start=Date.now();
      try{
        const view=await read<View>(config.base+'/portfolio',c.signal);
        if(c.signal.aborted)return;
        const ttl=view.validForMs-(Date.now()-start);
        if(!(ttl>0)||!view.summary||!Array.isArray(view.holdings))throw Error();
        save(view);fail(false);
        window.clearTimeout(expiry);
        expiry=window.setTimeout(()=>{save(undefined);reveal(false);c.abort()},ttl);
        timer=window.setTimeout(load,15000);
      }catch{if(!c.signal.aborted){save(undefined);fail(true)}}
    }
    void load();
    return ()=>{c.abort();window.clearTimeout(timer);window.clearTimeout(expiry)};
  },[active]);
  useEffect(()=>{
    if(!autoHide||!open)return;
    const timer=window.setTimeout(()=>reveal(false),idle*1000);
    return ()=>window.clearTimeout(timer);
  },[open,autoHide,idle,last]);
  async function lock(){
    reveal(false);save(undefined);
    await fetch(endpoint(config.base+'/lock'),{method:'POST',redirect:'error'}).catch(()=>undefined);
    await live?.refresh();
  }
  if(active&&data)return <Holdings data={data} lock={lock}/>;
  return <main className="notice"><LockKeyhole size="4cqw" strokeWidth={1.3}/><h1>Private portfolio</h1>
    {mode!=='LIVE'||offline?<p>Connect to Market Pulse in Live mode to view your holdings.</p>:backend==='LOCKED'?<Unlock/>:backend!=='CONNECTED'?<p>Waiting for an authenticated connection</p>:!open?
    <button onClick={()=>reveal(true)}>View portfolio</button>:error?<button onClick={()=>update(s=>({nonce:s.nonce+1}))}>Portfolio unavailable · Retry</button>:<p>Checking session…</p>}
  </main>
}
