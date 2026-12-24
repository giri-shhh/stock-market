import {components} from './components';
import {Component,Suspense,type ReactNode,useEffect,useState} from 'react';
import {X} from 'lucide-react';
import {useInput} from './input';
import {useTimers,duration} from './rotation';
import {definition} from './registry';
import {prefs,set} from './preferences';
import {nav,update,go,dispatch,available} from './navigation';
import {faceNames,type Face} from '../clock/faces';
import {useSettingsStore} from '../stores/settingsStore';
import {useDeviceStore} from '../stores/deviceStore';
import {useMarketStore} from '../stores/marketStore';
import {Time} from '../screens/Clocks';
import {Notice} from '../screens/Markets';

class Boundary extends Component<{children:ReactNode}>{
  state={failed:false};
  static getDerivedStateFromError(){return {failed:true}}
  render(){return this.state.failed?<Notice title="Screen unavailable" detail="This screen could not be displayed."/>:this.props.children}
}
export function FaceSelector(){
  return <select aria-label="Clock face" value={prefs(p=>p.face)} onChange={e=>set({face:e.target.value as Face})}>{faceNames.map(f=><option key={f}>{f}</option>)}</select>
}
export function Brightness({night=false}){
  const field=night?'nightLevel':'brightness',value=prefs(p=>p[field]);
  return <label>Brightness · preview <input type="range" min="5" max="100" value={value} onChange={e=>set({[field]:Number(e.target.value)})}/>{value}%</label>
}
function Overlay(){
  const overlay=nav(s=>s.overlay),id=nav(s=>s.id),cursor=nav(s=>s.cursor),blocked=nav(s=>s.blocked),paused=nav(s=>s.paused);
  const {rows,rotate}=prefs();
  const status=useMarketStore(s=>s.status),time=useMarketStore(s=>s.lastUpdated);
  if(!overlay)return null;
  const start=cursor<6?0:6;
  return <div className={'shade '+overlay} role="dialog" aria-modal="true" onClick={e=>{if(e.target===e.currentTarget)dispatch('back')}}>
    <article><header className="between"><h1>{overlay==='quick'?'Quick settings':'Applications'}</h1>
    <Time/><button aria-label="Close" onClick={()=>dispatch('back')}><X/></button></header>
    {overlay==='launcher'?<>
      <div className="tiles">{rows.slice(start,start+6).map(({id:key,on},i)=>{
        const {icon:Icon,name,description}=definition(key);
        return <button data-tile="" aria-current={key===id} disabled={!on||key===blocked} key={key} aria-pressed={cursor===i+start} onClick={()=>go(key)}>
          <Icon strokeWidth={1.6}/><div>{name}<small>{!on?'Disabled':key===blocked?'Unavailable':description}</small></div></button>
      })}</div>
      <div className="actions justify-center">{[0,6].map((i,j)=><button key={i} aria-pressed={start===i} onClick={()=>update({cursor:i})}>{j+1}</button>)}</div>
    </>:<div className="quick-grid">
      <Brightness night={id==='NIGHT'}/><label>Clock face <FaceSelector/></label>
      <button aria-pressed={id==='NIGHT'} onClick={()=>dispatch('night')}>Night mode</button>
      <button aria-pressed={rotate} onClick={()=>dispatch('rotate')}>Auto rotation · {rotate?'On':'Off'}</button>
      {rotate&&<button onClick={()=>update({paused:!paused,last:0})}>{paused?'Resume':'Pause'}</button>}
      {document.fullscreenEnabled&&<button onClick={()=>dispatch('fullscreen')}>Fullscreen</button>}
      <button onClick={()=>dispatch('settings')}>All settings →</button>
      <small>{status}　{time?'Last update '+new Date(time).toLocaleTimeString():'No update yet'}</small>
    </div>}</article>
  </div>
}
function Dots(){
  const [show,toggle]=useState(true);
  useEffect(()=>{const t=window.setTimeout(()=>toggle(false),2000);return ()=>window.clearTimeout(t)},[]);
  const id=nav(s=>s.id);
  return show?<div className="dots">{available().map(i=><i key={i} aria-current={id===i}/>)}</div>:null
}
function Progress(){
  const left=nav(s=>s.remaining);
  return <progress value={left} max={duration(prefs.getState(),nav.getState().id)}/>
}
export function ScreenManager(){
  const input=useInput();
  useTimers();
  const id=nav(s=>s.id),overlay=nav(s=>s.overlay),automatic=nav(s=>s.automatic),reverse=nav(s=>s.reverse),nonce=nav(s=>s.nonce);
  const p=prefs(),sim=useDeviceStore(s=>s.mode==='SIMULATOR'),demo=useMarketStore(s=>s.mode==='MOCK');
  const theme=useSettingsStore(s=>s.theme);
  const Screen=components[id];
  const effect=(!nav.getState().last&&!automatic)||!p.motion||id==='NIGHT'||p.transition==='Instant'?'Instant':automatic?'Fade':p.transition;
  const level=id==='NIGHT'?p.nightLevel:p.brightness;
  return <div {...input} className="viewport" data-active={id} data-theme={theme}
    style={{'--clock-accent':p.accent,'--shift':reverse?'-4%':'4%',opacity:sim&&!overlay?level/100:1} as React.CSSProperties}>
    <div className={'layer '+effect} key={id+nonce} inert={!!overlay}>
      <Boundary><Suspense fallback={<div className="notice">Opening {definition(id).name}…</div>}><Screen/></Suspense></Boundary>
      {demo&&!['CLASSIC','DIGITAL','SETTINGS'].includes(id)&&<span className="demo">DEMO</span>}
      {p.dots&&!automatic&&nav.getState().last>0&&!['NIGHT','SETTINGS'].includes(id)&&<Dots/>}
      {p.rotate&&p.progress&&definition(id).supportsAutoRotation&&<Progress/>}
    </div>
    {overlay&&<Overlay/>}
  </div>
}
