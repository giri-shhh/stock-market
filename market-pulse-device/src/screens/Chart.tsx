import {useEffect,useMemo,useRef} from 'react';
import {AreaSeries,CandlestickSeries,ColorType,createChart,HistogramSeries,LineSeries,LineStyle,type UTCTimestamp} from 'lightweight-charts';
import {nav,dispatch} from '../core/navigation';
import {prefs,set} from '../core/preferences';
import {useMarketStore} from '../stores/marketStore';
import {useSettingsStore} from '../stores/settingsStore';
import {aggregate,bars,historyPath,minutes,useResource,type Bar} from '../market/services';
import {formatPrice} from '../market/quotes';
import {Change,useQuote} from './Markets';
import {Time} from './Clocks';
import {config} from '../config';

type Sample={start:number;close:number};
function Plot({data,previous,mode,volume}:{data:(Bar|Sample)[];previous:number|null;mode:string;volume:boolean}){
  const host=useRef<HTMLDivElement>(null);
  const zone=useSettingsStore(s=>s.timezone);
  const sink=useRef<(data:(Bar|Sample)[])=>void>(()=>{});
  useEffect(()=>{
    const el=host.current!;
    const fmt=new Intl.DateTimeFormat('en-GB',{timeZone:zone,day:'2-digit',month:'short',hour:'2-digit',minute:'2-digit'});
    const chart=createChart(el,{autoSize:true,layout:{background:{type:ColorType.Solid,color:'#050505'},textColor:'#bbbcc3',fontSize:Math.max(13,el.clientWidth/85)},
      grid:{vertLines:{color:'#111214'},horzLines:{color:'#202123'}},
      localization:{timeFormatter:(t:number)=>fmt.format(t*1000)},
      timeScale:{timeVisible:true,tickMarkFormatter:(t:number,type:number)=>type<3?fmt.format(t*1000).slice(0,6):fmt.format(t*1000).slice(-5)},
      rightPriceScale:{scaleMargins:{top:.08,bottom:volume?.24:.1}}});
    const series=mode==='Candlestick'?chart.addSeries(CandlestickSeries,{upColor:'#00ed68',downColor:'#ff545b',borderVisible:false})
      :mode==='Area'?chart.addSeries(AreaSeries,{lineColor:'#60a5fa',topColor:'#60a5fa55',bottomColor:'#60a5fa02'})
      :chart.addSeries(LineSeries,{color:'#60a5fa'});
    const histogram=volume?chart.addSeries(HistogramSeries,{priceScaleId:'vol',priceFormat:{type:'volume'},lastValueVisible:false,priceLineVisible:false}):null;
    histogram?.priceScale().applyOptions({scaleMargins:{top:.84,bottom:0}});
    if(previous!=null)series.createPriceLine({price:previous,title:'Prev',lineStyle:LineStyle.Dashed,color:'#ebc875',lineWidth:1});
    let prior:(Bar|Sample)[]=[];
    sink.current=rows=>{
      const points=rows.map(b=>({...b,time:Math.floor(b.start/1000) as UTCTimestamp,value:b.close,open:'open'in b?b.open:NaN,high:'high'in b?b.high:NaN,low:'low'in b?b.low:NaN}));
      const volumes=rows.flatMap((b,i)=>'volume'in b&&b.volume!=null?[{time:points[i]!.time,value:b.volume,color:b.close>=b.open?'#00ed6860':'#ff545b60'}]:[]);
      const tail=prior.length-1;
      if(tail>=0&&rows.length>=prior.length&&prior.slice(0,tail).every((b,i)=>JSON.stringify(b)===JSON.stringify(rows[i]))){
        for(const p of points.slice(tail))series.update(p);
        for(const v of volumes)if(v.time>=points[tail]!.time)histogram?.update(v);
      }else{
        series.setData(points);histogram?.setData(volumes);
        if(!prior.length)chart.timeScale().fitContent();
      }
      prior=rows;
    };
    const fit=()=>chart.timeScale().fitContent();
    let tap=0;
    const touch=(e:PointerEvent)=>{if(e.pointerType==='touch'&&e.isPrimary){if(Date.now()-tap<300)fit();tap=Date.now()}};
    el.addEventListener('dblclick',fit,true);el.addEventListener('pointerup',touch,true);
    return ()=>{el.removeEventListener('dblclick',fit,true);el.removeEventListener('pointerup',touch,true);chart.remove()};
  },[mode,volume,previous,zone]);
  useEffect(()=>{sink.current(data)},[data,mode,volume,previous,zone]);
  return <div ref={host} className="canvas" data-pan=""/>;
}
export default function Chart(){
  const id=nav(s=>s.symbol);
  const q=useQuote(id);
  const {interval:preferred,series,volume}=prefs();
  const closeOnly=id.startsWith('us-');
  const interval=closeOnly&&preferred!=='1d'?'5m':preferred;
  const demo=useMarketStore(s=>s.mode==='MOCK');
  const path=q.exchange==="MCX"&&!q.contract?"":historyPath(id,interval,q.contract?.instrumentKey,q.contract?.expiry);
  const {data,loading}=useResource<Parameters<typeof bars>[0]|{timestamp:string;value:number}[]>(path,q.marketStatus==='CLOSED'?300000:15000);
  const points=useMemo(()=>{
    if(!data)return [];
    if(closeOnly&&Array.isArray(data))return data.flatMap(b=>'value'in b&&Number.isFinite(b.value)&&Number.isFinite(Date.parse(b.timestamp))?[{start:Date.parse(b.timestamp),close:b.value}]:[]);
    const b=bars(data as Parameters<typeof bars>[0]);
    return id==='brent'||path.includes('/spot/')||path.includes('/forex/')?b:aggregate(b,interval,path.includes('/mcx/'));
  },[data,path,interval,id,closeOnly]);
  const spacing=Math.max(1000,config.sampleMs);
  const samples=useMemo(()=>q.historicalPrices.map((close,i)=>({close,start:Math.floor(q.lastUpdated/spacing)*spacing-(q.historicalPrices.length-1-i)*spacing})),[q,spacing]);
  const mode=(demo||closeOnly)&&series==='Candlestick'?'Area':series;
  const rows=demo?samples:points;
  return <main className="full-chart">
    <header className="between"><div className="actions"><button onClick={()=>dispatch('back')}>‹ Back</button><h1>{q.displayName}</h1>
      <strong>{formatPrice(q)}</strong><Change q={q}/></div><small>{q.marketStatus} {q.dataStatus}</small><Time/></header>
    <div className="actions">
      {demo?<small>Demo samples · {spacing/1000}s</small>:(closeOnly?['5m','1d']:Object.keys(minutes)).map(x=><button key={x} aria-pressed={interval===x} onClick={()=>set({interval:x})}>{x}</button>)}
      <select aria-label="Chart mode" value={mode} onChange={e=>set({series:e.target.value})}><option>Area</option><option>Line</option><option disabled={demo||closeOnly}>Candlestick</option></select>
      {!demo&&!closeOnly&&<button aria-pressed={volume} onClick={()=>set({volume:!volume})}>Volume</button>}
      <small>{useSettingsStore(s=>s.timezone)}</small>
    </div>
    {rows.length?<Plot key={id+path+interval} data={rows} previous={q.previousClose} mode={mode} volume={!demo&&volume}/>:<div className="notice">{loading?'Loading history…':'History unavailable for this interval'}</div>}
  </main>
}
