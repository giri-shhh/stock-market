interface StockMove {
  id: string;
  label: string;
  changePercent?: number | null;
}

interface Rectangle {
  x: number;
  y: number;
  width: number;
  height: number;
}

export function validChange(value?: number | null) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function worstRatio(areas: number[], side: number) {
  const sum = areas.reduce((total, area) => total + area, 0);
  const scale = (sum / side) ** 2;
  return Math.max(Math.max(...areas) / scale, scale / Math.min(...areas));
}

function squarify(weights: number[], width: number, height: number): Rectangle[] {
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  const areas = weights.map((weight) => weight / total * width * height);
  const rectangles: Rectangle[] = [];
  let x = 0;
  let y = 0;
  let index = 0;
  while (index < areas.length) {
    const remainingWidth = width - x;
    const remainingHeight = height - y;
    const vertical = remainingWidth >= remainingHeight;
    const side = vertical ? remainingHeight : remainingWidth;
    const row = [areas[index++]];
    while (index < areas.length && worstRatio([...row, areas[index]], side) <= worstRatio(row, side)) {
      row.push(areas[index++]);
    }
    const thickness = index === areas.length ? (vertical ? remainingWidth : remainingHeight)
      : row.reduce((sum, area) => sum + area, 0) / side;
    let offset = 0;
    row.forEach((area, position) => {
      const length = position === row.length - 1 ? side - offset : area / thickness;
      rectangles.push(vertical ? { x, y: y + offset, width: thickness, height: length }
        : { x: x + offset, y, width: length, height: thickness });
      offset += length;
    });
    if (vertical) x += thickness;
    else y += thickness;
  }
  return rectangles;
}

function withMinimum(weights: number[], minimum: number) {
  // Keep small moves distinct as they approach the floor.
  return weights.map((weight) => weight < minimum ? minimum * 0.85 + weight * 0.15 : weight);
}

export function stockTreemap<T extends StockMove>(moves: T[], width: number, height: number) {
  const sorted = moves.map((stock) => ({ stock, change: validChange(stock.changePercent) }))
    .sort((a, b) => (b.change === null ? -1 : Math.abs(b.change)) - (a.change === null ? -1 : Math.abs(a.change))
      || a.stock.label.localeCompare(b.stock.label, 'en') || a.stock.id.localeCompare(b.stock.id, 'en'));
  if (sorted.length === 0 || width <= 0 || height <= 0) return [];

  const largest = Math.abs(sorted[0].change ?? 0);
  const weights = sorted.map(({ change }) => largest ? Math.abs(change ?? 0) / largest : 1);
  let minimum = weights.includes(0) ? 0.005 : 0;
  let rectangles = squarify(withMinimum(weights, minimum), width, height);
  // Raise the floor only when the packed rectangles need more room for a ticker and change.
  while (minimum < 1 && rectangles.some((rect) => rect.width < 46 || rect.height < 32
    || (rect.width < 70 && rect.height < 44))) {
    minimum = Math.min(1, Math.max(0.005, minimum * 1.25));
    rectangles = squarify(withMinimum(weights, minimum), width, height);
  }
  return sorted.map(({ stock, change }, index) => ({ stock, change, ...rectangles[index] }));
}
