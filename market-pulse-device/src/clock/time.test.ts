import { describe, expect, it } from 'vitest';
import { createClockReader, handAngles } from './time';

describe('dial', () => {
  it('includes fractional seconds in all three hands', () => {
    const angles = handAngles(15, 30, 15, 500);
    expect(angles.second).toBe(93);
    expect(angles.minute).toBeCloseTo(181.55);
    expect(angles.hour).toBeCloseTo(105.1291667);
  });

  it('wraps at midnight and noon', () => {
    expect(handAngles(23, 59, 59, 999).second).toBeCloseTo(359.994);
    for (const hour of [0, 12]) {
      expect(handAngles(hour, 0, 0, 0)).toEqual({ hour: 0, minute: 0, second: 0 });
    }
  });
});

describe('local time', () => {
  const ist = createClockReader('Asia/Kolkata', '24h');
  const twelve = createClockReader('Asia/Kolkata', '12h');
  it('rolls over the date at local midnight', () => {
    const midnight = Date.parse('2026-12-23T18:30:00Z');
    expect(ist(midnight - 1)).toMatchObject({ time: '23:59', date: 'WED 23 DEC' });
    expect(ist(midnight)).toMatchObject({ time: '00:00', zone: 'IST', date: 'THU 24 DEC' });
    expect(twelve(midnight)).toMatchObject({ time: '12:00', meridiem: 'AM' });
  });

  it('switches meridiem at noon and pads numbers', () => {
    const noon = Date.parse('2026-12-24T06:30:00Z');
    expect(twelve(noon - 1)).toMatchObject({ time: '11:59', meridiem: 'AM' });
    expect(twelve(noon)).toMatchObject({ time: '12:00', meridiem: 'PM' });
    expect(twelve(noon + 3660000).time).toBe('01:01');
    expect(ist(noon + 3660000).time).toBe('13:01');
  });

  it('uses the configured zone even across daylight saving changes', () => {
    const ny = createClockReader('America/New_York', '24h');
    const transition = Date.parse('2026-03-08T07:00:00Z');
    expect(ny(transition - 1).time).toBe('01:59');
    expect(ny(transition).time).toBe('03:00');
    expect(ist(transition).time).toBe('12:30');
  });
});
