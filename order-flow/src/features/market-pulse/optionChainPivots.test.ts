import { expect, it } from 'vitest';
import { traditionalPivots } from './indicators/pivots';
import { pivotStrikeLevels } from './optionChainPivots';

const strikes = (...values: number[]) => values.map((strike) => ({ strike }));

it('maps Traditional support and resistance to the closest listed strikes and skips out-of-range levels', () => {
  const values = traditionalPivots({ high: 110, low: 90, close: 106 });
  const markers = pivotStrikeLevels(strikes(80, 90, 95, 100, 110, 120, 130, 135, 145, 148), values);
  expect(markers.get(110)).toEqual([{ level: 'R1', side: 'resistance', price: 114 }]);
  expect(markers.get(95)).toEqual([{ level: 'S1', side: 'support', price: 94 }]);
  expect(markers.get(80)).toEqual([{ level: 'S2', side: 'support', price: 82 }]);
  expect(markers.has(148)).toBe(false);
  expect(pivotStrikeLevels(strikes(95, 100, 105), undefined).size).toBe(0);
});

it('breaks midpoint ties by side and keeps coincident levels together', () => {
  const symmetric = traditionalPivots({ high: 110, low: 90, close: 100 });
  const markers = pivotStrikeLevels(strikes(85, 95, 105, 115), symmetric);
  expect(markers.get(115)?.map(({ level }) => level)).toEqual(['R1']);
  expect(markers.get(85)?.map(({ level }) => level)).toEqual(['S1']);
  const flat = traditionalPivots({ high: 100, low: 100, close: 100 });
  expect(pivotStrikeLevels(strikes(95, 100, 105), flat).get(100)?.map(({ level }) => level))
    .toEqual(['R1', 'R2', 'R3', 'R4', 'R5', 'S1', 'S2', 'S3', 'S4', 'S5']);
});
