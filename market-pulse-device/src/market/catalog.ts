import {create} from 'zustand';
import {placeholder,order,symbols} from './liveData';
import type {MarketInstrument} from './types';
import {apiRoot,read} from './services';
export type Item={id:string;name:string;exchange:string;currency:string;category:string;precision?:number;history?:boolean};
export const base=order.map(symbol=>{
  const [id,name,exchange]=symbols[symbol];
  return {id,name,exchange,currency:'INR',category:exchange==='MCX'?'Commodities':'Indices'};
});
const names:Record<string,string>={'bank-nifty':'BANK NIFTY','india-vix':'INDIA VIX',ftse:'FTSE 100',spx:'S&P 500','nikkei-225':'Nikkei 225',wti:'WTI','usd-inr':'USD/INR'};
export const demoPrices:Record<string,number>={'bank-nifty':56841.75,'india-vix':13.54,'crude-oil':5848,'natural-gas':312.45,copper:896,zinc:281,aluminium:265,
  BTCINR:8246100,ETHINR:286410,SOLINR:12810,XRPINR:184.6,ftse:8945,spx:6457,'nikkei-225':48823,'usd-inr':86.42,'eq-reliance':1420};
export function item(id:string):Item{
  const crypto=/^[A-Z0-9]+$/.test(id),stock=id.startsWith('eq-'),global=['spx','ftse','nikkei-225','dax','ndx','gift-nifty'].includes(id);
  const commodity=['crude-oil','natural-gas','copper','zinc','aluminium','gold','silver'].includes(id);
  if(id==='brent')return {id,name:'BRENT CRUDE',exchange:'ICE',category:'Commodities',currency:'USD'};
  return base.find(x=>x.id===id)??{id,name:names[id]??(crypto?id.slice(0,-3):id.replace(/^eq-/,'').replaceAll('-',' ').toUpperCase()),
    exchange:crypto?'CoinDCX':commodity?'MCX':global?'Global':id==='usd-inr'?'FX':'NSE',
    category:crypto?'Crypto':commodity?'Commodities':global?'Global indices':stock?'Indian stocks':id==='usd-inr'?'Forex':'Indices',
    currency:global?'points':'INR'};
}
export const demoCatalog:Item[]=[...base,...Object.keys(demoPrices).map(item)];
export const catalog=create(()=>({items:base as Item[]}));
export function empty(id:string):MarketInstrument{
  const symbol=order.find(s=>symbols[s][0]===id);
  if(symbol)return placeholder(symbol);
  const info=catalog.getState().items.find(x=>x.id===id)??item(id);
  return {...placeholder('NIFTY50'),id,symbol:id,displayName:info.name,exchange:info.exchange,currency:info.currency,decimalPlaces:info.precision??2};
}
export type Up={id:string;instrumentKey:string;value:number;unit:string;previousClose:number;sessionChange:number;sessionChangePercent:number;timestamp:number;marketState:MarketInstrument['marketStatus'];freshness:string;sparkline?:{close:number}[]};
export type Mcx={product:string;frontMonth:boolean;instrumentKey:string;symbol:string;expiry:string;unit:string;lotSize:number};
export type Spot={symbol:string;asset:string;tracked:boolean;quoteCurrency:string;pricePrecision:number;history:boolean};
export type Foreign={id:string;label:string;unit:string;base:string;currency:string;precision:number;status:string;quote?:{value:number;exchange:string;timestamp:string;marketOpen?:boolean;sessionChangePercent:number;changePercent:number}};
export async function discover(signal:AbortSignal){
  const load=<T>(route:string)=>read<T>(apiRoot+route,signal).catch(()=>undefined);
  const [up,mcx,spot,us,fx,brent]=await Promise.all([load<{quotes:Up[]}>('upstox'),load<Mcx[]>('upstox/mcx/contracts'),load<Spot[]>('spot'),load<{enabled:boolean;rows:Foreign[]}>('watchlist'),load<Foreign[]>('forex'),load<{price:number}>('commodities/brent')]);
  if(signal.aborted)return;
  const items:Item[]=[...base];
  for(const q of up?.quotes??[]){
    if(['nifty-50','gold','silver','sensex','wti'].includes(q.id))continue;
    items.push(item(q.instrumentKey?.startsWith('NSE_EQ|')?'eq-'+q.id:q.id));
  }
  for(const c of mcx??[])if(c.frontMonth)items.push(item(c.product));
  for(const s of spot??[])if(s.tracked)items.push({...item(s.symbol),name:s.asset,currency:s.quoteCurrency,precision:s.pricePrecision,history:s.history});
  for(const q of us?.enabled?us.rows:[])if(q.quote)items.push({id:'us-'+q.id,name:q.label,exchange:q.quote.exchange??'US',currency:q.unit,category:'US stocks'});
  if(brent?.price)items.push(item("brent"));
  for(const q of fx??[])items.push({id:'fx-'+q.id,name:q.base+'/'+q.currency,exchange:'FX',currency:q.currency,precision:q.precision,category:'Forex'});
  catalog.setState({items:[...new Map(items.filter(i=>/^[A-Za-z0-9_-]{1,48}$/.test(i.id)).map(i=>[i.id,i])).values()]});
}
