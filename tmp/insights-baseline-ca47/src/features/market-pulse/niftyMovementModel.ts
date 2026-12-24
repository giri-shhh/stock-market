import { priceReturn } from './heatmapHistory';
import type { Constituent, ConstituentCloses } from './indexDataService';
import { istDate } from './marketFormat';
import type { MovementRange } from './niftyMovementRange';
import type { UpstoxQuote } from './upstoxDataService';

export const movementPeriods = ['1D', '1W', '1M'] as const;
export type MovementPeriod = typeof movementPeriods[number];

export interface MovementStock {
  id: string;
  symbol: string;
  name: string;
  sector?: string;
  stockId?: string;
  quote?: Pick<UpstoxQuote, 'value' | 'timestamp' | 'previousClose' | 'sparkline'>
    & { session: string | null; marketState: string };
  performance?: MovementRange;
  change: number | null;
  timestamp: number | null;
  marketState: string;
}

function lookback(session: string, period: '1W' | '1M') {
  const date = new Date(session);
  if (period === '1W') date.setUTCDate(date.getUTCDate() - 7);
  else {
    const day = date.getUTCDate();
    date.setUTCMonth(date.getUTCMonth() - 1, 1);
    const monthEnd = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0));
    date.setUTCDate(Math.min(day, monthEnd.getUTCDate()));
  }
  return date.toISOString().slice(0, 10);
}

export function movementStocks(members: readonly Constituent[], quotes: readonly UpstoxQuote[],
  period: MovementPeriod, history: readonly ConstituentCloses[]): MovementStock[] {
  const byKey = new Map<string, UpstoxQuote>();
  for (const quote of quotes) {
    const key = quote.instrumentKey;
    if (key && quote.value != null && quote.value > 0
      && (quote.timestamp ?? 0) >= (byKey.get(key)?.timestamp ?? 0)) byKey.set(key, quote);
  }
  const closes = [...history].sort((a, b) => b.date.localeCompare(a.date));
  const stocks = new Map<string, MovementStock>();
  for (const member of members) {
    const { instrumentKey, stockId, name, symbol } = member;
    const id = instrumentKey ?? stockId ?? symbol;
    const cached = member.quote;
    const shared = instrumentKey && byKey.get(instrumentKey);
    const useShared = shared && (shared.timestamp ?? 0) >= (cached?.timestamp ?? 0);
    const quote = useShared ? shared : cached;
    const timestamp = quote?.timestamp ?? null;
    const session = quote?.session ?? (timestamp !== null ? istDate.format(timestamp) : null);
    let change = null;
    const target = session && period !== '1D' ? lookback(session, period) : null;
    let start = target ?? session;
    if (quote?.value != null && Number.isFinite(quote.value) && quote.value > 0) {
      if (period === '1D') {
        const percent = useShared ? shared.sessionChangePercent : cached?.changePercent;
        // The constituent endpoint calculates this percentage from Upstox's previous session close.
        change = useShared && shared.previousClose !== undefined
          ? priceReturn(quote.value, shared.previousClose)
          : typeof percent === 'number' && Number.isFinite(percent) && percent > -100 ? percent : null;
      } else if (target && instrumentKey) {
        const baseline = closes.find(({ date, closes }) => date <= target
          && Number.isFinite(closes[instrumentKey]) && closes[instrumentKey] > 0);
        change = priceReturn(quote.value, baseline?.closes[instrumentKey]);
        start = baseline?.date ?? target;
      }
    }
    const previous = stocks.get(id);
    if (!previous || (timestamp ?? 0) > (previous.timestamp ?? 0)
      || (timestamp === previous.timestamp && previous.change === null && change !== null)) {
      stocks.set(id, { id, symbol, name, sector: member.sector,
        stockId: stockId ?? (instrumentKey && `nse-isin-${instrumentKey.slice('NSE_EQ|'.length).toLowerCase()}`),
        quote: quote ? { value: quote.value, timestamp, session, marketState: quote.marketState,
          previousClose: useShared ? shared.previousClose : undefined, sparkline: useShared ? shared.sparkline : undefined } : undefined,
        performance: start && session ? { start, end: session } : undefined,
        change, timestamp, marketState: quote?.marketState ?? 'UNKNOWN' });
    }
  }
  return [...stocks.values()];
}

