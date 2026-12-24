import {useEffect,useState} from 'react';
import {endpoint,SessionRequired} from './DeviceMarketApiClient';
import {useMarketStore} from '../stores/marketStore';
import {useDeviceStore} from '../stores/deviceStore';
import {nav} from '../core/navigation';

export const apiRoot='/api/v1/market/';
export async function read<T>(path:string,signal:AbortSignal):Promise<T>{
  const response=await fetch(endpoint(path),{cache:'no-store',redirect:'error',signal:AbortSignal.any([signal,AbortSignal.timeout(12000)])});
  if([401,403].includes(response.status))throw new SessionRequired();
  if(!response.ok||response.status===204)throw Error('Unavailable');
  return response.json();
}
export function useResource<T>(path:string,period=60000){
  const offline=useDeviceStore(s=>s.offline);
  const live=useMarketStore(s=>s.mode==='LIVE');
  const hidden=nav(s=>s.hidden);
  const [result,save]=useState<{path:string;data?:T}>();
  const active=!!path&&live&&!offline&&!hidden;
  useEffect(()=>{
    if(!active)return;
    const c=new AbortController();
    let timer:number;
    async function refresh(){
      const data=await read<T>(path,c.signal).catch(()=>undefined);
      if(c.signal.aborted)return;
      save({path,data});
      timer=window.setTimeout(refresh,period);
    }
    void refresh();
    return ()=>{c.abort();window.clearTimeout(timer)};
  },[path,period,active]);
  return {data:active&&result?.path===path?result.data:undefined,loading:active&&result?.path!==path};
}

export type Bar={start:number;open:number;high:number;low:number;close:number;volume?:number};
type RawBar=Omit<Bar,'start'>&{start?:string|number;openTime?:string;timestamp?:string};
export function bars(raw:RawBar[]|{candles:RawBar[]}){
  const list=Array.isArray(raw)?raw:raw?.candles;
  const valid=new Map<number,Bar>();
  for(const b of list??[]){
    const start=typeof b.start==='number'?b.start:Date.parse(b.openTime??b.start??b.timestamp??'');
    if(Number.isSafeInteger(start)&&start>0&&[b.open,b.close,b.low,b.high].every(n=>Number.isFinite(n)&&n>0)
      &&b.high>=Math.max(b.open,b.close)&&b.low<=Math.min(b.open,b.close))valid.set(start,{...b,start});
  }
  return [...valid.values()].sort((a,b)=>a.start-b.start).slice(-2000);
}
export const minutes:Record<string,number>={'1m':1,'5m':5,'15m':15,'30m':30,'1h':60,'1d':1440};
export function aggregate(input:Bar[],interval:string,mcx:boolean){
  if(interval==='1d'||interval==='1m')return input;
  const width=minutes[interval]!*60000;
  const origin=(mcx?210:225)*60000; // 09:00 MCX or 09:15 NSE in UTC minutes
  const output:Bar[]=[];
  for(const b of input){
    const start=Math.floor((b.start-origin)/width)*width+origin;
    const last=output.at(-1);
    if(last?.start===start){
      last.high=Math.max(last.high,b.high);last.low=Math.min(last.low,b.low);last.close=b.close;
      if(b.volume!=null)last.volume=(last.volume??0)+b.volume;
    }else output.push({...b,start});
  }
  return output;
}
export function historyPath(id:string,interval:string,key?:string,expiry?:string){
  const daily=interval==='1d';
  if(key&&expiry)return apiRoot+'upstox/mcx/history?'+new URLSearchParams({instrumentKey:key,expiry,range:daily?'daily':'minute'});
  if(id.startsWith('fx-'))return apiRoot+'forex/'+id.slice(3)+'/candles?interval='+interval.slice(-1).toUpperCase()+parseInt(interval);
  if(id==='brent')return apiRoot+'commodities/brent/candles?interval='+interval+'&range='+(daily?'3M':'5D');
  if(id.startsWith('us-'))return apiRoot+'watchlist/'+id.slice(3)+'/history?range='+(daily?'QUARTER':'DAY');
  if(/^[A-Z0-9]+$/.test(id))return apiRoot+'spot/'+id+'/history?limit=288&interval='+interval;
  const name=id==='nifty'?'nifty-50':id;
  if(!daily&&['nifty','usd-inr','wti'].includes(id))return apiRoot+'upstox/'+name+'/candles';
  if(id.startsWith('eq-'))return apiRoot+'upstox/stocks/nse-'+id.slice(3)+(daily?'/daily':'/minute');
  return apiRoot+'upstox/indices/'+name+(daily?'/daily':'/minute');
}
