import {useEffect} from 'react';
import {prefs,row,type Prefs} from './preferences';
import {definition,type ScreenId} from './registry';
import {nav,state,go,update,inNight,dispatch,step} from './navigation';
import {useSettingsStore} from '../stores/settingsStore';
import {useMarketStore} from '../stores/marketStore';

export function rotationList(p:Prefs,blocked:string,authorized:boolean){
  return p.rows.filter(r=>r.on&&r.rotate&&r.id!==blocked&&definition(r.id).supportsAutoRotation&&
    (!definition(r.id).sensitive||p.allowPrivate&&authorized)).map(r=>r.id);
}
export function duration(p:Prefs,id:ScreenId){return row(p,id).duration||p.duration}
export function startRotation(){
  let timer:number,previous='',left=0,running=0,busy=false;
  const tick=()=>{
    if(busy)return;
    busy=true;
    window.clearTimeout(timer);
    const s=state(),p=prefs.getState(),now=Date.now();
    const list=rotationList(p,s.blocked,useMarketStore.getState().health.backend==='CONNECTED');
    const total=duration(p,s.id)*1000;
    const identity=s.id+total+p.rotate;
    if(previous!==identity){left=total;previous=identity}
    else if(running)left-=Math.min(1500,Math.max(0,now-running));
    running=0;
    const idle=s.last&&(!p.resume||now-s.last<p.idle*1000);
    if(p.rotate&&list.length>1&&!s.hidden&&!s.overlay&&!s.paused&&!s.holding&&!idle&&definition(s.id).supportsAutoRotation){
      running=now;
      if(left<=0){
        const next=step(list,s.id,1)!;
        go(next,true);left=duration(p,next)*1000;previous=next+left+p.rotate;
      }
    }
    const remaining=Math.ceil(left/1000);
    if(s.remaining!==remaining)update({remaining});
    if(p.rotate&&!s.hidden)timer=window.setTimeout(tick,running?Math.min(1000,Math.max(50,left)):1000);
    busy=false;
  };
  const unsub=[prefs.subscribe(tick),nav.subscribe(tick)];
  tick();
  return ()=>{unsub.forEach(stop=>stop());window.clearTimeout(timer)};
}
export function useTimers(){
  const zone=useSettingsStore(s=>s.timezone);
  const schedule=prefs(p=>[p.night,p.start,p.end].join());
  const simulate=nav(s=>s.simulateNight);
  useEffect(startRotation,[]);
  useEffect(()=>{
    let timer:number;
    const check=()=>{
      window.clearTimeout(timer);
      const active=simulate||inNight(prefs.getState(),zone,new Date());
      if(active!==state().scheduled){
        update({scheduled:active});
        if((state().id==='NIGHT')!==active)dispatch('night');
      }
      timer=window.setTimeout(check,60000-Date.now()%60000);
    };
    function visible(){update({hidden:document.hidden,holding:false});check()}
    visible();
    document.addEventListener('visibilitychange',visible);
    return ()=>{document.removeEventListener('visibilitychange',visible);window.clearTimeout(timer)};
  },[zone,schedule,simulate]);
}
