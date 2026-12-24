import { Newspaper } from '@phosphor-icons/react';
import type { ReactNode } from 'react';
import { heatmapChange, useHeatmapHistory } from '@/features/market-pulse/heatmapHistory';
import { clock, eventDate, formatValue, newYorkDate } from '@/features/market-pulse/marketFormat';
import type { DashboardSnapshot, MarketRange } from '@/features/market-pulse/marketTypes';
import type { MarketNewsState } from '@/features/market-pulse/useMarketNews';
import { usStockUrl, type WatchlistDataService, type WatchlistRow } from '@/features/market-pulse/watchlistDataService';
import { quoteTimestamp } from '@/features/market-pulse/quoteFreshness';
import { Panel, PanelFeedback } from './Panel';
import { TwelveDataAttribution, watchlistQuoteTime } from './QuotePanel';
import { StockHeatmap } from './StockHeatmap';
import { Skeleton } from './Skeleton';

export function MarketHeatmap({ demo, rows, range, loadHistory, revision, loading, failed, retry }: {
  demo?: DashboardSnapshot;
  rows: WatchlistRow[];
  range: MarketRange;
  loadHistory: WatchlistDataService['history'];
  revision: number;
  loading?: boolean;
  failed?: boolean;
  retry?: () => void;
}) {
  const history = useHeatmapHistory(loadHistory, range, rows.filter(({ quote }) => quote).map(({ id }) => id), revision);
  const provider = rows.find(row => row.feed)?.feed;
  const demoAsOf = quoteTimestamp(demo?.asOf);
  const tiles = demo ? demo.quotes.filter(({ group }) => group === 'us-stocks').map((quote) => ({
    id: quote.id, label: quote.label, href: usStockUrl(quote.id),
    price: formatValue(quote.value, quote.precision, quote.unit), status: 'Unavailable' as const,
    changePercent: heatmapChange(range, quote.sessionChangePercent, quote.value, demoAsOf, demo.history[range][quote.id]),
  })) : rows.map((row) => {
    const { id, label, quote } = row;
    const time = quoteTimestamp(quote?.timestamp);
    const session = time === null ? null : newYorkDate.format(time);
    return {
      id, label, session, name: quote?.name, href: usStockUrl(id), ...watchlistQuoteTime(row),
      price: quote ? formatValue(quote.value, quote.precision, quote.unit) : undefined,
      changePercent: quote ? heatmapChange(range, quote.sessionChangePercent, quote.value, time, history[id]) : null,
    };
  });
  return <StockHeatmap title="US Stock Heatmap" currency="USD" source={demo ? 'Demo data' : provider ? 'Alpaca · ' + provider.toUpperCase() : 'Twelve Data'}
    range={range} tiles={tiles} demoAsOf={demoAsOf} loading={loading && !tiles.length}
    failed={failed} empty={!tiles.some((tile) => tile.price !== undefined)} retry={retry}
    attribution={rows.some((row) => row.quote && !row.feed) && <TwelveDataAttribution />} />;
}

export function NewsPanel({ articles, status, title = 'Top News', accessory, retry }: MarketNewsState & {
  title?: string; accessory?: ReactNode; retry?: () => void;
}) {
  const loading = status === 'loading' && !articles.length;
  return (
    <Panel title={title} icon={<Newspaper weight="duotone" />} className="mp-news" accessory={accessory} busy={loading}>
      <div className="mp-news-body" role="group" aria-label="Headlines" tabIndex={0}>
        {status === 'unavailable' && (
          <PanelFeedback retry={retry}>{articles.length > 0
            ? 'News refresh failed. Showing the last loaded headlines.' : 'Market news is temporarily unavailable.'}</PanelFeedback>
        )}
        {loading || articles.length > 0 ? (
          <ul className="mp-news-list" aria-hidden={loading || undefined}>
            {loading ? ['72%', '86%', '68%', '79%', '76%'].map((width) => (
              <li key={width}>
                <span className="mp-news-thumb"><Skeleton width="100%" height="100%" /></span>
                <div className="mp-news-story"><Skeleton width={width} />
                  <div className="mp-news-meta"><Skeleton width="12ch" height=".6em" /></div>
                </div>
              </li>
            )) : articles.map((article) => (
              <li key={article.id}>
                <span className="mp-news-thumb" aria-hidden="true">
                  <Newspaper size={26} weight="duotone" />
                  {article.imageUrl && (
                    <img key={article.imageUrl} src={article.imageUrl} alt="" loading="lazy"
                      referrerPolicy="no-referrer" onError={(event) => { event.currentTarget.hidden = true; }} />
                  )}
                </span>
                <div className="mp-news-story">
                  {article.url ? <a href={article.url} target="_blank" rel="noopener noreferrer">{article.headline}</a> : article.headline}
                  <div className="mp-news-meta">
                    {article.source && <span>{article.source}</span>}
                    <time dateTime={article.timestamp}>
                      {eventDate.format(new Date(article.timestamp))} {clock.format(new Date(article.timestamp))} IST
                    </time>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        ) : status !== 'unavailable' && <PanelFeedback>No market headlines available.</PanelFeedback>}
      </div>
    </Panel>
  );
}
