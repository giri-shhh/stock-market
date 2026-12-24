import type { MarketNewsEdition } from './marketNewsDataService';
import type { MarketNews, NewsImpact } from './marketTypes';

export const newsCategories = {
  top: 'Top stories', india: 'India', global: 'Global', earnings: 'Earnings',
  commodities: 'Commodities', crypto: 'Crypto', economy: 'Economy', ipo: 'IPO', technology: 'Technology',
} as const;

type NewsCategory = keyof typeof newsCategories;

export function getNewsFilters(params: URLSearchParams) {
  const category = params.get('category');
  const sort = params.get('sort');
  return {
    category: category && Object.hasOwn(newsCategories, category) ? category as NewsCategory : 'top' as const,
    search: params.get('q') ?? '',
    highImpact: params.get('impact') === 'high',
    sort: sort === 'latest' || sort === 'oldest' ? sort : 'impact',
    watchlistOnly: params.get('watchlist') === '1',
  };
}

export function canonicalArticleUrl(url: string) {
  const canonical = new URL(url);
  canonical.hash = '';
  for (const key of [...canonical.searchParams.keys()]) {
    if (/^(utm_|fbclid$|gclid$)/i.test(key)) canonical.searchParams.delete(key);
  }
  canonical.searchParams.sort();
  return canonical.href;
}

export function bookmarkKey(article: MarketNews) {
  return article.url ? canonicalArticleUrl(article.url) : article.id;
}

export function tickerKey(ticker: string) {
  return ticker.trim().toUpperCase().replace(/\.(?:NS|BO)$/, '');
}

function matchesCategory(article: MarketNews, category: NewsCategory) {
  if (category === 'top') return true;
  if (category === 'india' || category === 'global') {
    const countries = article.countries ?? [];
    const isIndia = (country: string) => country === 'IN' || country === 'IND' || country === 'INDIA';
    return category === 'india' ? countries.some(isIndia) : countries.some((country) => !isIndia(country));
  }
  return article.category === category.toUpperCase();
}

export function storyCategory(article: MarketNews) {
  const key = article.category?.toLowerCase();
  if (!key || key === 'general' || key === 'markets') {
    if (matchesCategory(article, 'india')) return 'India';
    if (matchesCategory(article, 'global')) return 'Global';
    return 'Markets';
  }
  if (Object.hasOwn(newsCategories, key)) return newsCategories[key as NewsCategory];
  return key.replaceAll('_', ' ').replace(/\b\w/g, letter => letter.toUpperCase());
}

const impactRank: Record<NewsImpact, number> = { HIGH: 3, MEDIUM: 2, LOW: 1, UNKNOWN: 0 };

export function selectNews(edition: MarketNewsEdition, filters: ReturnType<typeof getNewsFilters>, watchlist: string[]) {
  const ids = new Set<string>();
  const urls = new Set<string>();
  const preferred = new Set((edition.featured ?? []).map(({ id }) => id));
  const search = filters.search.trim().toLowerCase();
  const matching = [...edition.featured ?? [], ...edition.articles].filter((article) => {
    const tickers = article.tickers ?? [];
    if ((filters.highImpact && article.impact !== 'HIGH') || !matchesCategory(article, filters.category)
      || (filters.watchlistOnly && !tickers.some((ticker) => watchlist.includes(tickerKey(ticker))))
      || (search && !article.headline.toLowerCase().includes(search)
        && !tickers.some((ticker) => ticker.toLowerCase().includes(search)))) return false;

    const url = article.url && canonicalArticleUrl(article.url);
    const seen = ids.has(article.id) || (url && urls.has(url));
    ids.add(article.id);
    if (url) urls.add(url);
    return !seen;
  });
  return matching.sort((a, b) => {
    if (filters.sort === 'impact') {
      const impact = impactRank[b.impact ?? 'UNKNOWN'] - impactRank[a.impact ?? 'UNKNOWN'];
      if (impact) return impact;
      if (preferred.has(a.id) !== preferred.has(b.id)) return preferred.has(a.id) ? -1 : 1;
    }
    return (Date.parse(b.timestamp) - Date.parse(a.timestamp)) * (filters.sort === 'oldest' ? -1 : 1);
  });
}
