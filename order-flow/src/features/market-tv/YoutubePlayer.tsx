import { ArrowsInSimple, ArrowsOutSimple, DotsSix, X } from '@phosphor-icons/react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useLocation } from 'react-router-dom';
import { useRemembered } from '@/lib/remembered';
import { PlayerContext, watchUrl, type Video } from './youtube';
import { ChannelInfo } from './YoutubeVideoCard';

interface Player { destroy(): void; playVideo(): void }
interface Youtube {
  Player: new (element: HTMLElement, options: {
    videoId: string; playerVars: Record<string, string | number>;
    events: { onReady(): void; onError(event: { data: number }): void; onAutoplayBlocked(): void };
  }) => Player;
}
type ApiWindow = Window & { YT?: Youtube; onYouTubeIframeAPIReady?: () => void };
let library: Promise<Youtube> | undefined;

function loadApi() {
  const host = window as ApiWindow;
  if (host.YT?.Player) return Promise.resolve(host.YT);
  if (!library) library = new Promise<Youtube>((resolve, reject) => {
    const script = document.createElement('script');
    const prior = host.onYouTubeIframeAPIReady;
    const timeout = window.setTimeout(fail, 15000);
    function fail() {
      clearTimeout(timeout);
      host.onYouTubeIframeAPIReady = prior;
      script.remove();
      library = undefined;
      reject(new Error('YouTube failed to load'));
    }
    host.onYouTubeIframeAPIReady = () => {
      clearTimeout(timeout);
      if (host.YT?.Player) resolve(host.YT);
      else fail();
      prior?.();
    };
    script.src = 'https://www.youtube.com/iframe_api';
    script.onerror = fail;
    document.head.append(script);
  });
  return library;
}

function Embed({ video }: { video: Video }) {
  const frame = useRef<HTMLDivElement>(null);
  const player = useRef<Player | null>(null);
  const [issue, setIssue] = useState('');
  const [attempt, retry] = useState(0);
  useEffect(() => {
    let stopped = false;
    const timer = window.setTimeout(() => setIssue('The player took too long to load.'), 24000);
    function problem(message: string) {
      clearTimeout(timer);
      if (!stopped) setIssue(message);
    }
    loadApi().then(yt => {
      if (stopped || !frame.current) return;
      const slot = document.createElement('div');
      frame.current.replaceChildren(slot);
      player.current = new yt.Player(slot, {
        videoId: video.videoId,
        playerVars: { autoplay: 1, playsinline: 1, controls: 1, fs: 1, origin: window.location.origin },
        events: {
          onReady: () => {
            clearTimeout(timer);
            if (!stopped) setIssue('');
          },
          onAutoplayBlocked: () => problem('Press play to start the video.'),
          onError: ({ data }) => problem(data === 100 ? 'Video removed or private.'
            : [101, 150].includes(data) ? 'This channel does not allow embedded playback.'
              : 'YouTube could not play this video.'),
        },
      });
    }).catch(() => problem('Unable to load YouTube. Check your connection.'));
    return () => {
      stopped = true;
      clearTimeout(timer);
      player.current?.destroy();
      player.current = null;
    };
  }, [video.videoId, attempt]);
  return <>
    <div className="tv-frame" ref={frame} />
    {issue && <div className="tv-issue" role="status">{issue} <button onClick={() => {
      if (issue.startsWith('Press')) player.current?.playVideo();
      else retry(n => n + 1);
      setIssue('');
    }}>{issue.startsWith('Press') ? 'Play' : 'Retry'}</button></div>}
  </>;
}

type Position = { x: number; y: number };
function parsePoint(value: unknown) {
  const p = value as Position;
  return Number.isFinite(p?.x) && Number.isFinite(p?.y) ? p : undefined;
}

export function clampPosition(point: Position, width: number, height: number) {
  const x = Math.max(0, Math.min(point.x, window.innerWidth - width));
  const chat = document.querySelector('.mp-chat')?.getBoundingClientRect();
  const bottom = chat?.height && x + width > chat.left - 10 ? chat.top - 10 : window.innerHeight - 10;
  return { x, y: Math.max(0, Math.min(point.y, bottom - height)) };
}

