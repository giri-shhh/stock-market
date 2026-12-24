import {useEffect} from 'react';
import {create} from 'zustand';
import {prefs,row,type Prefs} from '../core/preferences';
import {nav} from '../core/navigation';
import type {ScreenId} from '../core/registry';
import {useMarketStore} from '../stores/marketStore';
import {useDeviceStore} from '../stores/deviceStore';
import {apiRoot,read,bars,historyPath} from './services';
import {base,demoPrices,empty,item,type Foreign,type Mcx,type Up} from './catalog';
import type {MarketInstrument} from './types';
import {changes} from './quotes';
import {downsample,istDate} from './liveData';

const fixed=new Set<string>(base.map(x=>x.id));
export const subscriptions=create(()=>({active:[] as string[]}));
export function required(p:Prefs,id:ScreenId,symbol:string){
  if(id==='MINIMAL'&&p.layout!=='Analog with market')return [];
  return [...new Set(id==='CHART'?[symbol]:row(p,id).slots)];
}

type Brent={price:number;currency:string;exchange:string;unit:string;previousClose:number;change:number;changePercent:number;
  sourceTimestamp:string;marketStatus:MarketInstrument['marketStatus'];dataStatus:'UPDATING'|'DELAYED'|'STALE'|'UNAVAILABLE'};
type SpotQuote={quoteCurrency:string;freshnessMs:number;connected:boolean;quote:{lastPrice:number;change24h:number;priceTimestamp:string;statisticsTimestamp:string}};
type Future={instrumentKey:string;expiry:string;value:number;previousClose:number;marketState:MarketInstrument['marketStatus'];timestamp:number;changePercent:number};

function demoQuote(id:string,closed:boolean){
  const price=demoPrices[id];
  const q=empty(id);
  if(!price)return q;
  const seed=Object.keys(demoPrices).indexOf(id)+1;
  const prev=price*(1+(seed%2?-.014:.008));
  const historicalPrices=Array.from({length:120},(_,i)=>prev+(price-prev)*i/119+
    price*.0025*(Math.sin(i*.151*seed)+Math.sin(i*.34)+Math.cos(i*.87)+Math.sin(i*.07)));
  historicalPrices[119]=price;
  const units:Record<string,string>={'crude-oil':'bbl','natural-gas':'MMBtu',copper:'kg',zinc:'kg',aluminium:'kg'};
  const unit=units[id];
  const contract=unit?{instrumentKey:id,tradingSymbol:id,expiry:'2027-01-28',quoteUnit:'INR/'+unit,lotSize:1}:undefined;
  const marketStatus=closed&&q.exchange!=='CoinDCX'?'CLOSED' as const:'OPEN' as const;
  return {...q,unit,contract,marketStatus,dataStatus:undefined,currentPrice:price,previousClose:prev,
    ...changes(price,prev,2),historicalPrices,lastUpdated:Date.now()};
}

