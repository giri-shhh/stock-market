import type { CountryMarket, MarketRegion } from './indicesMarkets';

export interface Point { x: number; y: number }
export interface MapSize { width: number; height: number }
export interface MapCamera extends Point { zoom: number }

const world = { width: 1000, height: 560 };
const worldCamera = { x: world.width / 2, y: world.height / 2, zoom: 1 };
const regionBounds = {
  americas: [14, 26, 446, 534],
  europe: [433, 33, 666, 224],
  'asia-pacific': [620, 68, 984, 510],
} as const;
export const maxMapZoom = 8;

export function mapScale(size: MapSize) {
  return Math.min(size.width / world.width, size.height / world.height);
}

export function constrainCamera(camera: MapCamera, size: MapSize): MapCamera {
  const zoom = Math.min(maxMapZoom, Math.max(1, camera.zoom));
  const scale = mapScale(size) * zoom;
  const limit = (center: number, screen: number, extent: number) => {
    const margin = Math.min(screen / scale, extent) / 2;
    return Math.min(extent - margin, Math.max(margin, center));
  };
  return { zoom, x: limit(camera.x, size.width, world.width), y: limit(camera.y, size.height, world.height) };
}

export function regionCamera(region: MarketRegion, size: MapSize): MapCamera {
  if (region === 'all') return worldCamera;
  const [left, top, right, bottom] = regionBounds[region];
  const zoom = Math.min(size.width * .88 / (right - left), size.height * .88 / (bottom - top)) / mapScale(size);
  return constrainCamera({ x: (left + right) / 2, y: (top + bottom) / 2, zoom }, size);
}

export function moveCamera(camera: MapCamera, size: MapSize, from: Point, to: Point, ratio = 1) {
  const zoom = Math.min(maxMapZoom, Math.max(1, camera.zoom * ratio));
  const scale = mapScale(size);
  const position = (center: number, length: number, before: number, after: number) =>
    center + (before - length / 2) / (scale * camera.zoom) - (after - length / 2) / (scale * zoom);
  return constrainCamera({
    x: position(camera.x, size.width, from.x, to.x),
    y: position(camera.y, size.height, from.y, to.y), zoom,
  }, size);
}

export function screenPoint(anchor: readonly [number, number], camera: MapCamera, size: MapSize): Point {
  const scale = mapScale(size) * camera.zoom;
  return { x: (anchor[0] - camera.x) * scale + size.width / 2, y: (anchor[1] - camera.y) * scale + size.height / 2 };
}

export const calloutWidth = 156;
export const calloutHeight = 48;
const edge = 8;
type Marker = Point & { country: CountryMarket };
export type Callout = Marker & { left: number; top: number; lineX: number; lineY: number };

export function mapCallouts(markers: Marker[], selected: CountryMarket['code'], size: MapSize, zoom: number) {
  const visible = markers.filter(({ x, y }) => x >= edge && x <= size.width - edge
    && y >= edge && y <= size.height - edge);
  const priority = [...visible].sort((a, b) => Number(b.country.code === selected) - Number(a.country.code === selected));
  const limit = size.width < 420 ? 1 : size.width < 680 && zoom < 1.8 ? 3 : 5;
  const callouts: Callout[] = [];
  for (const marker of priority) {
    if (callouts.length >= limit) break;
    const { x, y, country } = marker;
    const above = y - calloutHeight - 26;
    const below = y + 26;
    const left = x - calloutWidth + 22;
    const right = x - 22;
    const preferred: [number, number] = country.code === 'IN' ? [x - calloutWidth / 2, below]
      : [country.code === 'US' || country.code === 'GB' ? left : x + 30, above];
    for (const [targetX, targetY] of [preferred, [left, above], [right, above], [left, below], [right, below]]) {
      const box = {
        left: Math.max(edge, Math.min(size.width - calloutWidth - edge, targetX)),
        top: Math.max(edge, Math.min(size.height - calloutHeight - edge, targetY)),
      };
      if (callouts.some((other) => Math.abs(other.left - box.left) < calloutWidth + edge
        && Math.abs(other.top - box.top) < calloutHeight + edge)) continue;
      if (visible.some((point) => (country.code !== selected || point === marker)
        && point.x > box.left - edge && point.x < box.left + calloutWidth + edge
        && point.y > box.top - edge && point.y < box.top + calloutHeight + edge)) continue;
      callouts.push({ ...marker, ...box,
        lineX: Math.max(box.left + 10, Math.min(box.left + calloutWidth - 10, x)),
        lineY: y < box.top ? box.top : box.top + calloutHeight });
      break;
    }
  }
  return callouts;
}
