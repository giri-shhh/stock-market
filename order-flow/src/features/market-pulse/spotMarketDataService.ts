import { parseSpotSnapshot, type SpotMarketSnapshot } from './spotMarketSnapshot';
import { getSpotJson, object, subscribeSpot } from './spotMarketTransport';
import { loadCandleHistory } from './spotHistory';
import type { ChartPoint, MarketRange } from './marketTypes';
import { spotTimeframes } from './tradingViewDataService';

const endpoint = '/api/v1/market/spot';

export interface SpotMarket {
  pair: string;
  asset: string;
  quoteCurrency: string;
  history: boolean;
}

export interface SpotCatalogMarket extends SpotMarket {
  primary: boolean;
  pricePrecision?: number;
  candleIntervals: readonly (typeof spotTimeframes)[number][];
}

export interface SpotMarketDataService<T extends SpotMarket = SpotMarket> {
  loadMarkets(signal: AbortSignal): Promise<T[]>;
  loadHistory(pair: string, range: MarketRange, signal: AbortSignal, now: number): Promise<ChartPoint[]>;
  subscribe(onQuote: (snapshot: SpotMarketSnapshot) => void, onError: () => void): () => void;
}

export async function loadSpotCatalog(signal: AbortSignal) {
  const data = await getSpotJson(endpoint, signal);
  if (!Array.isArray(data)) throw new Error('Invalid spot market catalog.');
  return data.flatMap((value): SpotCatalogMarket[] => {
    const { pair, asset, quoteCurrency, tracked, history, primary, pricePrecision, candleIntervals } = object(value);
    if (tracked !== true || typeof pair !== 'string' || !pair || typeof asset !== 'string' || !asset
      || typeof quoteCurrency !== 'string' || !quoteCurrency) return [];
    const intervals = Array.isArray(candleIntervals)
      ? spotTimeframes.filter((interval) => candleIntervals.includes(interval.toLowerCase()))
      : history === true ? spotTimeframes : [];
    return [{ pair, asset, quoteCurrency, history: history === true, primary: (primary ?? history) === true,
      pricePrecision: typeof pricePrecision === 'number' && Number.isInteger(pricePrecision) && pricePrecision >= 0
        && pricePrecision <= 20 ? pricePrecision : undefined, candleIntervals: intervals }];
  });
}

export const spotMarketDataService: SpotMarketDataService = {
  async loadMarkets(signal) {
    // The existing chart row displays the primary market.
    return (await loadSpotCatalog(signal)).flatMap(({ primary, pair, asset, quoteCurrency, history }) =>
      primary ? [] : [{ pair, asset, quoteCurrency, history }]);
  },
  loadHistory(pair, range, signal, now) {
    return loadCandleHistory(`${endpoint}/${encodeURIComponent(pair)}`, { field: 'pair', value: pair }, range, signal, now);
  },
  subscribe(onQuote, onError) {
    return subscribeSpot(`${endpoint}/stream`, {
      quote: (data) => {
        const snapshot = parseSpotSnapshot(data);
        if (snapshot) onQuote(snapshot);
      },
    }, onError);
  },
};
