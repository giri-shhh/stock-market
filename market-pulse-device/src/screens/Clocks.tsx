import {useState,useEffect,useMemo} from 'react';
import {AnalogClock} from '../clock/AnalogClock';
import {createClockReader} from '../clock/time';
import {prefs,row} from '../core/preferences';
import {MarketPanel} from '../market/MarketPanel';
import {useSettingsStore} from '../stores/settingsStore';
import {useMarketStore} from '../stores/marketStore';
import {formatPrice,formatPercent,direction} from '../market/quotes';
import {chart} from '../core/navigation';

export function useNow(period=1000){
  const [now,setNow]=useState(Date.now);
  useEffect(()=>{
    let timer:number;
    const sync=()=>{
      window.clearTimeout(timer);
      if(document.hidden)return;
      setNow(Date.now());
      timer=window.setTimeout(sync,period-Date.now()%period);
    };
    sync();document.addEventListener('visibilitychange',sync);
    return ()=>{window.clearTimeout(timer);document.removeEventListener('visibilitychange',sync)};
  },[period]);
  return now;
}
export function Time(){
  const zone=useSettingsStore(s=>s.timezone);
  const now=useNow();
  return <time>{new Date(now).toLocaleTimeString('en-GB',{timeZone:zone})}</time>
}
function Readout({minimal=false,night=false}){
  const {timezone,format,showDate,showTimezone}=useSettingsStore();
  const seconds=prefs(p=>p.seconds)&&!night;
  const now=useNow(seconds?1000:60000);
  const read=useMemo(()=>createClockReader(timezone,format),[timezone,format]);
  const t=read(now);
  const date=new Date(now).toLocaleDateString('en-GB',{timeZone:timezone,weekday:'long',month:'long',day:'numeric'});
  return <div className="readout">
    <div>{t.time}<aside>{seconds&&<strong>{String(Math.floor(now/1000)%60).padStart(2,'0')}</strong>}{t.meridiem}</aside></div>
    {showDate&&!minimal&&<p>{date}</p>}
    {!night&&showTimezone&&<small>{timezone.replaceAll('_',' ')} · {t.zone}</small>}
  </div>
}
export function Digital(){
  return <main className="digital"><Readout/><MarketPanel screen="DIGITAL"/></main>
}
function Index({id}:{id:string}){
  const q=useMarketStore(s=>s.instruments[id]);
  if(!q||q.currentPrice===null)return null;
  return <button data-market="" onClick={()=>chart(id)}>
    <small>{q.displayName} · {q.dataStatus==='STALE'?'STALE':q.marketStatus}</small>
    {formatPrice(q)} <span className={direction(q.changePercent??0)}>{formatPercent(q.changePercent)}</span>
  </button>
}
export function Minimal(){
  const layout=prefs(p=>p.layout),id=prefs(p=>row(p,'MINIMAL').slots[0]!);
  return <main className="minimal">{layout.startsWith('Analog')?<AnalogClock/>:<Readout minimal={layout==='Digital'}/>}
    {layout==='Analog with market'&&<Index id={id}/>}</main>
}
export function Night(){
  return <main className="minimal night" style={{'--night-color':prefs(p=>p.nightColor)} as React.CSSProperties}><Readout night/></main>
}
const cities=[
  ['Mumbai','Asia/Kolkata','nifty'],['London','Europe/London','ftse'],
  ['New York','America/New_York','spx'],['Tokyo','Asia/Tokyo','nikkei-225'],
] as const;
export function World(){
  const now=useNow(60000);
  const format=useSettingsStore(s=>s.format);
  return <main className="world">{cities.map(([city,zone,id])=>{
    const t=createClockReader(zone,format)(now);
    return <section key={city}><h1>{city}</h1><strong>{t.time}</strong>
      <small>{t.meridiem} {t.zone} · {t.date}</small><Index id={id}/></section>
  })}</main>
}
