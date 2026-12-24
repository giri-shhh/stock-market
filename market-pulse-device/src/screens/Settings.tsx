import {useEffect,useState} from 'react';
import {ChevronUp,ChevronDown,RotateCcw} from 'lucide-react';
import {nav,update,dispatch,go} from '../core/navigation';
import {defaults,durations,layouts,move,patch,prefs,row,set,transitions,type Prefs} from '../core/preferences';
import {definition,configurable} from '../core/registry';
import {Brightness} from '../core/ScreenManager';
import {Markers} from '../clock/AnalogClock';
import {faces,faceNames} from '../clock/faces';
import {defaults as clockDefaults,useSettingsStore} from '../stores/settingsStore';
import {useDeviceStore} from '../stores/deviceStore';
import {useMarketStore} from '../stores/marketStore';
import {marketCache} from '../market/MarketDataCacheService';
import {catalog,demoCatalog,discover,item} from '../market/catalog';
import {version} from '../../package.json';

const categories=['Display','Clock','Screens','Market data','Auto rotation','Night mode','Privacy','System'];
const times=durations.map(n=>n+'s');
function Select({label,value,options,change}:{label:string;value:string;options:readonly string[];change:(v:string)=>void}){
  return <label>{label}<select value={value} onChange={e=>change(e.target.value)}>{options.map(x=><option key={x}>{x}</option>)}</select></label>
}
function Toggle({label,field}:{label:string;field:keyof Prefs}){
  const checked=Boolean(prefs(p=>p[field]));
  return <label>{label}<input type="checkbox" checked={checked} onChange={()=>set({[field]:!checked})}/></label>
}
function Gallery(){
  const selected=prefs(p=>p.face);
  return <div className="gallery">{faceNames.map(face=>{
    const [,hand,accent,,h,m]=faces[face];
    return <button key={face} aria-pressed={selected===face} onClick={()=>set({face})}>
      <svg viewBox="-360 -360 720 720" style={{'--clock-hand':hand,'--clock-marker':hand} as React.CSSProperties}>
        <Markers face={face}/><g stroke={hand} strokeLinecap="round"><path d="M0 0L-140 -94" strokeWidth={h+6}/><path d="M0 0L180 -152" strokeWidth={m+6}/></g>
        <path d="M0 0L80 260" stroke={accent} strokeWidth="9"/><circle r="18" fill={accent}/>
      </svg>{face}</button>
  })}</div>
}
function Arrows({index,length,change}:{index:number;length:number;change:(to:number)=>void}){
  return <><button aria-label="Move up" disabled={!index} onClick={()=>change(index-1)}><ChevronUp/></button>
    <button aria-label="Move down" disabled={index===length-1} onClick={()=>change(index+1)}><ChevronDown/></button></>
}
function Screens({rotation=false}){
  const {rows,home}=prefs();
  const visible=rows.filter(r=>rotation?definition(r.id).supportsAutoRotation:r.id!=='SETTINGS');
  return <>{visible.map((r,i)=>{
    const s=definition(r.id);

    return <div className="setting-row" key={r.id}>
      <label><input type="checkbox" checked={rotation?r.rotate:r.on} disabled={rotation&&!r.on} onChange={()=>patch(r.id,rotation?{rotate:!r.rotate}:{on:!r.on})}/>{s.name}</label>
      {rotation?<Select label="" value={r.duration?r.duration+'s':'Default'} options={['Default',...times]} change={x=>patch(r.id,{duration:parseInt(x)||0})}/>:
        !s.sensitive&&r.id!=='NIGHT'&&<button disabled={!r.on} aria-pressed={r.id===home} onClick={()=>set({home:r.id})}>Home</button>}
      {configurable.includes(r.id)&&!rotation&&<button onClick={()=>update({category:'Market data',editing:r.id,slot:0})}>Configure</button>}
      <Arrows index={i} length={visible.length} change={to=>set({rows:move(rows,rows.indexOf(r),rows.indexOf(visible[to]!))})}/>
    </div>
  })}</>
}
function Instruments(){
  const {editing,slot}=nav();
  const p=prefs(),slots=row(p,editing).slots;
  const live=useMarketStore(s=>s.mode==='LIVE'),offline=useDeviceStore(s=>s.offline);
  const items=catalog(s=>s.items);
  const [search,query]=useState(''),[category,filter]=useState('All');
  useEffect(()=>{
    if(!live||offline)return;
    const c=new AbortController();
    void discover(c.signal).catch(()=>undefined);
    return ()=>c.abort();
  },[live,offline]);
  const list=(live?items:demoCatalog).filter(x=>editing==='COMMODITIES'?x.category==='Commodities':editing==='CRYPTO'?x.category==='Crypto':true);
  function change(slots:string[]){patch(editing,{slots});update({slot:Math.min(slot,slots.length-1)})}
  return <>
    <div className="actions">{configurable.map(id=><button key={id} aria-pressed={editing===id} onClick={()=>{update({editing:id,slot:0});filter('All');query('')}}>{definition(id).name}</button>)}
      <button aria-label="Reset instruments" onClick={()=>change(row(defaults,editing).slots)}><RotateCcw/></button></div>
    <div className="selector"><section>{slots.map((id,i)=>
      <div className="setting-row" key={id} draggable onDragStart={e=>e.dataTransfer.setData('text/plain',String(i))}
        onDragOver={e=>e.preventDefault()} onDrop={e=>{e.preventDefault();change(move(slots,Number(e.dataTransfer.getData('text/plain')),i))}}>
        <button aria-pressed={slot===i} onClick={()=>update({slot:i})}>{i===0&&editing==='CRYPTO'?'★ ':i+1+'　'}{(list.find(x=>x.id===id)??item(id)).name}</button>
        <Arrows index={i} length={slots.length} change={to=>change(move(slots,i,to))}/>
        {editing==='DIGITAL'&&slots.length>1&&<button onClick={()=>change(slots.filter(x=>x!==id))}>−</button>}
      </div>)}
      {editing==='DIGITAL'&&slots.length<4&&<button aria-pressed={slot===slots.length} onClick={()=>update({slot:slots.length})}>Add slot</button>}
    </section><section>
      <div className="actions"><input placeholder="Search instruments" value={search} onChange={e=>query(e.target.value)}/>
        <Select label="" options={[...new Set(['All',...list.map(x=>x.category)])]} value={category} change={filter}/></div>
      <div className="results">{list.filter(x=>(category==='All'||category===x.category)&&(x.id+' '+x.name).toLowerCase().includes(search.toLowerCase())).map(x=>
        <button className="between" key={x.id} disabled={slots.includes(x.id)} onClick={()=>{const copy=slots.slice();copy[slot]=x.id;change(copy)}}>
          {x.name}<small>{x.exchange} · {x.currency}</small>
        </button>)}</div>
    </section></div>
    <Select label="Classic & Digital precision" value={p.precision} options={['Auto','0','1','2','3','4']} change={precision=>set({precision})}/>
    <Toggle label="Absolute change" field="absolute"/><Toggle label="Sparklines" field="sparks"/>
    {editing==='MINIMAL'&&<Select label="Minimal layout" value={p.layout} options={layouts} change={layout=>set({layout})}/>}
  </>
}
function System(){
  const {mode,status,lastUpdated,live}=useMarketStore();
  const device=useDeviceStore();
  const [action,ask]=useState('');
  return <>
    <p>Market Pulse {version} · {device.mode} · {device.mode==='SIMULATOR'?device.width+' × '+device.width*3/8:window.innerWidth+' × '+window.innerHeight}</p>
    <p>{mode} · {status} · {lastUpdated?new Date(lastUpdated).toLocaleString():'No updates'}</p>
    <div className="actions">{['Clear cached market data','Reset preferences'].map(a=><button key={a} onClick={()=>ask(a)}>{a}</button>)}</div>
    {action&&<div role="alertdialog" className="confirm">{action}? <button onClick={()=>ask('')}>Cancel</button>
      <button onClick={()=>{
        if(action.startsWith('Reset')){set(defaults);useSettingsStore.setState(clockDefaults);update({stack:[],paused:false});go('CLASSIC')}
        else{marketCache.clear();live?.clearCache()}
        ask('');
      }}>Confirm</button></div>}
  </>
}
export default function Settings(){
  const category=nav(s=>s.category),paused=nav(s=>s.paused);
  const p=prefs(),clock=useSettingsStore(),save=useSettingsStore.setState;
  return <main className="settings"><aside><button onClick={()=>dispatch('back')}>‹ Back</button>
    {categories.map(c=><button key={c} aria-pressed={c===category} onClick={()=>update({category:c})}>{c}</button>)}</aside>
    <section key={category}><h1>{category}</h1>
    {category==='Display'&&<>
      <Brightness/><Select label="Theme" value={clock.theme} options={['classic','black']} change={theme=>save({theme:theme as typeof clock.theme})}/>
      <label>Accent<input type="color" value={p.accent} onChange={e=>set({accent:e.target.value})}/></label>
      <Select label="Transition" value={p.transition} options={transitions} change={transition=>set({transition})}/>
      <Toggle label="Navigation dots" field="dots"/><label>Reduced motion<input type="checkbox" checked={!p.motion} onChange={()=>set({motion:!p.motion})}/></label>
    </>}
    {category==='Clock'&&<>
      <Gallery/>
      <Select label="Time zone" options={[...new Set([clock.timezone,'Asia/Kolkata','UTC',...Intl.supportedValuesOf('timeZone')])]} value={clock.timezone} change={timezone=>save({timezone})}/>
      <Select label="Format" value={clock.format} options={['12h','24h']} change={format=>save({format:format as typeof clock.format})}/>
      <Toggle label="Show seconds" field="seconds"/>
      {(['smooth','showDate','showTimezone'] as const).map((field,i)=><label key={field}>{['Smooth second hand','Show date','Show timezone'][i]}<input type="checkbox" checked={clock[field]} onChange={()=>save({[field]:!clock[field]})}/></label>)}
      <Select label="Minimal layout" value={p.layout} options={layouts} change={layout=>set({layout})}/>
    </>}
    {category==='Screens'&&<Screens/>}
    {category==='Market data'&&<Instruments/>}
    {category==='Auto rotation'&&<>
      <Toggle label="Automatic rotation" field="rotate"/>
      <button onClick={()=>update({paused:!paused,last:0})}>{paused?'Resume':'Pause'}</button>
      <Toggle label="Resume after inactivity" field="resume"/>
      <Select label="Inactivity timeout" options={times} value={p.idle+'s'} change={v=>set({idle:parseInt(v)})}/>
      <Select label="Default duration" options={times} value={p.duration+'s'} change={v=>set({duration:parseInt(v)})}/>
      <Toggle label="Progress indicator" field="progress"/><Screens rotation/>
    </>}
    {category==='Night mode'&&<>
      <Toggle label="Scheduled night display" field="night"/>
      {(['start','end'] as const).map(k=><label key={k}>{k==='start'?'From':'Until'}<input type="time" required value={p[k]} onChange={e=>e.target.value&&set({[k]:e.target.value})}/></label>)}
      <Brightness night/><label>Night colour<input type="color" value={p.nightColor} onChange={e=>set({nightColor:e.target.value})}/></label>
      <button onClick={()=>dispatch('night')}>Preview night mode</button>
    </>}
    {category==='Privacy'&&<>
      <Toggle label="Require a tap to reveal portfolio" field="private"/><Toggle label="Hide monetary values" field="hide"/>
      <Toggle label="Percentage only" field="percentOnly"/><Toggle label="Allow portfolio rotation" field="allowPrivate"/>
      <Toggle label="Hide on inactivity" field="autoHide"/>
    </>}
    {category==='System'&&<System/>}
    </section></main>
}
