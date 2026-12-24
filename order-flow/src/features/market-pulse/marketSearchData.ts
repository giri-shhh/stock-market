import { usSearch } from './usMarket';
import { useEffect, useMemo, useState } from 'react';
import { ipoUrl } from '@/features/ipos/ipoApi';
import { mutualFundApi, mutualFundUrl } from '@/features/mutual-funds/mutualFundApi';
import { loadUnderlyingLogos, type UnderlyingLogo } from '@/lib/underlyingLogos';
import { indexUrl, type IndexDefinition } from './indexDataService';
import { indexSearchAliases } from './indicesMarkets';
import { getSpotJson, object } from './spotMarketTransport';
import { parseStocks, stockUrl } from './stockDataService';
import { usStockUrl, watchlistDataService } from './watchlistDataService';

export const searchCategories = { all: 'All', stock: 'Stocks', index: 'Indices', fund: 'Mutual Funds', ipo: 'IPOs' } as const;
export type SearchCategory = keyof typeof searchCategories;
type InstrumentType = Exclude<SearchCategory, 'all'>;

export interface SearchInstrument {
  type: InstrumentType;
  name: string;
  symbol?: string;
  exchange?: string;
  isin?: string;
  aliases?: string[];
  logoKey?: string;
  href: string;
}

const resultLimit = 8;
const suggestionLimit = 5;
const featured = ['/stocks/nse-hdfcbank', '/stocks/nse-reliance', '/indices/nifty-50', '/indices/sensex'];

export function rankInstruments(entries: SearchInstrument[], query: string, category: SearchCategory) {
  const term = query.trim().toLowerCase();
  const candidates = entries.filter(({ type }) => category === 'all' || type === category);
  if (!term) {
    const preferred = featured.flatMap((href) => candidates.find((entry) => entry.href === href) ?? []);
    const ipo = candidates.find((entry) => entry.type === 'ipo');
    if (ipo) preferred.push(ipo);
    return [...preferred, ...candidates.filter((entry) => !preferred.includes(entry))].slice(0, suggestionLimit);
  }

  return candidates.map((entry) => {
    const symbol = entry.symbol?.toLowerCase();
    const fields = [entry.name, ...(entry.aliases ?? [])].map((field) => field.toLowerCase());
    if (symbol) fields.push(symbol);
    const rank = symbol === term ? 0 : fields.some((field) => field.startsWith(term)) ? 1
      : fields.some((field) => field.includes(term)) || entry.type === 'fund' ? 2 : 3;
    return { entry, rank };
  }).filter(({ rank }) => rank < 3)
    .sort((a, b) => a.rank - b.rank)
    .slice(0, resultLimit).map(({ entry }) => entry);
}

async function loadIndianStocks(path: string, signal: AbortSignal) {
  const { listings, partial } = object(await getSpotJson(path, signal));
  if (typeof partial !== 'boolean') throw new Error('Invalid stock catalog');
  const entries = parseStocks(listings).filter((row) => row.status === 'SUPPORTED').map((row): SearchInstrument => ({
    type: 'stock', name: row.name || row.symbol, symbol: row.symbol, exchange: row.exchange, isin: row.isin,
    href: stockUrl(row.id),
  }));
  return { entries, partial };
}

async function loadUsStocks(_request: string, signal: AbortSignal) {
  if (_request !== 'watchlist') {
    const assets = await usSearch(_request, signal).catch(() => []);
    if (assets.length) return assets.map(({ symbol, name, exchange }): SearchInstrument => ({
      type: 'stock', name: name || symbol, symbol, exchange: exchange || 'U.S. equity',
      logoKey: symbol.replace('.', '-'), href: usStockUrl(symbol.toLowerCase().replace('.', '-')),
    }));
  }
  const { rows } = await watchlistDataService.load(signal);
  return rows.filter((row) => row.group === 'us-stocks').map((row): SearchInstrument => ({
    type: 'stock', name: row.quote?.name || row.label, symbol: row.label, exchange: row.quote?.exchange || 'U.S. equity',
    logoKey: row.label.replace('.', '-'), href: usStockUrl(row.id),
  }));
}

async function loadIpos(request: string, signal: AbortSignal) {
  const query = request.slice(request.indexOf(':') + 1);
  const data = await getSpotJson(`/api/v1/market/ipos/search?${new URLSearchParams({ q: query })}`, signal);
  if (!Array.isArray(data)) throw new Error('Invalid IPO results');
  return data.flatMap((row: unknown): SearchInstrument[] => {
    const { id, name, symbol } = object(row);
    if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9-]{0,159}$/.test(id)) return [];
    const ticker = typeof symbol === 'string' ? symbol : undefined;
    return [{ type: 'ipo', name: typeof name === 'string' ? name : ticker ?? id, symbol: ticker,
      logoKey: ticker, href: ipoUrl(id) }];
  });
}

