/**
 * Contract: tire and road parameters of each surface (docs/spec.md, sections 4.2 and 4.3;
 * docs/workflow.md, section 6). The tire model and the validation suite build on these numbers.
 * Only one open PR at a time changes them.
 *
 * Every value says where it comes from: "(sourced)" with the source, or "(calibration)" for a value
 * tuned to the validation targets of spec section 11 (W7).
 *
 * Units: slip ratio κ and friction coefficients are dimensionless; slip angles are in rad, with
 * Pacejka's sign (see `WheelState.slipAngle` in ./types).
 */

import type { SurfaceId } from './types';

/**
 * Pacejka's Magic Formula (spec 4.2): `D·sin(C·atan(B·x - E·(B·x - atan(B·x))))`.
 *
 * @param x slip: slip ratio κ (dimensionless) or slip angle α (rad)
 * @param B stiffness factor, 1/unit of x
 * @param C shape factor, dimensionless
 * @param D peak value, in the unit of the result (N for a force, or μ for a normalised curve)
 * @param E curvature factor, dimensionless
 * @returns the force (or normalised force) at slip x, odd in x
 */
export function magicFormula(x: number, B: number, C: number, D: number, E: number): number {
  const Bx = B * x;
  return D * Math.sin(C * Math.atan(Bx - E * (Bx - Math.atan(Bx))));
}

/**
 * The stiffness factor B that puts the Magic Formula's peak at slip `xPeak`, for curvature E = 0.
 *
 * With E = 0 the curve is `D·sin(C·atan(B·x))`, which peaks where C·atan(B·x) = π/2, that is
 * B·x = tan(π/(2C)). Valid for C > 1 (C ≤ 1 has no peak, only an asymptote).
 *
 * @param xPeak slip at the peak, same unit as x (rad for a slip angle), > 0
 * @param C shape factor, dimensionless, > 1
 * @returns B, 1/unit of x
 */
export function magicFormulaBForPeak(xPeak: number, C: number): number {
  if (!(C > 1) || !(xPeak > 0)) {
    throw new RangeError(`magicFormulaBForPeak needs C > 1 and xPeak > 0 (C=${C}, xPeak=${xPeak})`);
  }
  return Math.tan(Math.PI / (2 * C)) / xPeak;
}

/** Magic Formula shape coefficients for one force direction (the peak D comes from μ(Fz)·Fz). */
export interface MagicFormulaShape {
  /** Stiffness factor, 1/unit of slip (dimensionless for κ, 1/rad for α). */
  B: number;
  /** Shape factor, dimensionless. */
  C: number;
  /** Curvature factor, dimensionless. */
  E: number;
}

/** Tire and road parameters of one surface. */
export interface SurfaceParams {
  /** Peak friction coefficient μ0 at the reference load Fz0, dimensionless (spec 4.2, 4.3). */
  mu0: number;
  /**
   * Load sensitivity kμ in μ(Fz) = μ0·(1 - kμ·(Fz - Fz0)/Fz0), dimensionless (spec 4.2). Fz0 is the
   * static corner load, a vehicle parameter.
   */
  loadSensitivity: number;
  /** Pure longitudinal force shape, x = slip ratio κ. */
  longitudinal: MagicFormulaShape;
  /** Pure lateral force shape, x = slip angle α in rad. */
  lateral: MagicFormulaShape;
  /**
   * Slip ratio κ at which the longitudinal curve peaks, dimensionless, found from the curve itself
   * (`magicFormulaPeakX`). ABS (#16) and combined slip (#10) take κpeak from here, never from a
   * table.
   */
  longitudinalPeakSlip: number;
  /**
   * Slip angle at which the lateral curve peaks, rad. `lateral.B` is derived from it (exact only
   * while lateral E is 0).
   */
  lateralPeakSlipAngle: number;
  /** Rolling resistance coefficient, force / Fz, dimensionless (spec 4.2). */
  rollingResistance: number;
}

const DEG = Math.PI / 180;

/**
 * Where a Magic Formula shape peaks on x > 0, found by a coarse scan then golden-section refinement
 * on [0, xMax]. Deterministic; used once at load time, not in the step loop.
 */
