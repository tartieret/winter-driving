import { describe, expect, it } from 'vitest';
import { SURFACES, magicFormula } from './surfaces';
import {
  MU_FLOOR_FRACTION,
  computeTireForces,
  createTireForces,
  frictionCoefficient,
} from './tire';
import { SURFACE_IDS } from './types';

/** A static corner load for the tests, N (about a quarter of a 1500 kg car). */
const FZ0 = 3700;

/** Every output at zero. */
const ZERO = { fx: 0, fy: 0, mu: 0, frictionUse: 0, slipNorm: 0, rollingResistance: 0 };

describe('frictionCoefficient', () => {
  it('is μ0 at the reference load and falls with load (kμ = 0.1)', () => {
    const s = SURFACES.dryAsphalt;
    expect(frictionCoefficient(s, FZ0, FZ0)).toBeCloseTo(s.mu0, 12);
    expect(frictionCoefficient(s, 2 * FZ0, FZ0)).toBeCloseTo(s.mu0 * 0.9, 12);
    expect(frictionCoefficient(s, 0.5 * FZ0, FZ0)).toBeCloseTo(s.mu0 * 1.05, 12);
  });

  it('never drops below the floor, whatever the load', () => {
    const s = SURFACES.packedSnow;
    expect(frictionCoefficient(s, 1e9, FZ0)).toBe(MU_FLOOR_FRACTION * s.mu0);
  });
});

