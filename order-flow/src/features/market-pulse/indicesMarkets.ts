import type { IndexDefinition } from './indexDataService';
import type { upstoxIndexList, UpstoxRow } from './useUpstoxMarket';
import { formatSigned } from './marketFormat';

export const marketRegions = {
  all: 'All markets',
  americas: 'Americas',
  europe: 'Europe',
  'asia-pacific': 'Asia Pacific',
} as const;
export type MarketRegion = keyof typeof marketRegions;

// ISO 3166-1 alpha-2. Anchors use the projection and coordinate space of indicesWorld.json.
const countries = {
  IN: { name: 'India', region: 'asia-pacific', benchmark: 'nifty-50', anchor: [711, 236] },
  US: { name: 'United States', region: 'americas', benchmark: 'spx', anchor: [251, 176] },
  GB: { name: 'United Kingdom', region: 'europe', benchmark: 'ftse', anchor: [495, 118] },
  DE: { name: 'Germany', region: 'europe', benchmark: 'dax', anchor: [524, 128] },
  JP: { name: 'Japan', region: 'asia-pacific', benchmark: 'nikkei-225', anchor: [854, 184] },
} as const;
export type CountryCode = keyof typeof countries;

const indexCountries: Record<typeof upstoxIndexList[number]['id'], CountryCode> = {
  'nifty-50': 'IN', 'bank-nifty': 'IN', sensex: 'IN', 'india-vix': 'IN',
  'nifty-midcap-100': 'IN', 'nifty-smallcap-100': 'IN', 'gift-nifty': 'IN',
  'nifty-next-50': 'IN', 'nifty-500-value-50': 'IN', 'nifty-it': 'IN', 'nifty-fmcg': 'IN',
  'nifty-pharma': 'IN', 'nifty-metal': 'IN', 'nifty-oil-and-gas': 'IN', 'nifty-auto': 'IN', 'fin-nifty': 'IN',
  spx: 'US', ndx: 'US', ftse: 'GB', dax: 'DE', 'nikkei-225': 'JP',
};

export interface IndexMarket {
  index: IndexDefinition;
  row: UpstoxRow;
  label: string;
}

export type CountryMarket = typeof countries[CountryCode] & {
  code: CountryCode;
  indices: IndexMarket[];
  benchmarkMarket?: IndexMarket;
};

export function countryMarkets(catalog: IndexDefinition[], rows: UpstoxRow[]): CountryMarket[] {
  const quotes = new Map(rows.map((row) => [row.id, row]));
  const grouped = new Map<CountryCode, IndexMarket[]>();
  for (const index of catalog) {
    const { id, label, group } = index;
    const code = Object.hasOwn(indexCountries, id) ? indexCountries[id as keyof typeof indexCountries]
      : group === 'indian' ? 'IN' : undefined;
    if (!code) continue;
    const market = {
      index, label: id === 'spx' ? 'S&P 500' : label,
      row: quotes.get(id) ?? { id, label, group, status: 'Unavailable' as const },
    };
    const indices = grouped.get(code);
    if (indices) indices.push(market);
    else grouped.set(code, [market]);
  }
  return (Object.keys(countries) as CountryCode[]).flatMap((code) => {
    const indices = grouped.get(code);
    if (!indices) return [];
    const country = countries[code];
    return [{ ...country, code, indices, benchmarkMarket: indices.find(({ index }) => index.id === country.benchmark) }];
  });
}

export function dayMove(market?: IndexMarket) {
  const quote = market?.row.quote;
  return quote?.value == null ? null : quote.sessionChangePercent;
}

export function moveTone(move: number | null) {
  return move === null ? 'unavailable' : move > 0 ? 'gain' : move < 0 ? 'loss' : 'flat';
}

export function dayPercent(move: number | null) {
  return move === null ? '—' : `${formatSigned(move)}%`;
}

export function quoteStatus(market: IndexMarket | undefined, quotesLoaded: boolean) {
  const status = market?.row.status ?? 'Unavailable';
  return status === 'Unavailable' && (!quotesLoaded || market?.row.quote?.freshness === 'LOADING') ? 'Loading' : status;
}

export function marketStateLabel(market?: IndexMarket) {
  const state = market?.row.quote?.marketState;
  return state === 'OPEN' ? 'Market open' : state === 'CLOSED' ? 'Market closed' : state === 'PRE_OPEN' ? 'Pre-open' : null;
}

export const indexSearchAliases: Record<string, string[]> = {
  'nifty-50': ['Nifty', 'NIFTY50'], 'bank-nifty': ['Nifty Bank', 'BANKNIFTY'],
  spx: ['S&P 500', 'SP500', 'GSPC'], ndx: ['Nasdaq 100', 'IXIX'], 'gift-nifty': ['SGX Nifty'],
  'nifty-smallcap-100': ['Nifty SMLCAP 100'],
  'nifty-500-value-50': ['Nifty500 Value 50'], 'fin-nifty': ['FINNIFTY', 'Nifty Financial Services'],
};
