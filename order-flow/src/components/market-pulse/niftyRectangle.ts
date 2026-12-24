import type { DrawingAnchor, DrawingPoint, TrendLine } from './niftyTrendLines';

export interface Rectangle extends TrendLine { kind: 'rectangle' }

// Each corner owns a time index and a price index, even after crossing the opposite corner.
export const rectangleCorners = { 'a-a': [0, 0], 'a-b': [0, 1], 'b-a': [1, 0], 'b-b': [1, 1] } as const;
export type RectangleHandle = keyof typeof rectangleCorners;
export const rectangleHandles = Object.keys(rectangleCorners) as RectangleHandle[];

export function hasArea([a, b]: Rectangle['anchors']) {
  return a.time !== b.time && a.price !== b.price;
}

export function moveRectangleCorner(rectangle: Rectangle, handle: RectangleHandle, { time, price }: DrawingAnchor): Rectangle {
  const [timeIndex, priceIndex] = rectangleCorners[handle];
  const anchors: Rectangle['anchors'] = [{ ...rectangle.anchors[0] }, { ...rectangle.anchors[1] }];
  anchors[timeIndex].time = time;
  anchors[priceIndex].price = price;
  return { ...rectangle, anchors };
}

export function rectangleBounds([a, b]: [DrawingPoint, DrawingPoint]) {
  return { left: Math.min(a.x, b.x), right: Math.max(a.x, b.x), top: Math.min(a.y, b.y), bottom: Math.max(a.y, b.y) };
}

