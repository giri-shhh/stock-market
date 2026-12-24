import {create} from 'zustand';
import {toggleFullscreen} from '../stores/deviceStore';
import {home,prefs,row,set,type Prefs} from './preferences';
import {definition,type ScreenId} from './registry';

type Overlay='launcher'|'quick'|null;
export const nav=create(()=>({
  id:home(prefs.getState()),stack:[] as ScreenId[],overlay:null as Overlay,cursor:0,
  symbol:'nifty',automatic:false,reverse:false,last:0,paused:false,hidden:false,holding:false,
  category:'Display',editing:'CLASSIC' as ScreenId,slot:0,blocked:'' as string,simulateNight:false,
  scheduled:false,remaining:0,nonce:0,
}));
export const state=nav.getState;
export const update=nav.setState;
export function available(p=prefs.getState(),blocked=state().blocked){
  return p.rows.filter(r=>r.on&&r.id!==blocked&&r.id!=='SETTINGS'&&r.id!=='NIGHT').map(r=>r.id);
}
export function interact(){update({last:Date.now()})}
export function go(id:ScreenId,automatic=false,reverse=false,back=false){
  const s=state(),p=prefs.getState();
  if(!row(p,id).on||s.blocked===id)id=available(p).find(i=>i===home(p))??available(p).find(i=>!definition(i).sensitive)??'SETTINGS';
  const stack=back?s.stack.slice(0,-1):automatic?[]:s.id===id?s.stack:[...s.stack.slice(-15),s.id];
  update({id,stack,overlay:null,automatic,reverse,paused:s.paused,last:automatic?0:Date.now()});
}
export function chart(symbol:string){
  if(!row(prefs.getState(),'CHART').on)return;
  update({symbol});go('CHART');
}
export function configure(editing:ScreenId,slot=0){
  update({category:'Market data',editing,slot});go('SETTINGS');
}
export function step(list:ScreenId[],id:ScreenId,delta:number){
  const index=list.indexOf(id);
  return list[index<0?(delta>0?0:list.length-1):(index+list.length+delta)%list.length];
}
export const keys:Record<string,string>={arrowright:'next',arrowleft:'previous',arrowup:'brighter',arrowdown:'dimmer',enter:'select',escape:'back',home:'home',l:'launcher',q:'quick',n:'night',a:'rotate',f:'fullscreen'};
export interface InputAdapter {subscribe(send:typeof dispatch):()=>void}
export function dispatch(action:string){
  const s=state(),p=prefs.getState(),list=available();
  interact();
  if(action==='back'){
    if(s.overlay)update({overlay:null});
    else go(s.stack.at(-1)??home(p),false,true,true);
  }else if(action==='launcher'||action==='quick'){
    update({overlay:s.overlay===action?null:action,cursor:p.rows.findIndex(r=>r.id===s.id)});
  }else if(action==='home')go(home(p));
  else if(action==='settings')go('SETTINGS');
  else if(action==='night'){
    if(s.id==='NIGHT')go(s.stack.at(-1)??home(p),false,true,true);
    else go('NIGHT');
  }else if(action==='rotate'){set({rotate:!p.rotate});update({paused:false,last:0})}
  else if(action==='fullscreen'&&document.fullscreenEnabled)toggleFullscreen();
  else if(s.overlay==='launcher'){
    const delta=({next:1,previous:-1,brighter:-3,dimmer:3,page:6} as Record<string,number>)[action];
    if(delta)update({cursor:(s.cursor+delta+p.rows.length)%p.rows.length});
    if(action==='select'){
      const r=p.rows[s.cursor]!;
      if(r.on&&s.blocked!==r.id)go(r.id);
    }
  }else if(action==='brighter'||action==='dimmer'){
    const key=s.id==='NIGHT'?'nightLevel':'brightness';
    set({[key]:Math.min(100,Math.max(5,p[key]+(action==='brighter'?5:-5)))});
  }else if(!s.overlay&&s.id!=='SETTINGS'&&(action==='next'||action==='previous')){
    const next=step(list,s.id,action==='next'?1:-1);
    if(next)go(next,false,action==='previous');
  }
}
export function inNight(p:Prefs,zone:string,now:Date){
  const t=new Intl.DateTimeFormat('en-GB',{timeZone:zone,hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(now);
  return p.night&&(p.start>p.end?t>=p.start||t<p.end:t>=p.start&&t<p.end);
}
