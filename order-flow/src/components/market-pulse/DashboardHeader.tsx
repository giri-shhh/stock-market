import { ArrowsClockwise, ChartBar, TrendUp } from '@phosphor-icons/react';
import { quoteTime } from '@/features/market-pulse/marketFormat';
import { marketRanges, type MarketRange } from '@/features/market-pulse/marketTypes';
import { QuoteStatusLegend } from './QuoteFreshness';

export function RangeSelector({ range, onRangeChange, intradayOnly = false, options = marketRanges }: {
  range: MarketRange;
  onRangeChange: (range: MarketRange) => void;
  intradayOnly?: boolean;
  options?: readonly MarketRange[];
}) {
  return (
    <div className="mp-ranges" role="group" aria-label="Chart time range">
      {options.map((option) => (
        <button key={option} type="button" aria-pressed={range === option} disabled={intradayOnly && option !== '1D'}
          title={intradayOnly && option !== '1D' ? 'Upstox history is available for 1D' : undefined}
          onClick={() => onRangeChange(option)}>
          {option}
        </button>
      ))}
    </div>
  );
}

interface HeaderProps {
  range: MarketRange;
  onRangeChange: (range: MarketRange) => void;
  lastRefreshed: string | null;
  loading: boolean;
  onRefresh: () => void;
}

export function DashboardHeader({ range, onRangeChange, lastRefreshed, loading, onRefresh }: HeaderProps) {
  return (
    <header className="mp-header">
      <div className="mp-brand">
        <span className="mp-brand-icon" aria-hidden="true"><ChartBar weight="fill" /><TrendUp weight="bold" /></span>
        <div>
          <h1>Market Pulse</h1>
          <p>Global Markets <span>•</span> Commodities <span>•</span> Currencies</p>
        </div>
      </div>
      <div className="mp-meta">
        <div className="mp-refresh-time" role="status">
          {lastRefreshed && <>Dashboard refreshed at <time dateTime={lastRefreshed}>{quoteTime(lastRefreshed)}</time></>}
          {loading && <small>{lastRefreshed ? 'Refreshing…' : 'Loading dashboard…'}</small>}
        </div>
        <QuoteStatusLegend />
      </div>
      <div className="mp-header-actions">
        <RangeSelector range={range} onRangeChange={onRangeChange} />
        <button className="mp-refresh" type="button" aria-label="Refresh dashboard" aria-disabled={loading}
          onClick={() => { if (!loading) onRefresh(); }}>
          <ArrowsClockwise aria-hidden="true" weight="bold" className={loading ? 'mp-spinning' : undefined} />
        </button>
      </div>
    </header>
  );
}
