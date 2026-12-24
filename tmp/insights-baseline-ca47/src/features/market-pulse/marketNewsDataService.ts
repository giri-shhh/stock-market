import type { MarketNews, NewsCatalyst, NewsImpact } from './marketTypes';
import { object } from './spotMarketTransport';

export interface MarketNewsEdition {
  articles: MarketNews[];
  featured?: MarketNews[];
  catalysts?: NewsCatalyst[];
}

export interface MarketNewsDataService {
  loadTopNews(signal: AbortSignal, size?: number): Promise<MarketNews[]>;
  loadEdition?(signal: AbortSignal, size?: number): Promise<MarketNewsEdition>;
}

function cleanText(value: unknown) {
  return typeof value === 'string' ? value.trim() || undefined : undefined;
}

export function impactOf(value: unknown): NewsImpact {
  const impact = cleanText(value)?.toUpperCase();
  return impact === 'HIGH' || impact === 'MEDIUM' || impact === 'LOW' ? impact : 'UNKNOWN';
}

function articleLink(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' || url.protocol === 'http:') return url.href;
  } catch { /* Articles without a usable URL are displayed as text. */ }
}

function parseArticle(value: unknown): MarketNews | null {
  const { id, title, publishedAt, source, articleUrl, description, snippet, imageUrl, category, entities,
    rawMetadata, impact } = object(value);
  if (typeof id !== 'string' || !id || typeof title !== 'string' || !title.trim()
    || typeof publishedAt !== 'string' || !Number.isFinite(Date.parse(publishedAt))) return null;

  const listings = Array.isArray(entities) ? entities.map(object) : [];
  const sourceCountries = object(rawMetadata).country;
  const countries = new Set<string>();
  for (const value of [...(Array.isArray(sourceCountries) ? sourceCountries : [sourceCountries]),
    ...listings.map(({ country }) => country)]) {
    const country = cleanText(value)?.toUpperCase();
    if (country) countries.add(country);
  }
  if (listings.some(({ exchange }) => /^(NSE|BSE|XNSE|XBOM)$/i.test(cleanText(exchange) ?? ''))) countries.add('IN');
  const tickers = new Set<string>();
  for (const { symbol } of listings) {
    const ticker = cleanText(symbol)?.toUpperCase();
    if (ticker) tickers.add(ticker);
  }

  return {
    id, headline: title.trim(), timestamp: publishedAt,
    source: cleanText(source), url: articleLink(articleUrl), imageUrl: articleLink(imageUrl),
    summary: cleanText(description) ?? cleanText(snippet), category: cleanText(category)?.toUpperCase(),
    countries: [...countries], tickers: [...tickers], impact: impactOf(impact),
  };
}

function parseArticles(values: unknown[]) {
  return values.map(parseArticle).filter((article) => article !== null);
}

function parseCatalysts(values: unknown): NewsCatalyst[] {
  if (!Array.isArray(values)) return [];
  return values.flatMap((value: unknown) => {
    const row = object(value);
    const instrument = cleanText(row.instrument);
    const reason = cleanText(row.reason);
    const direction = cleanText(row.direction)?.toUpperCase();
    return instrument && reason && (direction === 'POSITIVE' || direction === 'NEGATIVE' || direction === 'MIXED')
      ? [{ instrument, reason, direction }] : [];
  });
}

async function loadNewsEdition(signal: AbortSignal, size = 5): Promise<MarketNewsEdition> {
  const response = await fetch(`/api/market-news/latest?size=${size}`, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
  });
  if (!response.ok) throw new Error('Market news unavailable');
  const data: unknown = await response.json();
  const edition = object(data);
  const rows = Array.isArray(data) ? data : edition.articles;
  if (!Array.isArray(rows)) throw new Error('Invalid market news response');
  const articles = parseArticles(rows);
  const featured = Array.isArray(edition.featured) ? parseArticles(edition.featured) : [];
  if (rows.length && !articles.length && !featured.length) throw new Error('Invalid market news articles');
  return { articles, featured, catalysts: parseCatalysts(edition.catalysts) };
}

export const marketNewsDataService: MarketNewsDataService = {
  async loadTopNews(signal, size = 5) {
    return (await loadNewsEdition(signal, size)).articles;
  },
  loadEdition: loadNewsEdition,
};