async function loadFunds(query: string, signal: AbortSignal) {
  const params = new URLSearchParams({ q: query.slice(0, 120), size: '8', activeOnly: String(!query) });
  const { items } = object(await getSpotJson(`${mutualFundApi}?${params}`, signal));
  if (!Array.isArray(items)) throw new Error('Invalid mutual fund results');
  return items.flatMap((row: unknown): SearchInstrument[] => {
    const { schemeCode, name, fundHouse, isin, reinvestIsin } = object(row);
    if (typeof schemeCode !== 'number' || !Number.isSafeInteger(schemeCode) || schemeCode < 1 || typeof name !== 'string') return [];
    return [{ type: 'fund', name, symbol: String(schemeCode), exchange: typeof fundHouse === 'string' ? fundHouse : undefined,
      aliases: [fundHouse, isin, reinvestIsin].filter((value): value is string => typeof value === 'string'),
      href: mutualFundUrl(schemeCode) }];
  });
}

function indexInstrument({ id, label, exchange }: IndexDefinition): SearchInstrument {
  const aliases = indexSearchAliases[id] ?? [];
  return { type: 'index', name: label, exchange: exchange ?? undefined,
    aliases: [id, id.replaceAll('-', ' '), ...aliases], logoKey: id === 'nifty-50' ? 'NIFTY' : id.replaceAll('-', ''),
    href: indexUrl(id) };
}

export function useSearchSource<T>(request: string | null, load: (request: string, signal: AbortSignal) => Promise<T>,
  delay = 0, refreshMs = 0) {
  const [attempt, setAttempt] = useState(0);
  const key = useMemo(() => ({ request, attempt }), [request, attempt]);
  const [state, setState] = useState<{ key: typeof key; value?: T; failed?: boolean }>();
  useEffect(() => {
    if (key.request === null) return;
    const path = key.request;
    const controller = new AbortController();
    async function read() {
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)]);
      try {
        const value = await load(path, signal);
        signal.throwIfAborted();
        setState({ key, value });
      } catch {
        if (!controller.signal.aborted) {
          setState((previous) => ({ key, failed: true, value: previous?.key === key ? previous.value : undefined }));
        }
      }
    }
    const timer = delay ? setTimeout(() => void read(), delay) : undefined;
    if (!delay) void read();
    const interval = refreshMs ? setInterval(() => void read(), refreshMs) : undefined;
    return () => { clearTimeout(timer); clearInterval(interval); controller.abort(); };
  }, [key, load, delay, refreshMs]);
  const current = state?.key === key ? state : undefined;
  return { value: current?.value, failed: current?.failed ?? false, loading: request !== null && !current,
    retry: () => setAttempt((value) => value + 1) };
}

export interface SearchIndexCatalog {
  catalog: IndexDefinition[];
  loading: boolean;
  failed: boolean;
  retry: () => void;
}

export function useMarketSearch(open: boolean, loadStocks: boolean, query: string, category: SearchCategory,
  indices: SearchIndexCatalog) {
  const [logos, setLogos] = useState<Record<string, UnderlyingLogo>>();
  useEffect(() => {
    if (!open || logos) return;
    let cancelled = false;
    void loadUnderlyingLogos().then((value) => { if (!cancelled) setLogos(value); });
    return () => { cancelled = true; };
  }, [open, logos]);

  const stocksSelected = category === 'all' || category === 'stock';
  const indicesSelected = category === 'all' || category === 'index';
  const iposSelected = category === 'all' || category === 'ipo';
  const fundsSelected = category === 'fund' || (category === 'all' && query.trim().length >= 2);
  const term = query.trim().toLowerCase();
  const indian = useSearchSource(loadStocks ? '/api/v1/market/upstox/stocks/catalog' : null, loadIndianStocks, 0, 3_600_000);
  const us = useSearchSource(loadStocks ? term || 'watchlist' : null, loadUsStocks, term ? 250 : 0);
  const ipos = useSearchSource(open && iposSelected ? `${category}:${term}` : null, loadIpos, term ? 250 : 0);
  const funds = useSearchSource(open && fundsSelected ? term : null, loadFunds, term ? 250 : 0);
  const indianFailed = indian.failed || indian.value?.partial === true;
  const failures = [
    ...(stocksSelected && indianFailed ? ['Indian stocks'] : []),
    ...(stocksSelected && us.failed ? ['U.S. stocks'] : []),
    ...(indicesSelected && indices.failed ? ['indices'] : []),
    ...(iposSelected && ipos.failed ? ['IPOs'] : []),
    ...(fundsSelected && funds.failed ? ['mutual funds'] : []),
  ];
  const loading = (stocksSelected && (!loadStocks || indian.loading || us.loading))
    || (indicesSelected && indices.loading) || (iposSelected && ipos.loading) || (fundsSelected && funds.loading);

  const entries = [
    ...(stocksSelected ? indian.value?.entries ?? [] : []),
    ...(indicesSelected ? indices.catalog.map(indexInstrument) : []),
    ...(iposSelected ? ipos.value ?? [] : []),
    ...(fundsSelected ? funds.value ?? [] : []),
    ...(stocksSelected ? (us.value ?? []).map((row) => row.name === row.symbol && row.logoKey
      ? { ...row, name: logos?.[row.logoKey]?.name ?? row.name } : row) : []),
  ];
  const retry = () => {
    if (stocksSelected && indianFailed) indian.retry();
    if (stocksSelected && us.failed) us.retry();
    if (indicesSelected && indices.failed) indices.retry();
    if (iposSelected && ipos.failed) ipos.retry();
    if (fundsSelected && funds.failed) funds.retry();
  };
  return { results: rankInstruments(entries, term, category), loading, failures, retry };
}