interface Selection { video: Video; related: Video[] }
function PlayerWindow({ selection: { video, related }, close, choose }: {
  selection: Selection; close(): void; choose(video: Video): void;
}) {
  const { pathname } = useLocation();
  const dialog = useRef<HTMLDialogElement>(null);
  const drag = useRef<Position | null>(null);
  const [mini, minimize] = useState(false);
  const [position, save] = useRemembered('marketTv.position', parsePoint, { x: 100000, y: 100000 });
  useLayoutEffect(() => {
    const node = dialog.current!;
    if (mini) node.show();
    else node.showModal();
    return () => node.close();
  }, [mini]);
  useLayoutEffect(() => {
    const node = dialog.current!;
    function fit() {
      if (!mini) return;
      const { x, y } = clampPosition(position, node.offsetWidth, node.offsetHeight);
      node.style.left = x + 'px';
      node.style.top = y + 'px';
    }
    fit();
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(fit) : undefined;
    observer?.observe(node);
    window.addEventListener('resize', fit);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', fit);
      node.style.removeProperty('left');
      node.style.removeProperty('top');
    };
  }, [mini, position, pathname]);
  return <dialog className={'tv-window' + (mini ? ' tv-mini' : '')} ref={dialog}
    aria-label="Market TV player" onCancel={close} onKeyDown={event => { if (event.key === 'Escape') close(); }}>
    <header>
      <span className="tv-grip" onPointerDown={event => {
        if (!mini) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        const rect = dialog.current!.getBoundingClientRect();
        drag.current = { x: event.clientX - rect.left, y: event.clientY - rect.top };
      }} onPointerMove={event => {
        if (!drag.current) return;
        const node = dialog.current!;
        const point = clampPosition({ x: event.clientX - drag.current.x, y: event.clientY - drag.current.y },
          node.offsetWidth, node.offsetHeight);
        node.style.left = point.x + 'px';
        node.style.top = point.y + 'px';
      }} onLostPointerCapture={() => {
        drag.current = null;
        const node = dialog.current!;
        save({ x: node.offsetLeft, y: node.offsetTop });
      }}>{mini && <DotsSix />}<strong>{mini ? video.title : 'Market TV'}</strong></span>
      <a href={watchUrl(video)} target="_blank" rel="noopener noreferrer" aria-label="Open on YouTube">
        {mini ? 'YouTube' : 'Open on YouTube'}</a>
      <button aria-label={mini ? 'Restore' : 'Minimize'} onClick={() => minimize(!mini)}>
        {mini ? <ArrowsOutSimple /> : <ArrowsInSimple />}</button>
      <button aria-label="Close player" onClick={close}><X /></button>
    </header>
    <Embed video={video} />
    {!mini && <div className="tv-info">
      <h2>{video.title}</h2><ChannelInfo video={video} />
      {related.length > 1 && <><h3>Related videos</h3>
        <div className="tv-related">{related.filter(v => v.videoId !== video.videoId).slice(0, 4).map(v =>
          <button key={v.videoId} onClick={() => choose(v)}><img loading="lazy" src={v.thumbnailUrl} alt="" />{v.title}</button>)}</div></>}
    </div>}
  </dialog>;
}

export function YoutubePlayerProvider({ children }: { children: ReactNode }) {
  const [selection, select] = useState<Selection>();
  const [saved, save] = useRemembered<string[]>('marketTv.saved', raw => Array.isArray(raw)
    ? raw.filter(id => typeof id === 'string' && /^[\w-]{11}$/.test(id)).slice(0, 100) : undefined, []);
  const play = useCallback((video: Video, items: Video[]) => {
    const score = (v: Video) => v.relatedSymbols?.some(s => video.relatedSymbols?.includes(s)) ? 3
      : v.categories?.some(c => video.categories?.includes(c)) ? 2 : v.channelId === video.channelId ? 1 : 0;
    select({ video, related: [video, ...items.filter(v => v.videoId !== video.videoId)
      .sort((a, b) => score(b) - score(a)).slice(0, 8)] });
  }, []);
  const context = useMemo(() => ({ play, saved, toggle: (id: string) => save(list => list.includes(id)
    ? list.filter(key => key !== id) : [id, ...list].slice(0, 100)) }), [play, saved, save]);
  return <PlayerContext.Provider value={context}>
    {children}
    {selection && <PlayerWindow key={selection.video.videoId} selection={selection} close={() => select(undefined)}
      choose={video => play(video, selection.related)} />}
  </PlayerContext.Provider>;
}
