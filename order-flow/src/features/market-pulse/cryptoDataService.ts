import { quoteTimestamp } from './quoteFreshness';
import { loadSpotCatalog } from './spotMarketDataService';
import type { ChartPoint } from './marketTypes';
import { getSpotJson, number, object } from './spotMarketTransport';

const coinIds = new Map(Object.entries({
  BTC: 'bitcoin', ETH: 'ethereum', USDT: 'tether', BNB: 'binancecoin', USDC: 'usd-coin', XRP: 'ripple',
  SOL: 'solana', TRX: 'tron', HYPE: 'hyperliquid', ZEC: 'zcash', DOGE: 'dogecoin', LINK: 'chainlink',
}));
export const defaultCryptoAssets = [...coinIds.keys()];
export const cryptoSearchName = (asset: string) => coinIds.get(asset) ?? (asset === 'ADA' ? 'cardano' : '');
const coinGeckoUrl = 'https://api.coingecko.com/api/v3';

export function hasUsdCryptoHistory(asset: string) {
  return coinIds.has(asset);
}

export async function loadUsdCryptoHistory(asset: string, daily: boolean, signal: AbortSignal): Promise<ChartPoint[]> {
  const id = coinIds.get(asset);
  if (!id) return [];
  const { prices } = object(await getSpotJson(`${coinGeckoUrl}/coins/${encodeURIComponent(id)}/market_chart?vs_currency=usd&days=${daily ? 180 : 1}`, signal));
  if (!Array.isArray(prices)) throw new Error('Invalid CoinGecko USD history');
  return prices.flatMap((point) => {
    if (!Array.isArray(point)) return [];
    const time = quoteTimestamp(number(point[0])), value = number(point[1]);
    return time !== null && value !== null && value > 0 ? [{ timestamp: new Date(time).toISOString(), value }] : [];
  });
}

export async function loadUsdCryptoMetadata(assets: readonly string[], signal: AbortSignal) {
  const known = assets.flatMap((asset) => {
    const id = asset === 'ADA' ? 'cardano' : coinIds.get(asset);
    return id ? [{ asset, id }] : [];
  });
  const ids = new Map(known.map(({ id, asset }) => [id, asset]));
  const query = new URLSearchParams({ ids: [...ids.keys()].join(','), vs_currency: 'usd' });
  const data = await getSpotJson(`${coinGeckoUrl}/coins/markets?${query}`, signal);
  if (!Array.isArray(data)) throw new Error('Invalid CoinGecko market metadata.');
  return new Map(data.flatMap((row) => {
    const { id, market_cap, image } = object(row);
    const asset = typeof id === 'string' ? ids.get(id) : undefined;
    const cap = number(market_cap);
    return asset ? [[asset, { cap: cap !== null && cap > 0 ? cap : null,
      image: typeof image === 'string' && /^https:\/\/(?:[a-z0-9-]+\.)*coingecko\.com\//i.test(image) ? image : undefined }] as const] : [];
  }));
}
export interface CryptoQuote {
  value: number;
  timestamp: number;
  change24h: number | null;
}

export interface CryptoDataService {
  loadAssets(signal: AbortSignal): Promise<string[]>;
  loadQuotes(assets: string[], signal: AbortSignal): Promise<Map<string, CryptoQuote>>;
}

async function loadPrices(assets: string[], lookup: 'ids' | 'symbols', signal: AbortSignal) {
  const quotes = new Map<string, CryptoQuote>();
  if (!assets.length) return quotes;
  const keys = assets.map((asset) => lookup === 'ids' ? coinIds.get(asset)! : asset.toLowerCase());
  const query = new URLSearchParams({ [lookup]: keys.join(','), vs_currencies: 'usd',
    include_24hr_change: 'true', include_last_updated_at: 'true' });
  const response = await fetch(`${coinGeckoUrl}/simple/price?${query}`, { signal });
  if (!response.ok) throw new Error('USD crypto quotes unavailable.');
  const data = object(await response.json());
  assets.forEach((asset, index) => {
    const raw = object(data[keys[index]]);
    const value = number(raw.usd);
    const seconds = number(raw.last_updated_at);
    const timestamp = seconds === null ? null : quoteTimestamp(seconds * 1_000);
    if (value !== null && value > 0 && timestamp !== null) {
      quotes.set(asset, { value, timestamp, change24h: number(raw.usd_24h_change) });
    }
  });
  return quotes;
}

export const cryptoDataService: CryptoDataService = {
  async loadAssets(signal) {
    const catalog = await loadSpotCatalog(signal);
    return [...new Set(catalog.map(({ asset }) => asset.toUpperCase()))];
  },
  async loadQuotes(assets, signal) {
    const [known, additional] = await Promise.all([
      loadPrices(assets.filter((asset) => coinIds.has(asset)), 'ids', signal),
      loadPrices(assets.filter((asset) => !coinIds.has(asset)), 'symbols', signal),
    ]);
    return new Map([...known, ...additional]);
  },
};