export function magicFormulaPeakX(shape: MagicFormulaShape, xMax = 1): number {
  const f = (x: number) => magicFormula(x, shape.B, shape.C, 1, shape.E);
  const n = 1000;
  let best = 0;
  for (let i = 1; i <= n; i++) if (f((i * xMax) / n) > f((best * xMax) / n)) best = i;
  let lo = (Math.max(best - 1, 0) * xMax) / n;
  let hi = (Math.min(best + 1, n) * xMax) / n;
  const g = (Math.sqrt(5) - 1) / 2;
  for (let i = 0; i < 60; i++) {
    const a = hi - g * (hi - lo);
    const b = lo + g * (hi - lo);
    if (f(a) < f(b)) lo = a;
    else hi = b;
  }
  return (lo + hi) / 2;
}

/** Lateral shape factor C on dry asphalt (calibration, spec 4.3; Pacejka's typical lateral C). */
const DRY_LATERAL_C = 1.3;
/**
 * Lateral shape factor C on packed snow (calibration, spec 4.3; owner-review, V8 calibration): a
 * sharper peak than dry, the sliding force falling to about 76 % of the peak (sin(C·π/2)), so a
 * rear axle pushed past its peak loses grip as V8's lift-off asks. With `SNOW_LATERAL_PEAK` it
 * keeps the cornering stiffness of the earlier C 1.3 at 10° (B·C about 19.4 per rad).
 */
const SNOW_LATERAL_C = 1.45;

/** Lateral peak slip angle on dry asphalt, rad: 7° (calibration, spec 4.3; checked by V4 to V9). */
const DRY_LATERAL_PEAK = 7 * DEG;
/** Lateral peak slip angle on packed snow, rad: 8° (calibration, spec 4.3; checked by V4 to V9). */
const SNOW_LATERAL_PEAK = 8 * DEG;

/**
 * Parameters of each MVP surface (spec 4.3). Indexed by `SurfaceId`; adding a surface to
 * `SURFACE_IDS` without an entry here fails to compile.
 */
export const SURFACES: Readonly<Record<SurfaceId, Readonly<SurfaceParams>>> = {
  dryAsphalt: {
    // (calibration) starting value, to be tuned to V1, 100 to 0 km/h in 43.0 to 46.4 m (Auto Bild
    // 2024 winter tire test, W7).
    mu0: 0.95,
    // (calibration) spec 4.2.
    loadSensitivity: 0.1,
    // (sourced) MathWorks, "Tire-Road Interaction (Magic Formula)", coefficients for dry tarmac:
    // B 10, C 1.9, E 0.97.
    longitudinal: { B: 10, C: 1.9, E: 0.97 },
    // Peaks at κ ≈ 0.180 (spec 4.3).
    longitudinalPeakSlip: magicFormulaPeakX({ B: 10, C: 1.9, E: 0.97 }),
    // C and E (calibration, spec 4.3); B derived so the peak sits at DRY_LATERAL_PEAK.
    lateral: { B: magicFormulaBForPeak(DRY_LATERAL_PEAK, DRY_LATERAL_C), C: DRY_LATERAL_C, E: 0 },
    lateralPeakSlipAngle: DRY_LATERAL_PEAK,
    // (calibration) spec 4.2.
    rollingResistance: 0.012,
  },
  packedSnow: {
    // (sourced, then calibration) Svendenius 2007 gives 0.36 to 0.41 for winter tires on snow
    // (brush-model fits to measurements); 0.38 is the starting value, to be tuned to V2, 50 to 0 km/h in 29.1 to 30.9 m
    // (Auto Bild 2024 winter tire test, W7).
    mu0: 0.38,
    // (calibration) spec 4.2.
    loadSensitivity: 0.1,
    // (sourced) MathWorks, "Tire-Road Interaction (Magic Formula)", coefficients for snow:
    // B 5, C 2, E 1.
    longitudinal: { B: 5, C: 2.0, E: 1.0 },
    // Peaks at κ ≈ 0.311 (spec 4.3).
    longitudinalPeakSlip: magicFormulaPeakX({ B: 5, C: 2.0, E: 1.0 }),
    // C and E (calibration, spec 4.3); B derived so the peak sits at SNOW_LATERAL_PEAK.
    lateral: {
      B: magicFormulaBForPeak(SNOW_LATERAL_PEAK, SNOW_LATERAL_C),
      C: SNOW_LATERAL_C,
      E: 0,
    },
    lateralPeakSlipAngle: SNOW_LATERAL_PEAK,
    // (calibration) spec 4.2.
    rollingResistance: 0.02,
  },
};