export function movementBreadth(stocks: readonly MovementStock[]) {
  let advancing = 0;
  let declining = 0;
  let unchanged = 0;
  for (const { change } of stocks) {
    if (change === null || !Number.isFinite(change)) continue;
    if (change > 0) advancing++;
    else if (change < 0) declining++;
    else unchanged++;
  }
  const available = advancing + declining + unchanged;
  return { advancing, declining, unchanged, available, total: stocks.length,
    ratio: declining ? advancing / declining : null,
    net: available ? advancing - declining : null };
}

type Direction = 'loss' | 'gain';
export type MovementTone = Direction | 'flat' | 'unavailable';
export const movementPalette = ['#f53246', '#b22732', '#801620', '#2d2d2d', '#193429', '#086b3d', '#079d51'] as const;
export interface MovementPoint { x: number; y: number }
type Point = MovementPoint;
export interface MovementTileData {
  stock: MovementStock;
  points: Point[];
  tone: MovementTone;
  level: number;
}
interface Cell { x: number; row: number }
interface Vertex extends Point { origin: Point; dx: number; dy: number }

const magnitude = (stock?: MovementStock) => Math.abs(stock?.change ?? 0);
const compareSymbol = (a: MovementStock, b: MovementStock) => a.symbol.localeCompare(b.symbol, 'en') || a.id.localeCompare(b.id, 'en');
const ranked = (a: MovementStock, b: MovementStock) => magnitude(b) - magnitude(a) || compareSymbol(a, b);

function footprint(count: number, rowScale: number) {
  const cells: Cell[] = [];
  const radius = Math.ceil(Math.sqrt(count) * 2);
  for (let row = -radius; row <= radius; row++) {
    for (let x = -radius * 2 + Math.abs((row + 1) % 2); x <= radius * 2; x += 2) cells.push({ x, row });
  }
  return near(cells, { x: 0, row: 0 }, rowScale).slice(0, count);
}

function near(cells: Cell[], center: Cell, rowScale: number) {
  const distance = (cell: Cell) => (cell.x - center.x) ** 2 + ((cell.row - center.row) * rowScale) ** 2;
  return cells.sort((a, b) => distance(a) - distance(b) || Math.abs(a.row) - Math.abs(b.row) || a.row - b.row || a.x - b.x);
}

function touching(a: Cell, b: Cell) {
  const rows = Math.abs(a.row - b.row);
  return rows === 0 ? Math.abs(a.x - b.x) === 2 : rows === 1 && Math.abs(a.x - b.x) === 1;
}

function movementDirections(stocks: readonly MovementStock[]) {
  const losses = stocks.filter(({ change }) => change !== null && change < 0).sort(ranked);
  const gains = stocks.filter(({ change }) => change !== null && change > 0).sort(ranked);
  const neutral = stocks.filter(({ change }) => change === null || change === 0).sort(compareSymbol);
  return { losses, gains, neutral };
}

function directionColors(stocks: readonly MovementStock[], tone: MovementTone) {
  const max = magnitude(stocks[0]);
  const min = magnitude(stocks.at(-1));
  return stocks.map((stock) => ({ stock, tone: stock.change === null ? 'unavailable' as const : tone,
    level: max > min ? Math.round(2 * (magnitude(stock) - min) / (max - min)) : 2 }));
}

export function movementColors(stocks: readonly MovementStock[]) {
  const { losses, gains, neutral } = movementDirections(stocks);
  const colors = [...directionColors(losses, 'loss'), ...directionColors(gains, 'gain'), ...directionColors(neutral, 'flat')];
  return new Map(colors.map(({ stock, tone, level }) => [stock.id, { tone, level }]));
}

