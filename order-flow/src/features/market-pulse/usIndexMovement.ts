import { priceReturn } from './heatmapHistory';
import { parseConstituents, type Constituent } from './indexDataService';
import { getSpotJson } from './spotMarketTransport';
import { etDate, getUs } from './usExplorer';
import type { UsPrice } from './usMarket';

export function usIndexId(id: string) {
  if (id === 'ndx') return 'nasdaq-100';
  return ['spx', 'nasdaq-100', 'dow-jones'].includes(id) ? id : null;
}

function memberQuote(row?: UsPrice): Constituent['quote'] {
  if (!row || row.source === 'DISCONNECTED') return null;
  const open = row.session === 'REGULAR';
  const date = row.daily?.timestamp ?? row.lastTrade;
  if (!date || !Number.isFinite(Date.parse(date))) return null;
  const session = etDate(date);
  const useTrade = open && row.lastTrade && etDate(row.lastTrade) === session && row.price != null;
  const value = useTrade ? row.price : row.daily?.close ?? null;
  if (!value || !Number.isFinite(value) || value <= 0) return null;
  return {
    value, previousClose: row.previousClose, changePercent: priceReturn(value, row.previousClose),
    timestamp: row.lastTrade ? Date.parse(row.lastTrade) : null, session,
    marketState: open ? 'OPEN' : 'CLOSED', streaming: false, freshnessMs: 120_000,
  };
}

export async function loadUsMembers(id: string, signal: AbortSignal): Promise<Constituent[]> {
  const members = parseConstituents(await getSpotJson('/api/global-indices?constituents=' + encodeURIComponent(id), signal));
  const batches = [];
  for (let i = 0; i < members.length; i += 100) {
    const symbols = members.slice(i, i + 100).map(member => member.symbol);
    batches.push(getUs<UsPrice[]>('/stocks/snapshots?symbols=' + symbols.join(','), signal));
  }
  // An unavailable batch leaves its tiles gray without suppressing the other returns.
  const results = await Promise.allSettled(batches);
  signal.throwIfAborted();
  const quotes = new Map<string, UsPrice>();
  for (const result of results) {
    if (result.status === 'fulfilled') for (const row of result.value) quotes.set(row.symbol, row);
  }
  if (!quotes.size) throw new Error('US snapshots unavailable');
  return members.map(member => ({
    ...member, currency: 'USD', quote: memberQuote(quotes.get(member.symbol)),
  }));
}
