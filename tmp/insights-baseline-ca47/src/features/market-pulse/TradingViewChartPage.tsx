import { useEffect, useState } from 'react';
import { OverviewChart } from '@/components/market-pulse/OverviewChart';
import { upstoxQuoteRow } from '@/components/market-pulse/UpstoxQuoteRow';
import { chartSlots, useChartWorkspace } from './chartWorkspace';
import { ChartAttribution } from './DetailChart';
import { indexRows, parseBars, useIndexResource, useMarketResource, type IndexDefinition } from './indexDataService';
import type { IndexInterval } from './indexModel';
import type { OverviewInstrument } from './overviewChartData';
import { loadSpotCatalog } from './spotMarketDataService';
import { upstoxDataService } from './upstoxDataService';
import { useUpstoxMarket } from './useUpstoxMarket';

const loadMarkets = (_key: string, signal: AbortSignal) => loadSpotCatalog(signal);

export default function TradingViewChartPage({ catalog }: { catalog: IndexDefinition[] }) {
  const [selection, setSelection] = useState<{ id: string; timeframe: IndexInterval }>();
  const [now, setNow] = useState(Date.now);
  const workspace = useChartWorkspace('marketPulse:tradingViewWorkspace:v1', true);
  const spot = useMarketResource('spot', loadMarkets);
  const market = useUpstoxMarket(upstoxDataService, 0, now, 'indices');

  useEffect(() => {
    const previous = document.title;
    document.title = 'TradingView Chart | Market Pulse';
    const timer = setInterval(() => setNow(Date.now()), 5_000);
    return () => {
      document.title = previous;
      clearInterval(timer);
    };
  }, []);

  const sharedNifty = catalog.some(({ id, sharedCandles }) => id === 'nifty-50' && sharedCandles);
  const tryDaily = !selection && sharedNifty && market.historyLoaded && !market.history.candles.length;
  const daily = useIndexResource(tryDaily ? '/nifty-50/daily' : null, parseBars, 300_000);
  const indices = indexRows(catalog, market.rows).map((row): OverviewInstrument => {
    const { id, label, group } = row;
    return id === 'nifty-50' && sharedNifty
      ? { id, label, kind: 'nifty', row, daily: tryDaily ? daily : undefined, unit: 'points', precision: 2 }
      : { id, label, kind: 'index', nseSession: group === 'indian', unit: row.quote?.unit ?? 'points',
        precision: 2, quote: upstoxQuoteRow(row, { loading: !market.quotesLoaded }) };
  });
  const pairs = (spot.value ?? []).filter((pair) => pair.history && pair.candleIntervals.length);
  const crypto = pairs.map((pair): OverviewInstrument => ({
    id: pair.pair, label: pair.asset + '/' + pair.quoteCurrency, kind: 'spot', market: pair,
    unit: pair.quoteCurrency, precision: pair.pricePrecision ?? 2,
  }));
  const instruments = [...indices, ...crypto];
  const primary = crypto.find((item) => item.kind === 'spot' && item.market.primary) ?? crypto[0];
  const preferSpot = tryDaily && !daily.loading && !daily.value?.length;
  const instrument = instruments.find(({ id }) => id === selection?.id)
    ?? (preferSpot ? primary : undefined) ?? indices.find(({ id }) => id === 'nifty-50') ?? primary ?? indices[0];
  const timeframe = selection?.timeframe ?? (instrument?.kind === 'spot' ? '15m' : tryDaily ? '1D' : '5m');
  const select = (id: string) => {
    const pair = pairs.find((item) => item.pair === id);
    setSelection({ id, timeframe: pair && !pair.candleIntervals.some((value) => value === timeframe) ? '15m' : timeframe });
  };
  const workspaceInstruments = Object.fromEntries(chartSlots.map((slot) => [slot,
    instruments.find(({ id }) => id === workspace.slots[slot].instrument?.id)]));

  return <main className="mp-app mp-market-detail mp-tv">
    <div className="mp-nifty-analysis mp-detail-chart">
      {instrument ? <OverviewChart {...{ instruments, instrument, select, timeframe, market, now,
        workspace, workspaceInstruments }} onTimeframe={(next) => setSelection({ id: instrument.id, timeframe: next })} /> : <p role="status">{spot.loading ? 'Loading instruments...' : 'No chart instruments available.'}</p>}
      {instrument && <ChartAttribution />}
    </div>
  </main>;
}