describe('computeTireForces', () => {
  for (const id of SURFACE_IDS) {
    const surface = SURFACES[id];
    const lon = surface.longitudinal;
    const lat = surface.lateral;

    describe(id, () => {
      it('reduces to the pure longitudinal curve under pure longitudinal slip', () => {
        const out = createTireForces();
        for (const Fz of [0.5 * FZ0, FZ0, 2 * FZ0]) {
          const D = frictionCoefficient(surface, Fz, FZ0) * Fz;
          for (let i = -100; i <= 100; i++) {
            const kappa = i / 100;
            computeTireForces(surface, Fz, FZ0, kappa, 0, out);
            expect(out.fx).toBeCloseTo(magicFormula(kappa, lon.B, lon.C, D, lon.E), 6);
            expect(out.fy).toBe(0);
          }
        }
      });

      it('reduces to the pure lateral curve under pure lateral slip', () => {
        const out = createTireForces();
        for (const Fz of [0.5 * FZ0, FZ0, 2 * FZ0]) {
          const D = frictionCoefficient(surface, Fz, FZ0) * Fz;
          for (let i = -90; i <= 90; i++) {
            const alpha = (i * Math.PI) / 180;
            computeTireForces(surface, Fz, FZ0, 0, alpha, out);
            expect(out.fy).toBeCloseTo(magicFormula(alpha, lat.B, lat.C, D, lat.E), 6);
            expect(out.fx).toBe(0);
          }
        }
      });

      it('follows the sign conventions of WheelState', () => {
        const out = createTireForces();
        computeTireForces(surface, FZ0, FZ0, 0.05, 0, out);
        expect(out.fx).toBeGreaterThan(0); // driving pushes forward
        computeTireForces(surface, FZ0, FZ0, -1, 0, out);
        expect(out.fx).toBeLessThan(0); // locked wheel brakes
        computeTireForces(surface, FZ0, FZ0, 0, 0.02, out);
        expect(out.fy).toBeGreaterThan(0); // positive α pushes left (Pacejka)
        computeTireForces(surface, FZ0, FZ0, 0, -0.02, out);
        expect(out.fy).toBeLessThan(0);
        computeTireForces(surface, FZ0, FZ0, -0.1, 0.05, out);
        expect(out.fx).toBeLessThan(0);
        expect(out.fy).toBeGreaterThan(0);
      });

      it('gives zero force and zero friction use at zero slip', () => {
        const out = computeTireForces(surface, FZ0, FZ0, 0, 0, createTireForces());
        expect(out.fx).toBe(0);
        expect(out.fy).toBe(0);
        expect(out.frictionUse).toBe(0);
        expect(out.slipNorm).toBe(0);
        expect(out.mu).toBeCloseTo(surface.mu0, 12);
        expect(out.rollingResistance).toBeCloseTo(surface.rollingResistance * FZ0, 9);
      });

      it('gives zero everything without load', () => {
        const out = createTireForces();
        for (const Fz of [0, -100, Number.NaN, Number.POSITIVE_INFINITY]) {
          computeTireForces(surface, Fz, FZ0, -1, 0.3, out);
          expect(out).toEqual(ZERO);
        }
      });

      it('gives zero everything, not NaN, for a denormal load', () => {
        const out = computeTireForces(surface, 5e-324, FZ0, -1, 0.3, createTireForces());
        for (const v of Object.values(out)) expect(Number.isFinite(v)).toBe(true);
        expect(out.frictionUse).toBeGreaterThanOrEqual(0);
        expect(out.frictionUse).toBeLessThanOrEqual(1);
      });

      it('gives zero forces for a non-finite slip ratio or slip angle, whatever the other slip', () => {
        const out = createTireForces();
        const bad = [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY];
        const cases: [number, number][] = [];
        for (const b of bad) {
          for (const other of [0, 0.05, -1]) {
            cases.push([b, other], [other, b]);
          }
          for (const b2 of bad) cases.push([b, b2]);
        }
        cases.push([1e308, 0], [0, 1e308]); // finite, but the normalised slip overflows
        for (const [kappa, alpha] of cases) {
          computeTireForces(surface, FZ0, FZ0, kappa, alpha, out);
          expect(out.fx).toBe(0);
          expect(out.fy).toBe(0);
          expect(out.frictionUse).toBe(0);
          expect(out.slipNorm).toBe(0);
          expect(out.mu).toBeCloseTo(surface.mu0, 12);
          expect(out.rollingResistance).toBeCloseTo(surface.rollingResistance * FZ0, 9);
        }
      });

      it('reports the combined normalised slip, so a sliding tire reads past the peak', () => {
        const out = createTireForces();
        const kp = surface.longitudinalPeakSlip;
        const ap = surface.lateralPeakSlipAngle;
        computeTireForces(surface, FZ0, FZ0, 0.6 * kp, 0.8 * ap, out);
        expect(out.slipNorm).toBeCloseTo(1, 12);
        computeTireForces(surface, FZ0, FZ0, 0.3 * kp, -0.4 * ap, out);
        expect(out.slipNorm).toBeCloseTo(0.5, 12);
        // A locked wheel is far past the peak: frictionUse falls below 1, slipNorm says why.
        computeTireForces(surface, FZ0, FZ0, -1, 0, out);
        expect(out.frictionUse).toBeLessThan(1);
        expect(out.slipNorm).toBeCloseTo(1 / kp, 9);
        expect(out.slipNorm).toBeGreaterThan(1);
        // Same frictionUse below and past the peak, told apart by slipNorm.
        const lockedUse = out.frictionUse;
        let lo = 0;
        let hi = kp;
        for (let i = 0; i < 60; i++) {
          const mid = (lo + hi) / 2;
          computeTireForces(surface, FZ0, FZ0, -mid, 0, out);
          if (out.frictionUse < lockedUse) lo = mid;
          else hi = mid;
        }
        expect(out.frictionUse).toBeCloseTo(lockedUse, 6);
        expect(out.slipNorm).toBeLessThan(1);
      });

      it('uses all the friction (frictionUse 1) on the unit combined slip circle', () => {
        const out = createTireForces();
        for (let i = 0; i < 16; i++) {
          const th = (i * 2 * Math.PI) / 16;
          const kappa = Math.cos(th) * surface.longitudinalPeakSlip;
          const alpha = Math.sin(th) * surface.lateralPeakSlipAngle;
          computeTireForces(surface, FZ0, FZ0, kappa, alpha, out);
          expect(out.frictionUse).toBeCloseTo(1, 4);
          expect(Math.hypot(out.fx, out.fy)).toBeCloseTo(out.mu * FZ0, 0);
        }
      });

      it('loses longitudinal force when lateral slip is added (friction ellipse)', () => {
        const out = createTireForces();
        const kappa = surface.longitudinalPeakSlip;
        const pure = computeTireForces(surface, FZ0, FZ0, kappa, 0, out).fx;
        const combined = computeTireForces(
          surface,
          FZ0,
          FZ0,
          kappa,
          surface.lateralPeakSlipAngle,
          out,
        ).fx;
        expect(combined).toBeLessThan(pure);
        expect(combined).toBeGreaterThan(0);
      });

      it('stays finite and inside μ(Fz)·Fz over a grid of slip and load', () => {
        const out = createTireForces();
        let checked = 0;
        for (let l = 0; l <= 30; l++) {
          const Fz = (l / 10) * FZ0; // 0 to 3 Fz0
          const muFz = frictionCoefficient(surface, Fz, FZ0) * Fz;
          for (let i = -40; i <= 40; i++) {
            const kappa = i / 40; // -1 to 1
            for (let j = -36; j <= 36; j++) {
              const alpha = (j / 36) * (Math.PI / 2); // -π/2 to π/2
              computeTireForces(surface, Fz, FZ0, kappa, alpha, out);
              const ok =
                Number.isFinite(out.fx) &&
                Number.isFinite(out.fy) &&
                Number.isFinite(out.frictionUse) &&
                Math.hypot(out.fx, out.fy) <= muFz * (1 + 1e-12) &&
                out.frictionUse >= 0 &&
                out.frictionUse <= 1;
              if (!ok) {
                throw new Error(`out of bounds at Fz=${Fz} κ=${kappa} α=${alpha}`);
              }
              checked++;
            }
          }
        }
        expect(checked).toBe(31 * 81 * 73);
      });

      it('less than doubles the peak force when the load doubles (load sensitivity)', () => {
        const out = createTireForces();
        const peakFx = (Fz: number) =>
          computeTireForces(surface, Fz, FZ0, surface.longitudinalPeakSlip, 0, out).fx;
        const peakFy = (Fz: number) =>
          computeTireForces(surface, Fz, FZ0, 0, surface.lateralPeakSlipAngle, out).fy;
        for (const Fz of [0.5 * FZ0, FZ0, 1.5 * FZ0]) {
          expect(peakFx(2 * Fz)).toBeLessThan(2 * peakFx(Fz));
          expect(peakFx(2 * Fz)).toBeGreaterThan(peakFx(Fz));
          expect(peakFy(2 * Fz)).toBeLessThan(2 * peakFy(Fz));
          expect(peakFy(2 * Fz)).toBeGreaterThan(peakFy(Fz));
        }
      });
    });
  }

  it('writes into and returns the caller-owned object (no allocation)', () => {
    const out = createTireForces();
    expect(computeTireForces(SURFACES.dryAsphalt, FZ0, FZ0, 0.1, 0.05, out)).toBe(out);
  });

  it('is deterministic', () => {
    const a = computeTireForces(SURFACES.packedSnow, 4100, FZ0, -0.23, 0.11, createTireForces());
    const b = computeTireForces(SURFACES.packedSnow, 4100, FZ0, -0.23, 0.11, createTireForces());
    expect(a).toEqual(b);
  });

  it('rejects a non-positive reference load', () => {
    expect(() =>
      computeTireForces(SURFACES.dryAsphalt, FZ0, 0, 0.1, 0, createTireForces()),
    ).toThrow(RangeError);
  });

  it('gives less grip on packed snow than on dry asphalt at the same slip and load', () => {
    const dry = computeTireForces(SURFACES.dryAsphalt, FZ0, FZ0, -1, 0, createTireForces());
    const snow = computeTireForces(SURFACES.packedSnow, FZ0, FZ0, -1, 0, createTireForces());
    expect(Math.abs(snow.fx)).toBeLessThan(Math.abs(dry.fx));
  });
});
