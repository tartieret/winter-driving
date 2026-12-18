import { describe, expect, it } from 'vitest';
import { SHADE_COLOUR, SHADE_RAMP, shadeAmount, shadeColours } from './shade';

const ranges = [{ road: 'a', stationStart: 100, stationEnd: 200 }];

describe('shaded corners', () => {
  it('is full inside a range and fades out linearly over the ramp on the same road only', () => {
    expect(shadeAmount(ranges, 'a', 150)).toBe(1);
    expect(shadeAmount(ranges, 'a', 100)).toBe(1);
    expect(shadeAmount(ranges, 'a', 100 - SHADE_RAMP / 2)).toBeCloseTo(0.5, 12);
    expect(shadeAmount(ranges, 'a', 200 + SHADE_RAMP)).toBe(0);
    expect(shadeAmount(ranges, 'a', 0)).toBe(0);
    expect(shadeAmount(ranges, 'b', 150)).toBe(0);
    expect(shadeAmount([], 'a', 150)).toBe(0);
  });

  it('gives white in the sun and the shade colour in full shade', () => {
    const colours = shadeColours(ranges, [0, 150], () => 'a');
    expect(Array.from(colours.subarray(0, 3))).toEqual([1, 1, 1]);
    expect(colours[3]).toBeCloseTo(SHADE_COLOUR[0], 6);
    expect(colours[4]).toBeCloseTo(SHADE_COLOUR[1], 6);
    expect(colours[5]).toBeCloseTo(SHADE_COLOUR[2], 6);
  });
});
