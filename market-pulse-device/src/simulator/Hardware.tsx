import {useEffect,useMemo,useRef,useState} from 'react';
import {dispatch,go,nav,update,state} from '../core/navigation';
import {gesture,press} from '../core/input';
import {definition,screens,type ScreenId} from '../core/registry';
import {prefs,set,transitions} from '../core/preferences';
import {subscriptions} from '../market/subscriptions';
import {FaceSelector} from '../core/ScreenManager';

function Button({name,single,long,knob=false}:{name:string;single:string;long:string;knob?:boolean}){
  const handler=useMemo(()=>press(()=>dispatch(single),()=>dispatch(long),knob?()=>dispatch('previous'):undefined),[single,long,knob]);
  useEffect(()=>handler.cancel,[handler]);
  const start=useRef(0);
  return <button className={knob?'knob':'physical'} aria-label={name} title={name}
    onContextMenu={e=>e.preventDefault()}
    onWheel={e=>{if(knob)dispatch(e.deltaY<0?'brighter':'dimmer')}}
    onPointerDown={e=>{e.currentTarget.setPointerCapture(e.pointerId);start.current=e.clientX;handler.start()}}
    onPointerMove={e=>{
      if(!knob||!e.buttons||Math.abs(e.clientX-start.current)<8)return;
      handler.cancel();dispatch(e.clientX>start.current?'brighter':'dimmer');start.current=e.clientX;
    }} onPointerCancel={handler.cancel} onPointerUp={handler.end}
    onClick={e=>{if(!e.detail)dispatch(single)}}/>
}
export function Hardware(){
  return <div className="hardware">
    <Button name="Home button" single="home" long="settings"/>
    <Button name="Night button" single="night" long="rotate"/>
    <Button name="Rotary knob" single="next" long="launcher" knob/>
  </div>
}
export function SimulatorNavigation(){
  const {id,remaining,blocked,simulateNight}=nav(),{transition,rotate}=prefs();
  const active=subscriptions(s=>s.active);
  const [fps,save]=useState(0);
  useEffect(()=>{
    let frames=0,start=performance.now(),frame:number;
    const measure=(now:number)=>{
      frames++;
      if(now-start>=1000){save(Math.round(frames*1000/(now-start)));start=now;frames=0}
      frame=requestAnimationFrame(measure);
    };
    frame=requestAnimationFrame(measure);return ()=>cancelAnimationFrame(frame);
  },[]);
  const options=screens.map(s=><option key={s.id} value={s.id}>{s.name}</option>);
  return <fieldset><legend>Navigation</legend>
    <label>Screen<select value={id} onChange={e=>go(e.target.value as ScreenId)}>{options}</select></label>
    <label>Face<FaceSelector/></label>
    <label>Transition<select value={transition} onChange={e=>set({transition:e.target.value})}>{transitions.map(t=><option key={t}>{t}</option>)}</select></label>
    <div className="grid grid-cols-2 gap-1">{['previous','next','home','launcher','quick','settings'].map(a=><button key={a} onClick={()=>dispatch(a)}>{a}</button>)}</div>
    <label>Simulate swipe<select value="" onChange={e=>{
      const [dx,y,dy]=e.target.value.split(',').map(Number);
      dispatch(gesture(dx!,y!,dy!,200)??'');
    }}><option value="">Direction</option><option value="-160,200,0">Left</option><option value="160,200,0">Right</option><option value="0,0,180">Down</option><option value="0,720,-180">Up</option></select></label>
    <label>Rotate · {remaining}s<input type="checkbox" role="switch" checked={rotate} onChange={()=>dispatch('rotate')}/></label>
    <label>Night schedule<input type="checkbox" role="switch" checked={simulateNight} onChange={()=>update({simulateNight:!simulateNight})}/></label>
    <label>Unavailable<select value={blocked} onChange={e=>{
      update({blocked:e.target.value});
      if(state().id===e.target.value)dispatch('home');
    }}><option value="">None</option>{options}</select></label>
    <p>{definition(id).name} · {fps} frames/s</p><p>Active · {active.join(', ')||'None'}</p>
  </fieldset>
}
