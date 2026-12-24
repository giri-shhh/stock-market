import { Flame } from '@phosphor-icons/react';
import type { ReactNode } from 'react';
import { MarketLink } from '@/components/chrome/MarketLink';
import { SymbolMark } from '@/components/common/SymbolMark';
import { useBox } from '@/features/market-flow/useBox';
import { clock, eventDate, formatSigned, istDate, sessionDateLabel } from '@/features/market-pulse/marketFormat';
import type { MarketRange } from '@/features/market-pulse/marketTypes';
import type { QuoteStatus } from '@/features/market-pulse/quoteFreshness';
import { stockTreemap } from '@/features/market-pulse/stockTreemap';
import { Panel, PanelFeedback } from './Panel';
import { QuoteAsOf, QuoteFreshness, QuoteTooltip } from './QuoteFreshness';
import { Skeleton } from './Skeleton';

interface StockHeatmapTile {
  id: string;
  label: string;
  name?: string;
  changePercent?: number | null;
  price?: string;
  session?: string | null;
  timestamp?: number | null;
  status: QuoteStatus;
  href: string;
}

function StockTile({ stock, change, width, height, x, y, boxWidth, boxHeight, currency, range }:
  ReturnType<typeof stockTreemap<StockHeatmapTile>>[number] & {
    boxWidth: number; boxHeight: number; currency: string; range: MarketRange;
  }) {
  const { label, name, price, session, timestamp, status, href } = stock;
  const percent = change === null ? '—' : `${formatSigned(change)}%`;
  const period = range === '1D' ? 'Session' : range;
  const showLogo = width >= 58 && height >= 64;
  const showPrice = price !== undefined && width >= 78 && height >= (showLogo ? 78 : 46);
  const tone = change === null || change === 0 ? 'flat' : change > 0 ? 'positive' : 'negative';
  return (
    <li className={`mp-heat-${tone}`} style={{
      left: `${x / boxWidth * 100}%`, top: `${y / boxHeight * 100}%`,
      width: `${width / boxWidth * 100}%`, height: `${height / boxHeight * 100}%`,
      backgroundColor: change === null || change === 0 ? undefined
        : `color-mix(in srgb, var(--mp-heat-direction) ${20 + Math.min(Math.abs(change) * 3, 20)}%, var(--mp-control))`,
    }}>
      <QuoteTooltip renderAnchor={(props) => (
        <MarketLink {...props} href={href} className="mp-heat-tile-link"
          aria-label={change === null ? label : `${label}, ${period} change ${percent}`}>
          {showLogo && <span className="mp-heat-logo" aria-hidden="true">
            <SymbolMark symbol={label} size={height >= 92 ? 26 : 22} showTitle={false} />
          </span>}
          <strong>{label}</strong>
          <span className="mp-heat-change">{percent}</span>
          {showPrice && <small>{price}</small>}
        </MarketLink>
      )}>
        <strong>{label}{name && name !== label ? ` · ${name}` : ''}</strong>
        <span>{price === undefined ? 'Price unavailable' : `${price} ${currency}`}</span>
        <span>{period} change {change === null ? 'unavailable' : percent}</span>
        <span>{status}</span>
        <QuoteAsOf timestamp={timestamp} />
        {session && <span>Session <time dateTime={session}>{sessionDateLabel(session)}</time></span>}
      </QuoteTooltip>
    </li>
  );
}

export function StockHeatmap({ title, currency, source, tiles, range, demoAsOf, attribution, loading, failed, empty, retry }: {
  title: string;
  currency: 'INR' | 'USD';
  source: string;
  tiles: StockHeatmapTile[];
  range: MarketRange;
  demoAsOf?: number | null;
  attribution?: ReactNode;
  loading?: boolean;
  failed?: boolean;
  empty?: boolean;
  retry?: () => void;
}) {
  const [boxRef, size] = useBox<HTMLUListElement>();
  const box = size.width && size.height ? size : { width: 300, height: 245 };
  const layout = stockTreemap(tiles, box.width, box.height);
  const statuses = [...new Set(tiles.map((tile) => tile.status))];
  const status = statuses.length > 1 ? 'Mixed statuses' : statuses[0] ?? 'Unavailable';
  const sessions = [...new Set(tiles.flatMap(({ session }) => session ? [session] : []))];
  const session = sessions.length === 1 ? sessions[0] : undefined;
  const times = [...new Set(tiles.filter(({ price }) => price !== undefined).map(({ timestamp }) => timestamp ?? null))];
  const variedTimes = times.filter((time) => time !== null).length > 1;
  const timestamp = demoAsOf ?? (times.length === 1 ? times[0] : null);
  const asOf = timestamp === null ? null : new Date(timestamp);
  const asOfDate = asOf ? istDate.format(asOf) : undefined;
  const headerDate = session ?? asOfDate;
  const dateLabel = headerDate ? sessionDateLabel(headerDate) : undefined;
  const sessionLabel = sessions.length > 1 ? 'Mixed sessions' : headerDate
    ? <time dateTime={headerDate} aria-label={`${session ? 'Session' : 'As of'} ${dateLabel}`}>{dateLabel}</time>
    : 'Session unavailable';
  return (
    <Panel title={title} icon={<Flame weight="fill" />} className="mp-heatmap" busy={loading} accessory={
      <div className="mp-heat-header-meta">
        <small className="mp-heat-meta">
          <span>{currency}{source === 'Demo data' && ' · Demo'}</span>
          {loading ? <Skeleton width="8ch" /> : sessionLabel}
          {loading ? <Skeleton width="6ch" /> : asOf ? <time dateTime={asOf.toISOString()}>
            {session && session !== asOfDate && `${eventDate.format(asOf)} · `}{clock.format(asOf)} IST
          </time> : variedTimes && <span>Times vary</span>}
        </small>
        <QuoteFreshness label={title} source={source} status={status} timestamp={timestamp} session={session}
          asOfUnavailable={variedTimes ? 'Quote times vary' : undefined}
          details={statuses.length > 1 ? `Quote statuses: ${statuses.join(', ')}` : undefined} />
      </div>
    }>
      {loading || tiles.length > 0 ? (
        <ul className={`mp-stock-treemap${loading ? ' mp-treemap-skeleton' : ''}`} ref={boxRef}
          aria-hidden={loading || undefined} aria-label={!loading ? `${range} stock changes` : undefined}>
          {loading ? Array.from({ length: 9 }, (_, index) => (
            <li key={index}><Skeleton width="min(42px, 55%)" /><Skeleton width="min(36px, 48%)" height=".45em" /></li>
          )) : layout.map((tile) => (
            <StockTile key={tile.stock.id} {...tile} boxWidth={box.width} boxHeight={box.height} currency={currency} range={range} />
          ))}
        </ul>
      ) : (
        <div className="mp-heatmap-empty">
          <PanelFeedback retry={failed ? retry : undefined}>
            {failed ? 'Stock quotes are temporarily unavailable.' : 'No stocks available.'}
          </PanelFeedback>
        </div>
      )}
      <div className="mp-heatmap-footer">
        {attribution}
        {!loading && tiles.length > 0 && (failed || empty) && <PanelFeedback retry={failed ? retry : undefined}>
          {failed ? empty ? 'Could not load stock quotes.' : 'Stock quote refresh failed.' : 'No stock quotes available.'}
        </PanelFeedback>}
      </div>
    </Panel>
  );
}