export function coordinate(ids:string[],mock:boolean,closed:boolean,receive:(q:MarketInstrument)=>void){
  const c=new AbortController();
  const {signal}=c;
  const additional=[...new Set(ids)].filter(id=>!fixed.has(id));
  let timer:number;
  const publish=(q:MarketInstrument)=>{if(!signal.aborted)receive(q)};
  const stale=(id:string)=>{
    const q=useMarketStore.getState().instruments[id];
    publish(q?.currentPrice!=null?{...q,dataStatus:'STALE'}:empty(id));
  };
  const fetchData=<T>(route:string)=>read<T>(apiRoot+route,signal);
  async function enrich(q:MarketInstrument){
    const old=useMarketStore.getState().instruments[q.id];
    const spot=q.exchange==='CoinDCX';
    const valid=old&&old.contract?.instrumentKey===q.contract?.instrumentKey&&old.sessionDate===q.sessionDate&&
      old.receivedAt&&Date.now()-old.receivedAt<60000;
    if(valid){
      publish({...q,historicalPrices:old.historicalPrices,high:old.high,low:old.low,receivedAt:old.receivedAt});return;
    }
    if(nav.getState().id==='CHART'||q.historicalPrices.length>1){publish(q);return}
    if(old?.receivedAt&&old.contract?.instrumentKey===q.contract?.instrumentKey&&old.sessionDate===q.sessionDate)publish({...q,historicalPrices:old.historicalPrices});
    else publish(q);
    const path=historyPath(q.id,spot||q.id==='brent'||q.id.startsWith('fx-')?'5m':'1m',q.contract?.instrumentKey,q.contract?.expiry);
    if(!path)return;
    if(q.id.startsWith('us-')){
      const points=await read<{value:number;timestamp:string}[]>(path,signal).catch(()=>[]);
      publish({...q,historicalPrices:downsample(points.map(v=>({timestamp:Date.parse(v.timestamp),price:v.value}))).map(v=>v.price),receivedAt:Date.now()});
      return;
    }
    const raw=await read<Parameters<typeof bars>[0]>(path,signal).catch(()=>undefined);
    const series=raw?bars(raw).filter(b=>spot?b.start>=Date.now()-86400000:istDate(b.start)===q.sessionDate):[];
    const historicalPrices=downsample(series.map(b=>({timestamp:b.start,price:b.close}))).map(b=>b.price);
    const range=spot&&series.length>=287?{high:Math.max(...series.map(b=>b.high)),low:Math.min(...series.map(b=>b.low))}:{};
    publish({...q,...range,historicalPrices,receivedAt:Date.now()});
  }
  async function refresh(){
    // Share each provider snapshot across all symbols in this batch.
    let quotes:Promise<{quotes:Up[]}>|undefined,contracts:Promise<Mcx[]>|undefined,futures:Promise<{quotes:Future[]}>|undefined;
    let watch:Promise<{rows:Foreign[]}>|undefined,fx:Promise<Foreign[]>|undefined;
    await Promise.all(additional.map(async id=>{
      try{
        const q=empty(id);
        if(id==='brent'){
          const v=await fetchData<Brent>('commodities/brent');
          if(!Number.isFinite(v.price))return stale(id);
          const lastUpdated=Date.parse(v.sourceTimestamp);
          await enrich({...q,lastUpdated,currentPrice:v.price,previousClose:v.previousClose,change:v.change,changePercent:v.changePercent,
            marketStatus:v.marketStatus,exchange:v.exchange,currency:v.currency,unit:v.unit,sessionDate:istDate(lastUpdated),
            dataStatus:v.dataStatus==='UPDATING'?'FRESH':v.dataStatus});
        }else if(id.startsWith('us-')||id.startsWith('fx-')){
          const us=id.startsWith('us-');
          const list=us?(await(watch??=fetchData('watchlist'))).rows:await(fx??=fetchData('forex'));
          const r=list.find(x=>x.id===id.slice(3)),v=r?.quote;
          if(!r||!v||!Number.isFinite(v.value))return stale(id);
          await enrich({...q,sessionDate:istDate(Date.parse(v.timestamp)),decimalPlaces:r.precision??2,displayName:us?r.label:r.base+'/'+r.currency,currency:us?r.unit:r.currency,exchange:us?v.exchange:'FX',
            lastUpdated:Date.parse(v.timestamp)||0,currentPrice:v.value,changePercent:v.sessionChangePercent??v.changePercent??null,
            marketStatus:v.marketOpen==null?'UNKNOWN':v.marketOpen?'OPEN':'CLOSED',dataStatus:r.status==='Stale'?'STALE':r.status==='Delayed'?'DELAYED':'FRESH'});
        }else if(item(id).exchange==='CoinDCX'){
          const r=await fetchData<SpotQuote>('spot/'+id+'/quote'),v=r.quote;
          if(!Number.isFinite(v?.lastPrice))return stale(id);
          const lastUpdated=Date.parse(v.priceTimestamp);
          await enrich({...q,currentPrice:v.lastPrice,displayName:id.slice(0,-r.quoteCurrency.length),currency:r.quoteCurrency,
            changePercent:v.statisticsTimestamp?v.change24h:null,lastUpdated,marketStatus:'OPEN',
            dataStatus:r.connected&&lastUpdated+r.freshnessMs>Date.now()?'FRESH':'STALE'});
        }else if(q.exchange==='MCX'){
          const list=await(contracts??=fetchData('upstox/mcx/contracts'));
          const m=list.find(x=>x.frontMonth&&x.product===id);
          if(!m)return publish(q);
          const {quotes}=await(futures??=fetchData('upstox/mcx/quotes'));
          const v=quotes.find(r=>r.instrumentKey===m.instrumentKey&&r.expiry===m.expiry);
          if(!v||!Number.isFinite(v.value))return publish(q);
          await enrich({...q,currentPrice:v.value,previousClose:v.previousClose,changePercent:v.changePercent,
            change:v.previousClose!=null?v.value-v.previousClose:null,unit:m.unit.split('/')[1],currency:m.unit.split('/')[0]!,
            contract:{...m,tradingSymbol:m.symbol,quoteUnit:m.unit},marketStatus:v.marketState,lastUpdated:v.timestamp,
            sessionDate:istDate(v.timestamp),dataStatus:v.marketState==='OPEN'&&Date.now()-v.timestamp>90000?'STALE':'FRESH'});
        }else{
          const snapshot=await(quotes??=fetchData('upstox'));
          const v=snapshot.quotes.find(x=>x.id===id.replace(/^eq-/,''));
          if(!v||!Number.isFinite(v.value))return stale(id);
          await enrich({...q,sessionDate:istDate(v.timestamp),currentPrice:v.value,previousClose:v.previousClose,change:v.sessionChange,changePercent:v.sessionChangePercent,
            lastUpdated:v.timestamp,marketStatus:v.marketState,dataStatus:v.freshness==='STALE'?'STALE':v.freshness==='LIVE'?'FRESH':'CACHED',
            historicalPrices:v.sparkline?.slice(-150).map(b=>b.close)??[]});
        }
      }catch{stale(id)}
    }));
    if(!signal.aborted)timer=window.setTimeout(refresh,15000);
  }
  if(mock)additional.forEach(id=>publish(demoQuote(id,closed)));
  else if(additional.length)timer=window.setTimeout(refresh,160);
  return ()=>{c.abort();window.clearTimeout(timer)};
}
export function Coordinator(){
  const id=nav(s=>s.id),symbol=nav(s=>s.symbol);
  const selection=prefs(p=>required(p,id,symbol).join(','));
  const mode=useMarketStore(s=>s.mode),closed=useMarketStore(s=>s.closed),live=useMarketStore(s=>s.live);
  const offline=useDeviceStore(s=>s.offline),hidden=nav(s=>s.hidden);
  const connected=useMarketStore(s=>s.health.backend==='CONNECTED');
  useEffect(()=>{
    const active=selection?selection.split(','):[];
    subscriptions.setState({active});
    live?.select(active);
    if(offline||hidden||mode==='LIVE'&&!connected){
      if(mode==='LIVE')useMarketStore.setState(s=>({instruments:Object.fromEntries(Object.entries(s.instruments).map(([key,q])=>
        [key,fixed.has(key)?q:{...q,dataStatus:'CACHED'}]))}));
      return;
    }
    return coordinate(active,mode==='MOCK',closed,q=>useMarketStore.setState(s=>{
      const instruments={...s.instruments,[q.id]:q};
      const extras=Object.keys(instruments).filter(k=>!fixed.has(k)&&!active.includes(k));
      for(const key of extras.slice(0,-24))delete instruments[key];
      return {instruments,lastUpdated:Math.max(s.lastUpdated,q.lastUpdated||0)};
    }));
  },[selection,mode,closed,live,connected,offline,hidden]);
  return null;
}
