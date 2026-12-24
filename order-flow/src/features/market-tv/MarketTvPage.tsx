import { ArrowLeft, CaretLeft, CaretRight, Clock, MagnifyingGlass, SlidersHorizontal } from '@phosphor-icons/react';
import { useContext, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Dropdown } from '@/components/common/Dropdown';
import { MarketLink } from '@/components/chrome/MarketLink';
import { labels, PlayerContext, useVideos, youtube, type Channel } from './youtube';
import { FeedMessage, Skeletons, TvHeading, YoutubeVideoCard } from './YoutubeVideoCard';

const sections = { ...labels, ALL: 'Latest Videos', INDIA: 'Indian Markets', GLOBAL: 'Global Markets',
  CRYPTO: 'Cryptocurrency', SAVED: 'Watch Later' };

function Categories({ category, select }: { category: string; select(key: string): void }) {
  const row = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ start: true, end: true });
  useEffect(() => {
    const el = row.current!;
    function measure() {
      setEdges({ start: el.scrollLeft < 1, end: el.scrollLeft + el.clientWidth >= el.scrollWidth - 1 });
    }
    const active = el.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (active && el.clientWidth) {
      const left = active.getBoundingClientRect().left - el.getBoundingClientRect().left;
      if (left < 38 || left + active.offsetWidth > el.clientWidth - 38) {
        el.scrollLeft += left + (active.offsetWidth - el.clientWidth) / 2;
      }
    }
    measure();
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : undefined;
    observer?.observe(el);
    el.addEventListener('scroll', measure);
    return () => { observer?.disconnect(); el.removeEventListener('scroll', measure); };
  }, [category]);
  function move(direction: number) {
    const el = row.current!;
    el.scrollBy({ left: direction * el.clientWidth * .75, behavior: 'smooth' });
  }
  return <nav className="tv-categories" aria-label="Video categories">
    {!edges.start && <button className="tv-prev" aria-label="Previous categories" onClick={() => move(-1)}><CaretLeft /></button>}
    <div className="tv-chips" ref={row}>
      {Object.entries(sections).map(([key, label]) => <button key={key} aria-pressed={category === key}
        onClick={() => select(key)}>
        {key === 'LIVE' && <i />}{key === 'SAVED' && <Clock size={16} />}{label}
      </button>)}
    </div>
    {!edges.end && <button className="tv-next" aria-label="More categories" onClick={() => move(1)}><CaretRight /></button>}
  </nav>;
}

function Grid({ path }: { path: string | null }) {
  const feed = useVideos(path);
  const end = useRef<HTMLButtonElement>(null);
  const { more, next } = feed;
  useEffect(() => {
    if (!end.current || typeof IntersectionObserver !== 'function') return;
    const observer = new IntersectionObserver(entries => {
      if (entries[0].isIntersecting) more();
    }, { rootMargin: '400px' });
    observer.observe(end.current);
    return () => observer.disconnect();
  }, [next, more]);
  return <>
    <div className="tv-grid" aria-busy={feed.loading}>
      {feed.items.map(video => <YoutubeVideoCard key={video.videoId} video={video} videos={feed.items} grid />)}
      {feed.loading && <Skeletons />}
    </div>
    {(feed.failed || (!feed.items.length && !feed.loading)) && <FeedMessage {...feed}
      empty={path ? 'No videos match these filters.' : 'Save videos with the bookmark button to watch them later.'} />}
    {next && !feed.failed && <button className="tv-more" ref={end} onClick={more} disabled={feed.loading}>Load more</button>}
  </>;
}

export default function MarketTvPage() {
  const [params, setParams] = useSearchParams();
  const category = params.get('category') || 'ALL';
  const [channels, setChannels] = useState<Channel[]>([]);
  const [search, setSearch] = useState('');
  const [q, setQuery] = useState('');
  const [channelId, channel] = useState('');
  const [language, languageFilter] = useState('');
  const [since, fromDate] = useState('');
  const [sort, changeSort] = useState('latest');
  const [live, liveOnly] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const filterCount = [channelId, language, since, live].filter(Boolean).length;
  const { saved } = useContext(PlayerContext);
  useEffect(() => {
    const controller = new AbortController();
    youtube<Channel[]>('channels', controller.signal).then(data => {
      if (Array.isArray(data)) setChannels(data);
    }).catch(() => {});
    return () => controller.abort();
  }, []);
  useEffect(() => {
    const timer = setTimeout(() => setQuery(search.trim()), 300);
    return () => clearTimeout(timer);
  }, [search]);

  const query = new URLSearchParams({ sort });
  if (channelId) query.set('channelId', channelId);
  if (language) query.set('language', language);
  if (live) query.set('live', 'true');
  if (since && Number.isFinite(Date.parse(since))) query.set('since', new Date(since + 'T00:00:00').toISOString());
  if (q) query.set('q', q);
  if (category === 'SAVED') query.set('ids', saved.join(','));
  else if (category !== 'ALL' && Object.hasOwn(labels, category)) query.set('category', category);
  const path = category === 'SAVED' && !saved.length ? null : (q ? 'search?' : 'videos?') + query;
  return <main className="mp-app tv-page">
    <header className="tv-toolbar">
      <div className="tv-brand">
        <MarketLink href="/" title="Back to dashboard" aria-label="Back to dashboard"><ArrowLeft size={20} /></MarketLink>
        <h1><TvHeading /></h1>
      </div>
      <label className="tv-search">
        <MagnifyingGlass size={20} />
        <input type="search" placeholder="Search Market TV" aria-label="Search videos" value={search}
          onChange={event => setSearch(event.target.value)} maxLength={100} />
      </label>
      <div className="tv-tools">
        <Dropdown aria-label="Sort by" value={sort} onChange={event => changeSort(event.target.value)}>
          <option value="latest">Latest</option><option value="views">Most viewed</option>
        </Dropdown>
        <button aria-controls="tv-filters" aria-expanded={filtersOpen} onClick={() => setFiltersOpen(!filtersOpen)}>
          <SlidersHorizontal size={18} /><span>Filters</span>{filterCount > 0 && <b>{filterCount}</b>}
        </button>
      </div>
    </header>
    <div className="tv-filters" id="tv-filters" hidden={!filtersOpen}>
      <Dropdown aria-label="Channel" value={channelId} onChange={event => channel(event.target.value)}>
        <option value="">All channels</option>
        {channels.map(c => <option key={c.channelId} value={c.channelId}>{c.channelName}</option>)}
      </Dropdown>
      <Dropdown aria-label="Language" value={language} onChange={event => languageFilter(event.target.value)}>
        <option value="">All languages</option>
        {Array.from(new Set(['en', 'hi', ...channels.map(c => c.language)])).map(code =>
          <option key={code} value={code}>{code === 'en' ? 'English' : code === 'hi' ? 'Hindi' : code}</option>)}
      </Dropdown>
      <label>Published since <input type="date" value={since} onChange={event => fromDate(event.target.value)} /></label>
      <label><input type="checkbox" checked={live || category === 'LIVE'} disabled={category === 'LIVE'}
        onChange={event => liveOnly(event.target.checked)} /> Live only</label>
      {filterCount > 0 && <button onClick={() => {
        channel(''); languageFilter(''); fromDate(''); liveOnly(false);
      }}>Clear filters</button>}
    </div>
    <Categories category={category} select={key => { setParams({ category: key }); liveOnly(false); }} />
    <Grid key={path ?? 'empty'} path={path} />
  </main>;
}
