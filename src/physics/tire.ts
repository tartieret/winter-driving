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
 *   pure curves at s, split along (sx, sy) up to the peak (s ≤ 1). Past the peak the tire slides,
 *   and the force direction turns toward the slide velocity, (κ, α), reaching it at s = 2
 *   (`slideWeight`): a locked wheel pushes against its slide whatever its steer angle, so locked
 *   front wheels do not steer (Pacejka, chapter 3). The magnitude is unchanged by the direction,
 *   so it reduces exactly to the pure curves under pure slip and never leaves the friction
 *   ellipse: Fx² + Fy² ≤ (μ(Fz)·Fz)².
 *
 * Rolling resistance is returned as a separate magnitude, Crr·Fz, and is NOT part of `fx`: the
 * wheel model (#13) applies it as a torque opposing the wheel's spin, so a car at rest feels none
 * and it never pushes the car backwards.
 *
 * Signs (see `WheelState` in ./types): κ positive when driving gives a forward (+x) force, κ = -1
 * is a locked wheel; α follows Pacejka's sign, positive α gives a positive (leftward, +y) force.
 *
 * Non-finite inputs: a load that is zero, negative or not finite gives zero everything. A slip κ' or
 * α' that is NaN or ±Infinity (or so large that the normalised slip overflows) gives zero forces,
 * zero friction use and zero `slipNorm`, the same as no slip; μ and rolling resistance still follow
 * the load. The tire model does not hide such a slip as a recovery: a non-finite κ' or α' can only
 * come from a bug upstream (the relaxation-length model, #11), and the physics worker (#20) checks
 * the state it publishes and treats any non-finite value as a model error, so the bug surfaces
 * there rather than as NaN forces spreading through the car.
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
   * Combined normalised slip s = |(κ/κpeak, α/αpeak)|, dimensionless, ≥ 0. Below 1 the tire is on
   * the rising side of its curve (grip in reserve); at 1 it gives its peak force (frictionUse 1);
   * above 1 it is past the peak and sliding, and `frictionUse` falls again (about 0.9 for a locked
   * wheel). `frictionUse` alone cannot tell those two cases apart, so the HUD and the coach read
   * this to show a sliding tire as sliding. 0 with no load or a non-finite slip.
   */
  slipNorm: number;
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
 * Under the linear law the peak force μ(Fz)·Fz is largest at about 5.5·Fz0, falls back to μ0·Fz0 at
 * 10·Fz0 where the floor starts, then grows with the load again (owner-review R6).
 */
export const MU_FLOOR_FRACTION = 0.1;

/**
 * Combined normalised slip from which a sliding tire's force points fully along its slide velocity
 * (calibration, docs/owner-review.md; spec 4.2). From s = 1 (the peak) to this value the direction
 * blends linearly from the normalised split to the slide direction.
 */
export const FULL_SLIDE_SLIP_NORM = 2;

/**
 * Weight of the slide direction in the force direction at combined normalised slip `s`: 0 up to
 * the peak (s ≤ 1), rising linearly to 1 at `FULL_SLIDE_SLIP_NORM` (spec 4.2).
 */
export function slideWeight(s: number): number {
  return Math.min(Math.max((s - 1) / (FULL_SLIDE_SLIP_NORM - 1), 0), 1);
}

/** A zeroed `TireForces`, to be reused across steps. */
export function createTireForces(): TireForces {
  return { fx: 0, fy: 0, mu: 0, frictionUse: 0, slipNorm: 0, rollingResistance: 0 };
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
 * @param Fz vertical load, N; zero, negative, non-finite or denormal gives zero everything
 * @param Fz0 reference (static corner) load, N, > 0
 * @param kappa slip ratio κ', dimensionless, positive when driving, -1 locked; non-finite gives
 *   zero forces
 * @param alpha slip angle α', rad, Pacejka's sign (positive gives a leftward force); non-finite
 *   gives zero forces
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
  const mu = Fz > 0 && Number.isFinite(Fz) ? frictionCoefficient(surface, Fz, Fz0) : 0;
  const D = mu * Fz;
  // D > 0 also catches a denormal load whose peak force rounds to 0 (frictionUse would be NaN).
  if (!(D > 0)) {
    out.fx = 0;
    out.fy = 0;
    out.mu = 0;
    out.frictionUse = 0;
    out.slipNorm = 0;
    out.rollingResistance = 0;
    return out;
  }

  out.mu = mu;
  out.rollingResistance = surface.rollingResistance * Fz;

  const kappaPeak = surface.longitudinalPeakSlip;
  const alphaPeak = surface.lateralPeakSlipAngle;
  const sx = kappa / kappaPeak;
  const sy = alpha / alphaPeak;
  const s = Math.hypot(sx, sy);
  // Zero slip, or a non-finite one (hypot gives NaN or Infinity): zero forces, see the module doc.
  if (!(s > 0) || !Number.isFinite(s)) {
    out.fx = 0;
    out.fy = 0;
    out.frictionUse = 0;
    out.slipNorm = 0;
    return out;
  }

  const lon = surface.longitudinal;
  const lat = surface.lateral;
  const f0x = magicFormula(s * kappaPeak, lon.B, lon.C, D, lon.E);
  const f0y = magicFormula(s * alphaPeak, lat.B, lat.C, D, lat.E);
  // Grip-side force: the pure curves at s, split along (sx, sy).
  let fx = (f0x * sx) / s;
  let fy = (f0y * sy) / s;
  const magnitude = Math.hypot(fx, fy);
  // Past the peak the contact patch slides, and a sliding patch pushes against its slide velocity
  // (Pacejka, 3rd ed., chapter 3, brush model in full sliding). The slide velocity in the wheel
  // frame is -|Vx|·(κ', α') (./slip), so the force points along (κ, α). Splitting along (sx, sy)
  // instead would scale the lateral share by κpeak/αpeak (1.8 on snow) and let locked front
  // wheels keep steering. The direction blends from the split to the slide direction over
  // 1 < s < 2 (weight `slideWeight`); the magnitude stays the pure curves' value, so the friction
  // ellipse and the pure-slip curves are unchanged (both directions agree under pure slip).
  const w = slideWeight(s);
  if (w > 0 && magnitude > 0) {
    const slide = Math.hypot(kappa, alpha);
    const dx = (1 - w) * (fx / magnitude) + (w * kappa) / slide;
    const dy = (1 - w) * (fy / magnitude) + (w * alpha) / slide;
    const d = Math.hypot(dx, dy);
    // d > 0 unless the two directions are opposite, which they never are (same signs per axis).
    if (d > 0) {
      fx = (magnitude * dx) / d;
      fy = (magnitude * dy) / d;
    }
  }
  out.fx = fx;
  out.fy = fy;
  out.slipNorm = s;
  // Mathematically ≤ 1; the min only absorbs rounding.
  out.frictionUse = Math.min(magnitude / D, 1);
  return out;
}
