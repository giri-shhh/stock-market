import {useEffect,useState} from 'react';
import {Newspaper} from 'lucide-react';
import {useMarketStore} from '../stores/marketStore';
import {nav} from '../core/navigation';
import {useResource} from '../market/services';
import {Notice} from './Markets';
import {useNow} from './Clocks';

type Article={title:string;publishedAt:string;source:string;impact?:string;category?:string;imageUrl?:string;entities?:{symbol:string}[]};
const demo=[
  ['Indian markets','Banking shares lead a broad advance in early trade'],
  ['Commodities','Gold eases as investors await the next inflation report'],
  ['Global markets','European markets open higher ahead of central bank meeting'],
  ['Economy','Manufacturing activity expands for a third consecutive month'],
  ['Crypto','Bitcoin trades in a narrow range as volumes ease'],
  ['Corporate','Technology firms report quarterly results this week'],
].map(([category,title],i)=>({category,title:title!,source:'Demo wire',impact:i===0?'HIGH':'',publishedAt:new Date(Date.now()-60000*(i*7+2)).toISOString()}));
export default function News(){
  const {data,loading}=useResource<Article[]|{featured:Article[];articles:Article[]}>('/api/market-news/latest?size=20');
  const mock=useMarketStore(s=>s.mode==='MOCK');
  const [index,select]=useState(0),[filter,choose]=useState('All');
  const last=nav(s=>s.last),pause=nav(s=>s.holding||!!s.overlay||s.hidden);
  const now=useNow(60000);
  const source:Article[]=mock?demo:Array.isArray(data)?data:[...data?.featured??[],...data?.articles??[]];
  const unique=new Set<string>();
  const articles=source.filter(a=>{
    const title=a.title?.trim().toLowerCase();
    if(!title||unique.has(title)||!Number.isFinite(Date.parse(a.publishedAt)))return false;
    unique.add(title);return true;
  }).sort((a,b)=>Number(b.impact==='HIGH')-Number(a.impact==='HIGH')||Date.parse(b.publishedAt)-Date.parse(a.publishedAt));
  const list=articles.filter(a=>filter==='All'||a.category===filter);
  useEffect(()=>{
    if(pause||list.length<2)return;
    const t=window.setInterval(()=>select(i=>i+1),15000);
    return ()=>window.clearInterval(t);
  },[last,pause,list.length]);
  const top=list[index%list.length];
  if(!articles.length)return <Notice title="Market news" detail={loading?'Loading headlines…':'News feed unavailable'}/>;
  const meta=(a:Article)=><small>{a.impact==='HIGH'&&<b>HIGH　</b>}{a.source} · {Math.max(0,Math.floor((now-Date.parse(a.publishedAt))/60000))} min ago</small>;
  return <main className="split news"><section>
    <div className="between"><h1>Market news</h1><select aria-label="News category" value={filter} onChange={e=>{choose(e.target.value);select(0)}}>
      {[...new Set(['All',...articles.map(a=>a.category).filter(Boolean)])].map(c=><option key={c}>{c}</option>)}</select></div>
    {top?<><div className="photo"><Newspaper size="5cqw" strokeWidth={1}/>
    {top.imageUrl?.startsWith('https://')&&<img key={top.imageUrl} src={top.imageUrl} referrerPolicy="no-referrer" alt="" onError={e=>e.currentTarget.hidden=true}/>}</div>
    <h2>{top.title}</h2>{meta(top)}<small>{top.entities?.slice(0,4).map(e=>e.symbol).join(' · ')}</small></>:<p>No articles in this category</p>}
  </section><aside className="rail">{list.filter(a=>a!==top).slice(0,4).map(a=>
    <button key={a.title} onClick={()=>select(list.indexOf(a))}><span>{a.title}</span>{meta(a)}</button>)}</aside></main>
}