function arrange(stocks: readonly MovementStock[], rowScale: number) {
  const { losses, gains, neutral } = movementDirections(stocks);
  const cells = footprint(stocks.length, rowScale);
  const active = cells.slice(0, losses.length + gains.length).sort((a, b) => a.x - b.x || a.row - b.row);
  const left = active.slice(0, losses.length);
  const right = active.slice(losses.length);
  let seam: [Cell, Cell] | undefined;
  let best = Infinity;
  for (const loss of left) {
    for (const gain of right) {
      if (!touching(loss, gain)) continue;
      const priority = Math.abs(loss.row + gain.row) * rowScale + Math.abs(loss.x + gain.x) / 20;
      if (priority < best) { best = priority; seam = [loss, gain]; }
    }
  }
  const center = seam ? { x: (seam[0].x + seam[1].x) / 2, row: (seam[0].row + seam[1].row) / 2 } : { x: 0, row: 0 };
  const groups = [
    { stocks: losses, cells: near(left, center, rowScale), first: seam?.[0], tone: 'loss' },
    { stocks: gains, cells: near(right, center, rowScale), first: seam?.[1], tone: 'gain' },
    { stocks: neutral, cells: cells.slice(active.length), first: undefined, tone: 'flat' },
  ] as const;
  return groups.flatMap(({ stocks, cells, first, tone }) => {
    const ordered = first ? [first, ...cells.filter((cell) => cell !== first)] : cells;
    return directionColors(stocks, tone).map((color, index) => ({ ...color, cell: ordered[index] }));
  });
}

function area(points: Point[]) {
  return points.reduce((sum, point, i) => {
    const next = points[(i + 1) % points.length];
    return sum + (point.x * next.y - next.x * point.y) / 2;
  }, 0);
}

export const movementHexOffsets = [[0, -2], [1, -1], [1, 1], [0, 2], [-1, 1], [-1, -1]] as const;
const clamp = (value: number, limit: number) => Math.max(-limit, Math.min(limit, value));

export function movementLayout(stocks: readonly MovementStock[], rowScale: number) {
  const vertices = new Map<string, Vertex>();
  const max = Math.max(...stocks.map(magnitude), 0);
  const tiles = arrange(stocks, rowScale).map((tile) => ({
    ...tile,
    weight: 1 + (max === 0 ? 0 : 0.85 * Math.sqrt(magnitude(tile.stock) / max)),
    points: movementHexOffsets.map(([dx, dy]) => {
      const x = tile.cell.x + dx, y = tile.cell.row * 3 + dy;
      const key = `${x},${y}`;
      const vertex = vertices.get(key) ?? { x, y, origin: { x, y }, dx: 0, dy: 0 };
      vertices.set(key, vertex);
      return vertex;
    }),
  }));
  const weightSum = tiles.reduce((sum, tile) => sum + tile.weight, 0);
  // Fit the target areas by moving shared vertices. The bounds preserve the original hex grid's edges.
  for (let pass = 0; pass < 48 && max > 0; pass++) {
    for (const vertex of vertices.values()) { vertex.dx = 0; vertex.dy = 0; }
    for (const { points, weight } of tiles) {
      const error = 6 * tiles.length * weight / weightSum - area(points);
      points.forEach((point, i) => {
        const next = points[(i + 1) % 6], previous = points[(i + 5) % 6];
        point.dx += (next.y - previous.y) * error / 2;
        point.dy += (previous.x - next.x) * error / 2;
      });
    }
    for (const vertex of vertices.values()) {
      vertex.x = vertex.origin.x + clamp(vertex.x - vertex.origin.x + 0.045 * vertex.dx, 0.32);
      vertex.y = vertex.origin.y + clamp(vertex.y - vertex.origin.y + 0.045 * vertex.dy, 0.48);
    }
  }
  return tiles.sort((a, b) => a.cell.row - b.cell.row || a.cell.x - b.cell.x);
}

export function movementFill(tone: MovementTone, level: number) {
  if (tone === 'unavailable') return 'var(--mp-control)';
  if (tone === 'flat') return movementPalette[3];
  return movementPalette[tone === 'gain' ? 4 + level : 2 - level];
}
