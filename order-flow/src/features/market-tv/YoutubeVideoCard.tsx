import { ArrowSquareOut, BookmarkSimple, Play, YoutubeLogo } from '@phosphor-icons/react';
import { useContext, useState } from 'react';
import { duration, PlayerContext, stats, watchUrl, type Video } from './youtube';

export function TvHeading() {
  return <><YoutubeLogo weight="fill" aria-label="YouTube" className="tv-logo" />Market TV</>;
}

export function ChannelInfo({ video, showTitle }: { video: Video; showTitle?: boolean }) {
  const [failed, setFailed] = useState(false);
  return <span className="tv-byline">
    {video.channelThumbnail && !failed ? <img loading="lazy" alt="" src={video.channelThumbnail} onError={() => setFailed(true)} />
      : <span className="tv-avatar" aria-hidden>{video.channelName.slice(0, 1)}</span>}
    <span>
      {showTitle && <strong title={video.title}>{video.title}</strong>}
      <span>{video.channelName}</span><small>{stats(video)}</small>
    </span>
  </span>;
}

export function YoutubeVideoCard({ video, videos, grid }: { video: Video; videos: Video[]; grid?: boolean }) {
  const { play, saved, toggle } = useContext(PlayerContext);
  const stored = saved.includes(video.videoId);
  const live = video.liveBroadcastContent === 'live';
  const badge = live ? '● LIVE' : video.liveBroadcastContent === 'upcoming' ? 'Upcoming'
    : video.durationSeconds ? duration(video.durationSeconds) : '';
  return <article className="tv-card">
    <button className="tv-open" aria-label={'Play ' + video.title} onClick={() => play(video, videos)}>
      <span className="tv-thumb">
        <img loading="lazy" alt="" src={video.thumbnailUrl} />
        <span className="tv-play"><Play weight="fill" /></span>
        {badge && <span className={live ? 'tv-badge tv-live' : 'tv-badge'}>{badge}</span>}
      </span>
      {!grid && <strong title={video.title}>{video.title}</strong>}
      <ChannelInfo video={video} showTitle={grid} />
    </button>
    <div className="tv-actions">
      <button aria-label={stored ? 'Remove from Watch Later' : 'Watch Later'} aria-pressed={stored}
        title={stored ? 'Remove from Watch Later' : 'Watch Later'} onClick={() => toggle(video.videoId)}>
        <BookmarkSimple weight={stored ? 'fill' : 'regular'} /></button>
      <a aria-label="Open on YouTube" title="Open on YouTube" href={watchUrl(video)} target="_blank"
        rel="noopener noreferrer"><ArrowSquareOut /></a>
    </div>
  </article>;
}

export function Skeletons() {
  return <>{Array.from({ length: 6 }, (_, i) => <div key={i} className="tv-skeleton" aria-hidden>
    <div className="tv-thumb" /><strong /><small />
  </div>)}</>;
}

export function FeedMessage({ failed, retry, empty }: { failed: boolean; retry(): void; empty?: string }) {
  return <div className="tv-message" role="status">{failed ? <>Market TV is unavailable.
    <button onClick={retry}>Try again</button></> : empty || 'No videos available yet.'}</div>;
}
