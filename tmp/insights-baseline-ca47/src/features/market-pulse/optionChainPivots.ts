import { pivotLevels, type PivotLevel, type PivotValues } from './indicators/pivots';

export interface StrikePivot {
  level: Exclude<PivotLevel, 'P'>;
  side: 'support' | 'resistance';
  price: number;
}

export function pivotStrikeLevels(strikes: readonly { strike: number }[], values: PivotValues | undefined) {
  const levels = new Map<number, StrikePivot[]>();
  // Chain strikes are sorted by the data parser. Do not pin out-of-range levels to the end strikes.
  if (!values || !strikes.length) return levels;
  for (const level of pivotLevels) {
    if (level === 'P') continue;
    const price = values[level];
    if (price < strikes[0].strike || price > strikes[strikes.length - 1].strike) continue;
    const side = level.startsWith('R') ? 'resistance' : 'support';
    let lo = 0, hi = strikes.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (strikes[mid].strike < price) lo = mid + 1;
      else hi = mid;
    }
    const upper = strikes[lo].strike;
    const lower = strikes[lo - 1]?.strike ?? upper;
    const up = upper - price, down = price - lower;
    // At an exact halfway point, keep support on the lower side and resistance on the higher side.
    const strike = down < up || (down === up && side === 'support') ? lower : upper;
    const pivot = { level, side, price } as const;
    const markers = levels.get(strike);
    if (markers) markers.push(pivot);
    else levels.set(strike, [pivot]);
  }
  return levels;
}
