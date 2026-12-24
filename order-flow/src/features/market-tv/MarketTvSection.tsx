import { CaretLeft, CaretRight } from '@phosphor-icons/react';
import { useEffect, useRef, useState } from 'react';
import { MarketLink } from '@/components/chrome/MarketLink';
import { labels, useVideos } from './youtube';
import { FeedMessage, Skeletons, TvHeading, YoutubeVideoCard } from './YoutubeVideoCard';
import '@/styles/market-tv.css';

export function MarketTvSection() {
  const [tab, select] = useState('ALL');
  return <Carousel key={tab} tab={tab} select={select} />;
}

function Carousel({ tab, select }: { tab: string; select(tab: string): void }) {
  const feed = useVideos(tab === 'ALL' ? 'dashboard' : 'videos?category=' + tab);
  const rail = useRef<HTMLDivElement>(null);
  const activeTab = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const button = activeTab.current;
    const tabs = button?.parentElement;
    if (button && tabs && tabs.scrollWidth > tabs.clientWidth) {
      tabs.scrollLeft = button.getBoundingClientRect().left - tabs.getBoundingClientRect().left - 12;
    }
  }, []);
  const [edges, setEdges] = useState({ start: true, end: false });
  const { items, next, more } = feed;
  useEffect(() => {
    const element = rail.current;
    if (!element) return;
    function measure() {
      if (!element) return;
      const remaining = element.scrollWidth - element.clientWidth - element.scrollLeft;
      setEdges({ start: element.scrollLeft <= 1, end: remaining <= 1 });
      if (element.clientWidth && remaining < element.clientWidth * .5) more();
    }
    measure();
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : undefined;
    observer?.observe(element);
    element.addEventListener('scroll', measure);
    return () => { element.removeEventListener('scroll', measure); observer?.disconnect(); };
  }, [items, more]);

  function move(direction: number) {
    const element = rail.current;
    if (!element) return;
    if (direction > 0 && edges.end) more();
    const card = element.firstElementChild?.getBoundingClientRect().width || element.clientWidth;
    element.scrollBy({ left: direction * (card + 14), behavior: 'smooth' });
  }

  return <section className="mp-panel tv-section" aria-labelledby="tv-heading">
    <header className="tv-header">
      <h2 id="tv-heading"><TvHeading /></h2>
      <nav aria-label="Market TV categories" className="tv-tabs">
        {['ALL','LIVE','INDIA','GLOBAL','COMMODITIES','CRYPTO','LEARNING'].map(key =>
          <button key={key} ref={key === tab ? activeTab : undefined} aria-pressed={key === tab} onClick={() => select(key)}>
            {labels[key]}{key === 'LIVE' && <i />}</button>)}
      </nav>
      <MarketLink href={'/market-tv' + (tab === 'ALL' ? '' : '?category=' + tab)}>View All</MarketLink>
      <button aria-label="Previous videos" disabled={edges.start} onClick={() => move(-1)}><CaretLeft /></button>
      <button aria-label="Next videos" disabled={!items.length || (edges.end && !next)} onClick={() => move(1)}><CaretRight /></button>
    </header>
    <div className="tv-rail" tabIndex={0} ref={rail} aria-label="Market videos" role="group" aria-busy={feed.loading}
      onWheel={event => {
        if (event.shiftKey && !event.deltaX) {
          event.currentTarget.scrollLeft += event.deltaY;
        }
      }}
      onKeyDown={event => {
        if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
          event.preventDefault();
          move(event.key === 'ArrowLeft' ? -1 : 1);
        }
      }}>
      {items.map(video => <YoutubeVideoCard key={video.videoId} video={video} videos={items} />)}
      {feed.loading && <Skeletons />}
    </div>
    {(feed.failed || (!items.length && !feed.loading)) && <FeedMessage {...feed}
      empty={tab === 'LIVE' ? 'No live broadcasts right now.' : undefined} />}
  </section>;
}
