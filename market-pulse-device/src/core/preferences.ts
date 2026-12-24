import {create} from 'zustand';
import {faceNames,type Face} from '../clock/faces';
import {definition,ids,screens,type ScreenId} from './registry';

export const durations=[10,15,30,60,120,300];
export const transitions=['Slide','Fade','Instant'];
export const layouts=['Analog','Digital','Digital with date','Analog with market'];
export const key='market-pulse-device.preferences';
export const defaults={
  version:1,home:'CLASSIC' as ScreenId,face:'Classic' as Face,seconds:true,brightness:100,accent:'#ff8a00',
  motion:true,dots:true,transition:'Slide',layout:layouts[2]!,night:false,start:'22:00',end:'06:00',
  nightLevel:10,nightColor:'#ff9d36',rotate:false,progress:false,resume:true,idle:60,duration:30,
  hide:true,percentOnly:false,private:true,allowPrivate:false,autoHide:true,
  precision:'Auto',absolute:false,sparks:true,interval:'5m',series:'Area',volume:false,
  rows:screens.map(s=>({id:s.id,on:s.defaultEnabled,rotate:s.rotate,duration:s.duration===30?0:s.duration,
    slots:s.id==='MINIMAL'?['nifty']:s.instruments})),
};
export type Prefs=typeof defaults;
export type Row=Prefs['rows'][number];
export const row=(p:Prefs,id:ScreenId)=>p.rows.find(x=>x.id===id)!;
export const publicScreen=(r:Row)=>r.on&&!definition(r.id).sensitive&&!['SETTINGS','NIGHT'].includes(r.id);
export function home(p:Prefs){
  return p.rows.find(r=>publicScreen(r)&&r.id===p.home)?.id??p.rows.find(publicScreen)?.id??'CLASSIC';
}

export function migrate(raw:unknown):Prefs{
  if(!raw||typeof raw!=='object')return defaults;
  const data=raw as Record<string,unknown>;
  if(data.version!==1&&data.version!==undefined)return defaults;
  const p={...defaults};
  const allowed:Record<string,readonly string[]>={face:faceNames,transition:transitions,home:ids,layout:layouts,
    series:['Line','Area','Candlestick'],interval:['1m','5m','15m','30m','1h','1d'],precision:['Auto','0','1','2','3','4']};
  for(const [key,base] of Object.entries(defaults)){
    const value=data[key];
    if(typeof base!==typeof value)continue;
    if(typeof value==='boolean'
      ||typeof value==='string'&&(allowed[key]?.includes(value)
        ||(['accent','nightColor'].includes(key)&&/^#[\da-f]{6}$/i.test(value))
        ||(['start','end'].includes(key)&&/^([01]\d|2[0-3]):[0-5]\d$/.test(value)))
      ||typeof value==='number'&&Number.isInteger(value)&&
        (['idle','duration'].includes(key)?durations.includes(value):['brightness','nightLevel'].includes(key)&&value>=5&&value<=100))
      Object.assign(p,{[key]:value});
  }
  const remaining=[...defaults.rows];
  const rows:Row[]=[];
  if(Array.isArray(data.rows))for(const item of data.rows){
    const i=remaining.findIndex(r=>r.id===item?.id);
    if(i<0)continue;
    const base=remaining.splice(i,1)[0]!;
    const {on,rotate,duration,slots}=item;
    const valid=Array.isArray(slots)&&new Set(slots).size===slots.length&&
      slots.every(x=>typeof x==='string'&&/^[A-Za-z0-9_-]{1,48}$/.test(x))&&
      (base.id==='DIGITAL'?slots.length>=1&&slots.length<=4:slots.length===base.slots.length);
    rows.push({...base,on:base.id==='SETTINGS'||(typeof on==='boolean'?on:base.on),
      rotate:typeof rotate==='boolean'?rotate:base.rotate,duration:[0,...durations].includes(duration)?duration:base.duration,
      slots:valid&&['CLASSIC','DIGITAL','COMMODITIES','CRYPTO','MINIMAL'].includes(base.id)?slots:base.slots});
  }
  p.rows=[...rows,...remaining];
  if(!p.rows.some(publicScreen))p.rows=p.rows.map(r=>r.id==='CLASSIC'?{...r,on:true}:r);
  p.home=home(p);
  return p;
}
function read(){
  try{return migrate(JSON.parse(localStorage.getItem(key)??'null'))}catch{return defaults}
}
export const prefs=create<Prefs>(()=>read());
export const set=prefs.setState;
export function patch(id:ScreenId,change:Partial<Row>){
  const p=prefs.getState();
  const rows=p.rows.map(r=>r.id===id?{...r,...change}:r);
  if(rows.some(publicScreen))set({rows,home:home({...p,rows})});
}
export function move<T>(list:T[],from:number,to:number){
  const next=[...list];
  if(to>=0&&to<list.length&&from>=0&&from<list.length)next.splice(to,0,next.splice(from,1)[0]!);
  return next;
}
let pending:number|undefined;
function flush(){
  if(pending===undefined)return;
  window.clearTimeout(pending);
  pending=undefined;
  try{localStorage.setItem(key,JSON.stringify(prefs.getState()))}catch{/* Memory-only kiosk */}
}
if(typeof window!=='undefined'){
  window.addEventListener('pagehide',flush);
  prefs.subscribe(()=>{window.clearTimeout(pending);pending=window.setTimeout(flush,250)});
}
