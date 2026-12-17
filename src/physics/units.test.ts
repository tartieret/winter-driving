import { describe, expect, it } from 'vitest';
import {
  degreesToRadians,
  kmhToMetresPerSecond,
  metresPerSecondToKmh,
  radiansPerSecondToRpm,
  radiansToDegrees,
  rpmToRadiansPerSecond,
} from './units';

describe('units', () => {
  it('converts speeds', () => {
    expect(kmhToMetresPerSecond(36)).toBeCloseTo(10, 12);
    expect(metresPerSecondToKmh(10)).toBeCloseTo(36, 12);
  });

  it('converts angles', () => {
    expect(degreesToRadians(180)).toBeCloseTo(Math.PI, 12);
    expect(radiansToDegrees(Math.PI / 2)).toBeCloseTo(90, 12);
  });

  it('converts rotation speeds', () => {
    expect(rpmToRadiansPerSecond(60)).toBeCloseTo(2 * Math.PI, 12);
    expect(radiansPerSecondToRpm(Math.PI)).toBeCloseTo(30, 12);
  });
});
