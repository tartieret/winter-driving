/**
 * Steady-state tire forces from slip, load and surface (docs/spec.md, section 4.2; W3).
 *
 * Inputs are the transient slips κ' and α' that the relaxation-length model computes (#11); this
 * module takes them as given and turns them into forces with:
 *
 * - the pure-slip Magic Formula of each surface (`magicFormula`, `SURFACES` in ./surfaces), with peak
 *   D = μ(Fz)·Fz;
 * - load sensitivity, μ(Fz) = μ0·(1 - kμ·(Fz - Fz0)/Fz0), floored at `MU_FLOOR_FRACTION`·μ0;
 * - normalised combined slip: sx = κ/κpeak, sy = α/αpeak, s = |(sx, sy)|, total force from the
 *   pure curves at s, split along (sx, sy). This reduces exactly to the pure curves under pure slip
 *   and never leaves the friction ellipse: Fx² + Fy² ≤ (μ(Fz)·Fz)².
 *
 * Rolling resistance is returned as a separate magnitude, Crr·Fz, and is NOT part of `fx`: the
 * wheel model (#13) applies it as a torque opposing the wheel's spin, so a car at rest feels none
 * and it never pushes the car backwards.
 *
 * Signs (see `WheelState` in ./types): κ positive when driving gives a forward (+x) force, κ = -1
 * is a locked wheel; α follows Pacejka's sign, positive α gives a positive (leftward, +y) force.
 *
 * Cost: `computeTireForces` allocates nothing. It writes into the `out` object the caller owns (one
 * per wheel, made once with `createTireForces`) and calls `Math.sin`/`Math.atan` a handful of
 * times, so it is safe in the 1 ms step loop.
 */

import { magicFormula } from './surfaces';
import type { SurfaceParams } from './surfaces';

/** Forces and grip use of one tire, in the wheel frame. */
export interface TireForces {
  /** Longitudinal force, N, wheel frame x, positive forward. Excludes rolling resistance. */
  fx: number;
  /** Lateral force, N, wheel frame y, positive to the left. */
  fy: number;
  /** Friction coefficient μ(Fz) at this load, dimensionless; 0 when the tire carries no load. */
  mu: number;
  /** Share of the available friction in use, |F| / (μ(Fz)·Fz), dimensionless, 0..1. */
  frictionUse: number;
  /**
   * Rolling resistance force magnitude, Crr·Fz, N, ≥ 0. Applied by the wheel model as a torque
   * opposing spin, not included in `fx`.
   */
  rollingResistance: number;
}

/**
 * Lowest friction coefficient, as a fraction of μ0, that load sensitivity can reach (calibration,
 * docs/owner-review.md). With kμ = 0.1 the linear law only reaches it far beyond any real load
 * (about 10 times the static load); it keeps μ positive so a huge load cannot flip the force's sign.
 */
export const MU_FLOOR_FRACTION = 0.1;

/** A zeroed `TireForces`, to be reused across steps. */
export function createTireForces(): TireForces {
  return { fx: 0, fy: 0, mu: 0, frictionUse: 0, rollingResistance: 0 };
}

/**
 * Friction coefficient under load, μ(Fz) = μ0·(1 - kμ·(Fz - Fz0)/Fz0), floored at
 * `MU_FLOOR_FRACTION`·μ0 (spec 4.2).
 *
 * @param surface the surface parameters
 * @param Fz vertical load, N
 * @param Fz0 reference (static corner) load, N, > 0
 * @returns μ, dimensionless, > 0
 */
export function frictionCoefficient(surface: SurfaceParams, Fz: number, Fz0: number): number {
  const mu = surface.mu0 * (1 - (surface.loadSensitivity * (Fz - Fz0)) / Fz0);
  return Math.max(mu, MU_FLOOR_FRACTION * surface.mu0);
}

/**
 * Steady-state tire forces with normalised combined slip (spec 4.2). Allocation-free.
 *
 * @param surface the surface under the tire
 * @param Fz vertical load, N; zero, negative or non-finite gives zero forces
 * @param Fz0 reference (static corner) load, N, > 0
 * @param kappa slip ratio κ', dimensionless, positive when driving, -1 locked
 * @param alpha slip angle α', rad, Pacejka's sign (positive gives a leftward force)
 * @param out the object to write into
 * @returns `out`
 */
export function computeTireForces(
  surface: SurfaceParams,
  Fz: number,
  Fz0: number,
  kappa: number,
  alpha: number,
  out: TireForces,
): TireForces {
  if (!(Fz0 > 0)) {
    throw new RangeError(`computeTireForces needs a positive reference load Fz0 (Fz0=${Fz0})`);
  }
  if (!(Fz > 0) || !Number.isFinite(Fz)) {
    out.fx = 0;
    out.fy = 0;
    out.mu = 0;
    out.frictionUse = 0;
    out.rollingResistance = 0;
    return out;
  }

  const mu = frictionCoefficient(surface, Fz, Fz0);
  const D = mu * Fz;
  out.mu = mu;
  out.rollingResistance = surface.rollingResistance * Fz;

  const kappaPeak = surface.longitudinalPeakSlip;
  const alphaPeak = surface.lateralPeakSlipAngle;
  const sx = kappa / kappaPeak;
  const sy = alpha / alphaPeak;
  const s = Math.hypot(sx, sy);
  if (!(s > 0)) {
    out.fx = 0;
    out.fy = 0;
    out.frictionUse = 0;
    return out;
  }

  const lon = surface.longitudinal;
  const lat = surface.lateral;
  const f0x = magicFormula(s * kappaPeak, lon.B, lon.C, D, lon.E);
  const f0y = magicFormula(s * alphaPeak, lat.B, lat.C, D, lat.E);
  const fx = (f0x * sx) / s;
  const fy = (f0y * sy) / s;
  out.fx = fx;
  out.fy = fy;
  // Mathematically ≤ 1; the min only absorbs rounding.
  out.frictionUse = Math.min(Math.hypot(fx, fy) / D, 1);
  return out;
}
