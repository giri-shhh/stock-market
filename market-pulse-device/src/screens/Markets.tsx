import {useMarketStore} from '../stores/marketStore';
import {prefs,row} from '../core/preferences';
import {chart,dispatch,update} from '../core/navigation';
import {empty} from '../market/catalog';
import {apiRoot,useResource} from '../market/services';
import {SparklineChart} from '../market/SparklineChart';
import {formatPrice,formatPercent,direction} from '../market/quotes';
import type {MarketInstrument} from '../market/types';
import {Time} from './Clocks';

export function useQuote(id:string){
  return useMarketStore(s=>s.instruments[id])??empty(id);
}
export function Change({q}:{q:MarketInstrument}){
  return <span className={direction(q.changePercent??0)}>{q.change!=null&&<>{q.change>0?'+':''}{q.change.toFixed(q.decimalPlaces)} · </>}{formatPercent(q.changePercent)}</span>
}
function Trend({q,reference=false}:{q:MarketInstrument;reference?:boolean}){
  if(q.historicalPrices.length<2)return <small>{q.currentPrice==null?'Unavailable':'History unavailable'}</small>;
  return <SparklineChart prices={q.historicalPrices} percent={q.changePercent??0} reference={reference?q.previousClose:null}/>
}
function Small({id}:{id:string}){
  const q=useQuote(id);
  return <button data-market="" onClick={()=>chart(id)} className="small-market">
    <div>{q.displayName}<small>{q.exchange==='CoinDCX'?q.currency+' · 24H':q.exchange} {q.dataStatus==='STALE'?'STALE':q.dataStatus==='CACHED'?'CACHED':''}</small></div>
    <div>{formatPrice(q)}<small className={direction(q.changePercent??0)}>{formatPercent(q.changePercent)}</small></div>
    <Trend q={q}/>
  </button>
}
function Feature({id,crypto=false}:{id:string;crypto?:boolean}){
  const q=useQuote(id);
  const demo=useMarketStore(s=>s.mode==='MOCK');
  const {data}=useResource<{high:number;low:number;session:string}>(crypto?'':apiRoot+'upstox/indices/nifty-50/summary');
  const range=demo&&q.historicalPrices.length?{high:Math.max(...q.historicalPrices),low:Math.min(...q.historicalPrices)}
    :crypto?q:data?.session===q.sessionDate?data:undefined;
  return <button className="feature" data-market="" onClick={()=>chart(id)}>
    <div className="between"><h1>{q.displayName} {crypto&&'/ '+q.currency}</h1><Time/></div>
    <div className="hero-value">{formatPrice(q)}</div>
    <div className="between"><Change q={q}/><small>{crypto?'24H · 24/7':q.marketStatus} {q.dataStatus!=='FRESH'&&q.dataStatus}</small></div>
    <div className="plot"><Trend q={q} reference={!crypto}/></div>
    <footer className="between"><span>Low　{range?.low?.toLocaleString('en-IN',{maximumFractionDigits:q.decimalPlaces})??'—'}</span>
    {!crypto&&<span>Prev　{q.previousClose?.toLocaleString('en-IN',{maximumFractionDigits:q.decimalPlaces})??'—'}</span>}
    <span>High　{range?.high?.toLocaleString('en-IN',{maximumFractionDigits:q.decimalPlaces})??'—'}</span></footer>
  </button>
}
function PCR({bank=false}){
  const demo=useMarketStore(s=>s.mode==='MOCK');
  const {data,loading}=useResource<{expiry:string;stale:boolean;pcr:{ratio:number|null;status:string}}>(
    apiRoot+'upstox/indices/'+(bank?'bank-nifty':'nifty-50')+'/chain',30000);
  const value=demo?bank?0.94:1.12:data?.pcr?.ratio;
  return <div className="between pcr"><div>{bank?'Bank Nifty':'Nifty'} PCR
    <small>Open interest · {demo?'29 Dec 2026':data?.expiry??'No expiry'} {data?.stale?'· Stale':data?.pcr?.status==='PARTIAL'?'· Partial':''}</small></div>
    {value?.toFixed(2)??<small>{loading?'Loading…':'Unavailable'}</small>}</div>
}
export function Trader(){
  return <main className="split"><Feature id="nifty"/><aside className="rail">
    <Small id="bank-nifty"/><Small id="sensex"/><Small id="india-vix"/><PCR/><PCR bank/>
  </aside></main>
}
export function Crypto(){
  const ids=prefs(p=>row(p,'CRYPTO').slots);
  return <main className="split"><Feature id={ids[0]!} crypto/><aside className="rail">{ids.slice(1).map(id=><Small key={id} id={id}/>)}</aside></main>
}
function Commodity({id}:{id:string}){
  const q=useQuote(id);
  const stale=q.dataStatus&&q.dataStatus!=='FRESH';
  return <button data-market="" data-instrument={id} onClick={()=>chart(id)}>
    <div className="between"><h2>{q.displayName}</h2><small>{q.exchange}　{q.contract?.expiry}</small></div>
    <div className="between"><div><strong>{formatPrice(q)}</strong>
      <small>{q.contract?.quoteUnit??(q.unit?q.currency+' / '+q.unit:'')}</small></div><div className="mini"><Trend q={q}/></div></div>
    <div className="between"><Change q={q}/><small>{q.marketStatus} {stale&&q.dataStatus} {stale&&!!q.lastUpdated&&new Date(q.lastUpdated).toLocaleTimeString()}</small></div>
  </button>
}
export function Commodities(){
  return <main className="commodities">{prefs(p=>row(p,'COMMODITIES').slots).map(id=><Commodity id={id} key={id}/>)}</main>
}
export function Notice({title,detail}:{title:string;detail:string}){
  return <div className="notice"><h1>{title}</h1><p>{detail}</p><div className="actions">
    <button onClick={()=>dispatch('back')}>Back</button><button onClick={()=>update(s=>({nonce:s.nonce+1}))}>Retry</button>
    <button onClick={()=>dispatch('home')}>Home</button><button onClick={()=>dispatch('settings')}>Settings</button></div></div>
}
