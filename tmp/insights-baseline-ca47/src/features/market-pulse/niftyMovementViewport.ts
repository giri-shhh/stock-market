import type { MovementGroup } from './niftyMovementGrouping';
import { movementHexOffsets, type MovementPoint, type MovementStock } from './niftyMovementModel';

interface Size { width: number; height: number }
interface Box extends Size, MovementPoint {}
type Cluster = MovementGroup & Size & { tiles: { stock: MovementStock; points: MovementPoint[] }[] };
type PositionedCluster = Cluster & MovementPoint;
export type ClusterLayout = Size & { clusters: PositionedCluster[] };
export type MovementView = MovementPoint & { scale: number };

export const groupedTileWidth = 80;
const tileHeight = 92;
const headingHeight = 34;
const gap = 24;
const padding = 8;

function honeycomb(group: MovementGroup, sortByChange: boolean): Cluster {
  const columns = Math.ceil(Math.sqrt(group.stocks.length * 1.3));
  const rows = Math.ceil(group.stocks.length / columns);
  const stagger = rows > 2 || (rows === 2 && group.stocks.length === columns * 2);
  const tileSpan = (Math.min(columns, group.stocks.length) + (stagger ? .5 : 0)) * groupedTileWidth;
  const width = group.stocks.length === 1 ? Math.max(tileSpan, Math.min(156, group.label.length * 9)) : tileSpan;
  const slots = group.stocks.map((_, index) => {
    const row = Math.floor(index / columns);
    const col = index % columns;
    return { x: (width - tileSpan) / 2 + (col + .5 + (row % 2) * .5) * groupedTileWidth,
      y: headingHeight + (.5 + row * .75) * tileHeight };
  });
  const stocks = sortByChange
    ? [...group.stocks].sort((a, b) => (a.change ?? 0) - (b.change ?? 0))
    : group.stocks;
  // Rank slots across the whole honeycomb so each new row keeps the same left-to-right direction.
  if (sortByChange) slots.sort((a, b) => a.x - b.x || a.y - b.y);
  const tiles = slots.map(({ x, y }, index) => ({ stock: stocks[index], points: movementHexOffsets.map(([dx, dy]) => ({
    x: x + dx * groupedTileWidth / 2, y: y + dy * tileHeight / 4,
  })) }));
  return { ...group, width, height: headingHeight + (1 + (rows - 1) * .75) * tileHeight, tiles };
}

function pack(clusters: Cluster[], limit: number): ClusterLayout {
  const placed: PositionedCluster[] = [];
  for (const cluster of clusters) {
    const candidates = [0, ...placed.map(({ x, width }) => x + width + gap)];
    let x = 0;
    let y = Infinity;
    for (const left of candidates) {
      if (left + cluster.width > limit) continue;
      const top = placed.reduce((bottom, other) => left < other.x + other.width + gap
        && left + cluster.width + gap > other.x ? Math.max(bottom, other.y + other.height + gap) : bottom, 0);
      if (top < y || (top === y && left < x)) { x = left; y = top; }
    }
    placed.push({ ...cluster, x, y });
  }
  return { clusters: placed, width: Math.max(0, ...placed.map(({ x, width }) => x + width)),
    height: Math.max(0, ...placed.map(({ y, height }) => y + height)) };
}

export function clusterLayout(groups: MovementGroup[], viewport: Size, sortByChange = false): ClusterLayout {
  if (!groups.length) return { clusters: [], width: 0, height: 0 };
  const clusters = groups.map((group) => honeycomb(group, sortByChange));
  const min = Math.max(...clusters.map(({ width }) => width));
  const max = clusters.reduce((width, cluster) => width + cluster.width + gap, -gap);
  let best = pack(clusters, min);
  for (let limit = Math.min(max, min + gap); limit > min; limit = Math.min(max, limit + gap)) {
    const layout = pack(clusters, limit);
    if (fitMovementView(layout, viewport).scale > fitMovementView(best, viewport).scale) best = layout;
    if (limit === max) break;
  }
  return best;
}

export function fitMovementView(scene: Size, viewport: Size): MovementView {
  const scale = Math.min(1.25, Math.max(1, viewport.width - padding * 2) / Math.max(1, scene.width),
    Math.max(1, viewport.height - padding * 2) / Math.max(1, scene.height));
  return { scale, x: (viewport.width - scene.width * scale) / 2, y: (viewport.height - scene.height * scale) / 2 };
}

export function clampMovementView(view: MovementView, scene: Size, viewport: Size): MovementView {
  const scale = clampScale(view.scale, scene, viewport);
  const offset = (value: number, spare: number) => {
    const edge = Math.min(padding, Math.abs(spare) / 2);
    const min = spare >= 0 ? edge : spare - edge;
    const max = spare >= 0 ? spare - edge : edge;
    return Math.max(min, Math.min(max, value));
  };
  return { scale, x: offset(view.x, viewport.width - scene.width * scale),
    y: offset(view.y, viewport.height - scene.height * scale) };
}

function clampScale(scale: number, scene: Size, viewport: Size) {
  const fit = fitMovementView(scene, viewport).scale;
  return Math.max(fit * .65, Math.min(Math.max(2.5, fit * 3), scale));
}

export function zoomMovementView(view: MovementView, factor: number, from: MovementPoint, to: MovementPoint,
  scene: Size, viewport: Size): MovementView {
  const scale = clampScale(view.scale * factor, scene, viewport);
  const ratio = scale / view.scale;
  return clampMovementView({ scale, x: to.x - (from.x - view.x) * ratio, y: to.y - (from.y - view.y) * ratio }, scene, viewport);
}

export function revealMovementTile(view: MovementView, tile: Box, scene: Size, viewport: Size): MovementView {
  const reveal = (start: number, size: number, limit: number) => start < 0 ? -start : Math.min(0, limit - (start + size));
  return clampMovementView({ ...view, x: view.x + reveal(tile.x, tile.width, viewport.width),
    y: view.y + reveal(tile.y, tile.height, viewport.height) }, scene, viewport);
}
