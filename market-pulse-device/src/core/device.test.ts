// @vitest-environment jsdom
import {afterEach,expect,it,vi} from 'vitest';
import {defaults,home,migrate,move,patch,prefs,row,set} from './preferences';
import {available,chart,dispatch,go,inNight,keys,nav,state,update} from './navigation';
import {duration,rotationList,startRotation} from './rotation';
import {gesture,press} from './input';
import {screens,ids} from './registry';
import {components} from './components';
import {coordinate,required} from '../market/subscriptions';
import {aggregate,bars} from '../market/services';

afterEach(()=>{
  prefs.setState(defaults,true);
  nav.setState(nav.getInitialState(),true);
  vi.restoreAllMocks();vi.unstubAllGlobals();vi.useRealTimers();
});
it('registers one renderer per screen with stable order',()=>{
  expect(new Set(ids).size).toBe(12);
  expect(screens.every((s,i)=>s.defaultOrder===i&&components[s.id])).toBe(true);
  expect(available()).not.toContain('PORTFOLIO');
});
it('merges new defaults and validates legacy clock faces and slot counts',()=>{
  const p=migrate({face:'Swiss',rows:[{id:'DIGITAL',slots:['gold','gold']},{id:'DIGITAL'}]});
  expect(p.face).toBe('Swiss');expect(p.rows).toHaveLength(ids.length);
  expect(row(p,'DIGITAL').slots).toHaveLength(4);
  expect(migrate({version:99})).toEqual(defaults);
  expect(migrate({rows:[null,{id:'CLASSIC',on:false}],face:'x',brightness:999,start:'27:15'})).toMatchObject({face:'Classic',brightness:100,start:'22:00',home:'DIGITAL'});
});
it('orders enabled screens and falls back to a public home',()=>{
  set({rows:move(defaults.rows,2,1)});
  dispatch('next');expect(state().id).toBe('TRADER');
  patch('CLASSIC',{on:false});expect(home(prefs.getState())).toBe('TRADER');
  patch('PORTFOLIO',{on:true});expect(available()).toContain('PORTFOLIO');
  expect(home({...prefs.getState(),home:'PORTFOLIO'})).toBe('TRADER');
});
it('restores the origin after a chart and temporary night override',()=>{
  go('CRYPTO');chart('BTCINR');dispatch('night');dispatch('night');
  expect(state().id).toBe('CHART');dispatch('back');expect(state().id).toBe('CRYPTO');
});
it('requires both consent and authorization to rotate private holdings',()=>{
  patch('PORTFOLIO',{on:true,rotate:true});
  expect(rotationList(prefs.getState(),'',true)).not.toContain('PORTFOLIO');
  set({allowPrivate:true});
  expect(rotationList(prefs.getState(),'',false)).not.toContain('PORTFOLIO');
  expect(rotationList(prefs.getState(),'',true)).toContain('PORTFOLIO');
  expect(rotationList(prefs.getState(),'TRADER',true)).not.toContain('TRADER');
});
it('uses one timer, preserves time across pauses and waits for inactivity',()=>{
  vi.useFakeTimers();
  set({rotate:true,idle:10});patch('CLASSIC',{duration:10});
  expect(duration(prefs.getState(),'CLASSIC')).toBe(10);
  const stop=startRotation();
  vi.advanceTimersByTime(4000);expect(state().remaining).toBe(6);
  update({hidden:true});vi.advanceTimersByTime(20000);expect(state().remaining).toBe(6);
  update({hidden:false,last:Date.now()});vi.advanceTimersByTime(15000);
  expect(state().id).toBe('CLASSIC');vi.advanceTimersByTime(1000);expect(state().id).toBe('DIGITAL');
  update({paused:true});vi.advanceTimersByTime(40000);expect(state().id).toBe('DIGITAL');
  update({paused:false});vi.advanceTimersByTime(30000);expect(state().id).toBe('TRADER');stop();
});
it('matches local overnight schedules including DST',()=>{
  const p={...defaults,night:true};
  const at=(t:string,z='Asia/Kolkata')=>inNight(p,z,new Date(t));
  expect(at('2026-01-01T16:30Z')).toBe(true);
  expect(at('2026-01-02T00:30Z')).toBe(false);
  expect(at('2026-07-01T02:30Z','America/New_York')).toBe(true);
  expect(at('2026-01-01T02:30Z','America/New_York')).toBe(false);
});
it('separates edge swipes, taps, slow drags and keyboard shortcuts',()=>{
  expect(gesture(-100,360,12,300)).toBe(keys.arrowright);
  expect(gesture(2,20,90,300)).toBe(keys.q);
  expect(gesture(0,710,-120,300)).toBe(keys.l);
  expect(gesture(101,450,94,300)).toBeUndefined();
  expect(gesture(120,50,0,650)).toBeUndefined();
});
it('distinguishes single, double, cancelled and held hardware presses',()=>{
  vi.useFakeTimers();const single=vi.fn(),double=vi.fn(),long=vi.fn();
  const h=press(single,long,double);
  h.start();h.end();vi.advanceTimersByTime(310);
  h.start();h.end();h.start();h.end();h.start();vi.advanceTimersByTime(650);h.end();
  h.start();h.cancel();vi.advanceTimersByTime(900);
  for(const fn of [single,double,long])expect(fn).toHaveBeenCalledTimes(1);
});
it('deduplicates additional quotes and aborts released subscription work',async()=>{
  expect(required(defaults,'MINIMAL','gold')).toEqual([]);
  vi.useFakeTimers();
  const request=vi.fn<(url:URL,options:RequestInit)=>Promise<unknown>>(()=>new Promise(()=>{}));
  vi.stubGlobal('fetch',request);
  const release=coordinate(['nifty','bank-nifty','bank-nifty','india-vix'],false,false,vi.fn());
  await vi.advanceTimersByTimeAsync(180);
  expect(request).toHaveBeenCalledTimes(1);release();
  expect(request.mock.calls[0]![1].signal!.aborted).toBe(true);
});
it('groups real minute bars at NSE open and rejects close-only samples',()=>{
  const start=Date.parse('2026-12-24T03:45Z');
  const input=bars([{start,open:2,high:4,low:1,close:3,volume:5},{start:start+60000,open:3,close:4,high:5,low:2,volume:8}]);
  expect(aggregate(input,'1h',false)).toEqual([{start,open:2,close:4,high:5,low:1,volume:13}]);
  expect(bars([{start,close:3} as typeof input[number]])).toEqual([]);
});
