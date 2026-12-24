import {useEffect,useRef,type PointerEvent} from 'react';
import {dispatch,keys,interact,state,update,configure} from './navigation';
import type {ScreenId} from './registry';

export function gesture(x:number,y:number,dy:number,elapsed:number){
  if(elapsed>600)return;
  if(Math.abs(x)>=80&&Math.abs(x)>1.3*Math.abs(dy))return x<0?'next':'previous';
  if(Math.abs(dy)>=80&&Math.abs(dy)>1.3*Math.abs(x)){
    if(y<90&&dy>0)return 'quick';
    if(y>630&&dy<0)return 'launcher';
  }
}
export function press(single:()=>void,long:()=>void,double?:()=>void){
  let hold:number|undefined,wait:number|undefined,down=false;
  const cancel=()=>{down=false;window.clearTimeout(hold);window.clearTimeout(wait);wait=undefined};
  return {cancel,start(){
    down=true;
    window.clearTimeout(hold);window.clearTimeout(wait);
    hold=window.setTimeout(()=>{cancel();long()},600);
  },end(){
    if(!down)return;
    down=false;window.clearTimeout(hold);
    if(!double)single();
    else if(wait!==undefined){cancel();double()}
    else wait=window.setTimeout(()=>{wait=undefined;single()},300);
  }};
}
export function useInput(){
  const point=useRef<{x:number;y:number;scale:number;time:number;timer:number;empty:boolean}|null>(null);
  const tap=useRef(0),suppress=useRef(false),last=useRef(0);
  function cancel(){
    if(point.current)window.clearTimeout(point.current.timer);
    point.current=null;update({holding:false});
  }
  useEffect(()=>{
    function keyboard(e:KeyboardEvent){
      if(e.repeat||e.ctrlKey||e.altKey||e.metaKey||e.defaultPrevented)return;
      if(e.target instanceof Element&&e.target.closest('input,textarea,select,[contenteditable],.controls'))return;
      if(e.key==='Enter'&&e.target instanceof HTMLButtonElement&&state().overlay!=='launcher')return;
      const action=keys[e.key.toLowerCase()];
      if(action){e.preventDefault();dispatch(action)}
    }
    window.addEventListener('keydown',keyboard);
    window.addEventListener('blur',cancel);window.addEventListener('pointerup',cancel);
    return ()=>{cancel();window.removeEventListener('keydown',keyboard);window.removeEventListener('blur',cancel);window.removeEventListener('pointerup',cancel)};
  },[]);
  return {
    onContextMenu:(e:React.MouseEvent)=>e.preventDefault(),
    onClickCapture:(e:React.MouseEvent)=>{if(suppress.current&&e.detail){e.preventDefault();e.stopPropagation();suppress.current=false}},
    onPointerDown:(e:PointerEvent)=>{
      cancel();suppress.current=false;interact();
      if(!e.isPrimary||e.button!==0)return;
      update({holding:true});
      const target=e.target as Element;
      const s=state();
      if((!s.overlay&&s.id==='SETTINGS')||target.closest('input,select,textarea,[data-pan],button:not([data-tile],[data-market])'))return;
      const bounds=e.currentTarget.getBoundingClientRect(),scale=1920/bounds.width;
      const row=target.closest<HTMLElement>('[data-slot]');
      const empty=!s.overlay&&!target.closest('button,[data-instrument]');
      const timer=window.setTimeout(()=>{
        if(!empty&&!row)return;
        suppress.current=true;cancel();
        if(row)configure(row.dataset.screen as ScreenId,Number(row.dataset.slot));
        else dispatch('launcher');
      },600);
      point.current={x:e.clientX,y:e.clientY,scale,time:Date.now(),timer,empty};
    },
    onPointerMove:(e:PointerEvent)=>{
      const p=point.current;
      if(p&&Math.hypot(e.clientX-p.x,e.clientY-p.y)*p.scale>12){window.clearTimeout(p.timer);suppress.current=true}
    },
    onPointerCancel:cancel,
    onPointerUp:(e:PointerEvent)=>{
      const p=point.current;
      cancel();interact();
      if(!p)return;
      const now=Date.now(),dy=(e.clientY-p.y)*p.scale;
      const action=gesture((e.clientX-p.x)*p.scale,(p.y-e.currentTarget.getBoundingClientRect().top)*p.scale,dy,now-p.time);
      if(state().overlay==='quick'&&dy< -80){suppress.current=true;dispatch('back');return}
      if(action){
        suppress.current=true;
        if(now-last.current<200)return;
        last.current=now;
        if(state().overlay==='launcher')dispatch('page');
        else if(!state().overlay)dispatch(action);
      }else if(p.empty&&!suppress.current){
        if(now-tap.current<320){tap.current=0;dispatch('home')}else tap.current=now;
      }
    },
  };
}
