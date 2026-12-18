import { describe, expect, it } from 'vitest';
import type { MagicFormulaShape } from './surfaces';
import { SURFACES, magicFormula, magicFormulaBForPeak } from './surfaces';
import { SURFACE_IDS } from './types';

const DEG = Math.PI / 180;

/** Scans x in [0, xMax] in steps of dx and returns the slip and value of the curve's maximum. */
function findPeak(shape: MagicFormulaShape, D: number, xMax: number, dx: number) {
  let xPeak = 0;
  let yPeak = -Infinity;
  for (let i = 0; i * dx <= xMax; i++) {
    const x = i * dx;
    const y = magicFormula(x, shape.B, shape.C, D, shape.E);
    if (y > yPeak) {
      xPeak = x;
      yPeak = y;
    }
  }
  return { xPeak, yPeak };
}

describe('magicFormula', () => {
  it('is zero at zero slip and odd in x', () => {
    expect(magicFormula(0, 10, 1.9, 1, 0.97)).toBe(0);
    expect(magicFormula(-0.07, 10, 1.9, 1, 0.97)).toBeCloseTo(
      -magicFormula(0.07, 10, 1.9, 1, 0.97),
      12,
    );
  });

  it('puts the E = 0 peak where magicFormulaBForPeak says, with value D', () => {
    const B = magicFormulaBForPeak(0.2, 1.3);
    expect(magicFormula(0.2, B, 1.3, 3000, 0)).toBeCloseTo(3000, 9);
  });

  it('rejects shapes without a peak', () => {
    expect(() => magicFormulaBForPeak(0.1, 1)).toThrow(RangeError);
    expect(() => magicFormulaBForPeak(0, 1.3)).toThrow(RangeError);
  });
});

describe('SURFACES (spec 4.3)', () => {
  it('has an entry for every surface id', () => {
    expect(Object.keys(SURFACES).sort()).toEqual([...SURFACE_IDS].sort());
  });

  it('matches the spec 4.2 and 4.3 values', () => {
    expect(SURFACES.dryAsphalt.mu0).toBe(0.95);
    expect(SURFACES.packedSnow.mu0).toBe(0.38);
    expect(SURFACES.dryAsphalt.longitudinal).toEqual({ B: 10, C: 1.9, E: 0.97 });
    expect(SURFACES.packedSnow.longitudinal).toEqual({ B: 5, C: 2.0, E: 1.0 });
    expect(SURFACES.dryAsphalt.lateral.C).toBe(1.3);
    expect(SURFACES.packedSnow.lateral.C).toBe(1.45);
    for (const id of SURFACE_IDS) {
      expect(SURFACES[id].lateral.E).toBe(0);
      expect(SURFACES[id].loadSensitivity).toBe(0.1);
    }
    expect(SURFACES.dryAsphalt.rollingResistance).toBe(0.012);
    expect(SURFACES.packedSnow.rollingResistance).toBe(0.02);
  });

  // Peaks are found by scanning the curve with D = μ0: κ in steps of 1e-4, α in steps of 0.001°.
  // Tolerances: ±0.02 on κ, ±0.1° on α, 1e-9 relative on the peak value.

  it('puts the longitudinal peak on packed snow near κ 0.3, with value D', () => {
    const { mu0, longitudinal } = SURFACES.packedSnow;
    const { xPeak, yPeak } = findPeak(longitudinal, mu0, 1, 1e-4);
    // Closed form for E = 1, C = 2: atan(B·κ) = 1, κ = tan(1)/5 ≈ 0.311.
    expect(Math.abs(xPeak - 0.3)).toBeLessThanOrEqual(0.02);
    expect(yPeak).toBeCloseTo(mu0, 9);
  });

  it('puts the longitudinal peak on dry asphalt at κ ≈ 0.18, with value D', () => {
    // The sourced shape (MathWorks dry tarmac: B 10, C 1.9, E 0.97) peaks at κ ≈ 0.180; spec 4.3
    // was corrected from "≈ 0.1" in #67. The curve is flat near the top (0.956·μ0 at κ 0.1).
    const { mu0, longitudinal } = SURFACES.dryAsphalt;
    const { xPeak, yPeak } = findPeak(longitudinal, mu0, 1, 1e-4);
    expect(Math.abs(xPeak - 0.18)).toBeLessThanOrEqual(0.02);
    expect(yPeak).toBeCloseTo(mu0, 9);
  });

  it.each([
    ['dryAsphalt', 7],
    ['packedSnow', 8],
  ] as const)('puts the lateral peak on %s near %d°, with value D', (id, peakDeg) => {
    const { mu0, lateral, lateralPeakSlipAngle } = SURFACES[id];
    expect(lateralPeakSlipAngle).toBeCloseTo(peakDeg * DEG, 12);
    const { xPeak, yPeak } = findPeak(lateral, mu0, 30 * DEG, 0.001 * DEG);
    expect(Math.abs(xPeak / DEG - peakDeg)).toBeLessThanOrEqual(0.1);
    expect(yPeak).toBeCloseTo(mu0, 9);
  });

  it('keeps the snow cornering stiffness of the earlier shape (C 1.3, peak at 10°) within 1 %', () => {
    // Owner-review, V8 calibration: the snow shape got a sharper peak, not a stiffer tire.
    const { B, C } = SURFACES.packedSnow.lateral;
    const earlier = magicFormulaBForPeak(10 * DEG, 1.3) * 1.3;
    expect(Math.abs(B * C - earlier) / earlier).toBeLessThan(0.01);
  });

  it.each(['dryAsphalt', 'packedSnow'] as const)(
    'stores the longitudinal peak slip of %s where the curve peaks',
    (id) => {
      const { mu0, longitudinal, longitudinalPeakSlip } = SURFACES[id];
      const { xPeak } = findPeak(longitudinal, mu0, 1, 1e-4);
      expect(Math.abs(longitudinalPeakSlip - xPeak)).toBeLessThanOrEqual(2e-4);
    },
  );
});
