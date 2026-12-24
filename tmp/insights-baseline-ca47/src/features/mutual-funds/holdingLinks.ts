import { stockUrl, type StockListing } from '@/features/market-pulse/stockDataService';
import { mutualFundUrl, type FundHolding } from './mutualFundApi';

// NSE shortens company names to fit its listing labels.
const abbreviations = new Map(Object.entries({
  centre: 'cen', depository: 'depo', engineering: 'eng', financial: 'fin', holdings: 'hol',
  infrastructure: 'infra', medicare: 'med', services: 'ser', technology: 'techno', technologies: 'techno',
}));

function companyKey(name: string) {
  return name.toLowerCase().replace(/\(i\)/g, 'india').replace(/&/g, ' and ')
    .replace(/['’.-]/g, '').replace(/[^a-z0-9]+/g, ' ').trim()
    .replace(/ (limited|ltd|l)$/, '').split(' ').map(word => abbreviations.get(word) ?? word).join('');
}

export type HoldingUrl = (item: FundHolding) => string | undefined;

export function holdingLinks(code: number | null, stocks: StockListing[] = []): HoldingUrl {
  const links = new Map<string, string | undefined>();
  for (const stock of stocks) {
    if (!stock.name) continue;
    const key = companyKey(stock.name);
    // The disclosure has no exchange or ISIN. Never choose between competing listings.
    if (key) links.set(key, links.has(key) ? undefined : stockUrl(stock.id));
  }
  return ({ name, instrument, stockSearchId }) => {
    if (!/^(equity|etf)$/i.test(instrument ?? '')) return;
    const direct = links.get(companyKey(name));
    if (direct || !code || !stockSearchId) return direct;
    return mutualFundUrl(code) + '?holding=' + encodeURIComponent(stockSearchId);
  };
}
