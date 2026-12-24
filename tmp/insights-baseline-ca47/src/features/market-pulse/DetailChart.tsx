import { OverviewChart } from '@/components/market-pulse/OverviewChart';
import { useChartWorkspace } from './chartWorkspace';
import type { IndexInterval } from './indexModel';
import type { OverviewInstrument } from './overviewChartData';
import { tradingViewNotice } from './tradingViewChart';
import type { useUpstoxMarket } from './useUpstoxMarket';

export function ChartAttribution() {
  return <small className="mp-chart-credit">
    <a href="https://www.tradingview.com/" target="_blank" rel="noreferrer">{tradingViewNotice}</a>
  </small>;
}

export function DetailChart({ instrument, now, interval, onInterval, market }: {
  instrument: OverviewInstrument; now: number; interval: IndexInterval;
  onInterval: (next: IndexInterval) => void; market?: ReturnType<typeof useUpstoxMarket>;
}) {
  const workspace = useChartWorkspace('marketPulse:detailChartWorkspace:v1', true);
  return <div className="mp-nifty-analysis mp-detail-chart">
    <OverviewChart {...{ instrument, workspace, market, now }} timeframe={interval} onTimeframe={onInterval} />
    <ChartAttribution />
  </div>;
}
