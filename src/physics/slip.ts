/**
 * Transient slip through relaxation lengths, with low-speed damping (docs/spec.md, sections 4.2
 * and 5; W3).
 *
 * Each wheel carries two first-order states, the transient slip ratio κ' and slip angle α'
 * (Pacejka, *Tire and Vehicle Dynamics*, 3rd ed., 2012, chapter 7, single contact point transient
 * model with relaxation lengths):
 *
 *   σx·dκ'/dt + |Vx|·κ' = -(Vx - ω·R)
 *   σy·dα'/dt + |Vx|·α' = -Vy
 *
 * with Vx, Vy the wheel centre velocity in the wheel frame (`wheelCentreVelocity` in ./frames), ω
 * the spin rate and R the rolling radius. In steady state κ' = (ω·R - Vx)/|Vx| and
 * α' = -Vy/|Vx|, the usual slips: κ' > 0 when driving (wheel faster than the road), κ' = -1 for a
 * wheel locked while the car moves forward, and α' with Pacejka's sign, as in `WheelState`
 * (./types). The spec's longitudinal equation has the right sign for that convention. The
 * equations stay defined at rest: at Vx = 0 they reduce to σ·dκ'/dt = ω·R - Vx and
 * σ·dα'/dt = -Vy, so the tire acts as a spring whose force builds over a rolling distance σ instead
 * of jumping to its steady value.
 *
 * **Relaxation lengths from the carcass (non-linear, per surface and load).** In the single
 * contact point model the tire is a carcass spring (stiffness Cc, N/m, per direction) in series
 * with a contact patch that obeys the steady-state slip curve F(slip): the carcass deflection is
 * u = F/Cc, and the relaxation length is the slip curve's slope over the carcass stiffness,
 * σ = (dF/dslip)/Cc (Pacejka, 3rd ed., chapter 7: σ = C_F/C_c at small slip, falling with slip as
 * the curve flattens toward its peak; MF-Tyre 6.x and MF-Swift derive their relaxation lengths
 * the same way, from the load-dependent slip stiffness and the carcass stiffness). The carcass is
 * a tire property (`VehicleParams.tireCarcassStiffnessLong` and `...Lat`); the slip curve comes
 * from the surface and the load. So `relaxationLengths` gives σx and σy per surface, per load and
 * per state: on packed snow, whose slip curve is about 5 times less steep than on dry asphalt,
 * the relaxation lengths are about 5 times shorter, and the tire is the same spring on every
 * surface. With normalised combined slip (./tire), the slope is taken at the combined normalised
 * slip s = |(κ'/κpeak, α'/αpeak)| on each pure curve. At the peak the slope is 0, so σ is floored
 * at `SIGMA_MIN`: there the contact patch slides and its slip follows the motion almost at once.
 *
 * Because σ·dκ' = du (the carcass deflection) on the rising side of the curve, the deflection the
 * states store can never exceed the one at the friction limit, μ·Fz/Cc (about 1 cm on dry asphalt,
 * 4 mm on snow for the sedan's front tire). Past the peak the patch slides: the states then hold
 * the kinematic slip of the slide (which tells the tire model how much force the slide gives), not
 * a deflection. When the motion reverses while the states are past the peak (a slide that ends:
 * a locked wheel when the car stops, a car that stops sliding sideways), the patch sticks again
 * and the carcass unloads elastically from the force it held. `stepTireSlip` then moves the states
 * to the point of the rising side of the curve that gives the same force (the same deflection),
 * so the force stays continuous and the energy the tire gives back is at most the carcass energy
 * at the friction limit, (μ·Fz)²/(2·Cc). The linear model with a constant σ instead stored the
 * whole slide as a deflection (up to σ·1 = 0.2 m) and gave it back as a spring, so a car rebounded
 * at up to 1 to 3 m/s once a slide ended.
 *
 * **Integration.** For the inputs and σ held over the step (zero-order hold), both equations are
 * linear with constant coefficients, so `stepTransientSlip` uses their exact solution:
 *
 *   s(t + dt) = s·e^(-a) + (dt/σ)·φ(a)·u,   a = |Vx|·dt/σ,   φ(a) = (1 - e^(-a))/a,
 *
 * with u the right-hand side. It is exact for a step change in slip at any speed, unconditionally
 * stable (0 < e^(-a) ≤ 1, and the new state lies between the old one and the steady value, so it
 * never overshoots, however short σ is), and finite at Vx = 0 (φ(0) = 1, where it becomes
 * s + dt·u/σ). Explicit Euler would need a < 2, which fails above |Vx| = 2σ/dt (10 m/s at
 * σ = `SIGMA_MIN` and 1 ms), and implicit Euler under-damps the decay at high speed (a = 0.25
 * gives 1/(1 + a) = 0.800 for e^(-a) = 0.779). The exact form costs one `Math.expm1` per state,
 * and the velocities it uses are the step's current ones, which keeps the coupling with the body
 * and the wheel symplectic (see "How the assembly uses this"). This replaces the semi-implicit
 * Euler that W3 names for the slip states (spec 5 says so; owner-review R11).
 *
 * **Bounds.** κ' stays in [-1, `KAPPA_MAX`] and α' in [-π/2, π/2]. Without a power source that
 * spins a wheel backward (the MVP has no reverse gear), ω ≥ 0 when the car rolls forward, so
 * κ' ≥ -1; when it rolls backward (Vx < 0) a braked wheel gives κ' in [0, 1] (+1 locked) and a
 * spinning one κ' > 0. The upper bound only stops wheel spin at near-zero speed from growing κ'
 * without limit (its steady value (ω·R - Vx)/|Vx| tends to infinity there), past where the tire
 * curve carries any meaning. A powered reverse would need the lower bound lowered to -KAPPA_MAX.
 * |α'| ≤ π/2 is a sideways slide; α' approximates the tangent of the slip angle, and the bound
 * stops it from growing without limit when the car slides sideways at near-zero forward speed.
 * These bounds are past the peak, so they never limit the stored deflection (see above).
 *
 * **Low-speed damping.** At low speed the slip states hardly relax (their time constant σ/|Vx|
 * grows without limit), so each tire is a lightly damped spring of stiffness Cc between the road
 * and the car. A braked car on a slope would then rock on its tires instead of holding still
 * (V12). Below `LOW_SPEED_DAMPING_SPEED` (0.5 m/s, spec 4.2), `lowSpeedSlip` adds a damping term
 * to the slips the tire model uses, as MF-Tyre does (Pacejka, 3rd ed., chapter 7, the low-speed
 * damping coefficient faded in below VXLOW by 0.5·(1 + cos(π·|Vx|/VXLOW))):
 *
 *   κ = κ' - w·(τ/σx0)·(Vx - ω·R),   α = α' - w·(τ/σy0)·Vy,   w = 0.5·(1 + cos(π·|Vx|/0.5 m/s)),
 *
 * with σx0, σy0 the relaxation lengths at zero slip. At low speed and small slip
 * dκ'/dt = -(Vx - ω·R)/σx0, so the term is τ·dκ'/dt: through the slip stiffness it is a damper of
 * rate τ·Cc in parallel with the carcass spring Cc (a Kelvin-Voigt element of time constant τ,
 * `VehicleParams.lowSpeedSlipDampingTime`), the same on every surface. Because it goes through the
 * tire model, the damping force can never exceed the friction ellipse (no hidden grip): the damped
 * slip is also kept at or below the peak (s ≤ 1) unless the states are already past it, since past
 * the peak a larger slip gives less force and the term would push the wrong way. w is 1 at rest,
 * fades smoothly (zero slope at both ends) and is 0 from 0.5 m/s up, so it leaves normal driving
 * untouched. The damped slips are clamped to the same bounds as the states.
 *
 * **How the assembly uses this (#13, #14; src/physics/vehicle.ts).** Each step, per wheel:
 * compute Vx, Vy of the wheel centre in the wheel frame from the current body velocities and steer
 * angle, and the wheel load Fz; call `carryCarcassDeflection`, then `stepTireSlip` with them, the
 * current spin rate, the surface under the wheel and a caller-owned `RelaxationLengths`; call
 * `lowSpeedSlip` with the same inputs and that `RelaxationLengths`; feed its `kappa` and `alpha` to
 * `computeTireForces`; then integrate the wheel spin and the body with those forces. Using the
 * slip states advanced with the current velocities and then forces from them makes the tire
 * spring symplectic Euler, stable for the tire-on-wheel mode (about 190 rad/s, 0.19 rad per step).
 * `WheelState.slipRatio` and `slipAngle` report the states κ' and α' (not the damped slips, which
 * equal them from 0.5 m/s up). The damping also acts on the wheel spin: through dκ/dω =
 * w·τ·R/σx0 it is a rotary damper of rate Cc,x·w·τ·R² on the wheel (`lowSpeedSpinDampingRate`).
 * Integrated explicitly, its decay factor per step is that rate times dt over the wheel's inertia
 * (0.97 for the rear wheel at 1 ms, 1.94 at 2 ms, where a free wheel would flip its spin every
 * step), so the vehicle passes it to the wheel update, which treats it implicitly (../drivetrain).
 * A wheel off the ground (Fz ≤ 0) has no deflection: `stepTireSlip` zeroes its states. Reset them
 * with `resetTransientSlip` when the car is placed (scenario start, reset).
 *
 * **Load changes.** The states are slips, and the force they give scales with the load D(Fz) and
 * the surface's slope, while a real carcass at a given deflection pushes with Cc·u whatever the
 * load. Left alone, a load that swings (the suspension working, a car rocking on a slope) would
 * move the rest point of the tire spring every step and pump energy into it (a braked car on a
 * slope crept at 2 to 4 mm/s with the load swinging ±20 to 40 %, PR #85 review).
 * `carryCarcassDeflection`, called before `stepTireSlip`, rescales the states so the deflection,
 * and so the force, carries over (the linear, small-slip form σ0·s of the deflection; exact at
 * small slip, where it matters, and second order in the slip elsewhere).
 *
 * Non-finite inputs (NaN, ±Infinity) are not hidden: they give non-finite states, which the
 * physics worker (#20) detects in the state it publishes, as the tire model's doc explains.
 *
 * Cost: allocation-free; the step and the damped slips write into objects the caller owns. The
 * unloading search (40 halvings, two Magic Formula calls each) runs only on the step a slide ends.
 */

import { magicFormula, type MagicFormulaShape, type SurfaceParams } from './surfaces';
import { frictionCoefficient } from './tire';

/** Largest transient slip ratio κ', dimensionless (calibration bound, see the module doc). */
export const KAPPA_MAX = 5;
/** Smallest transient slip ratio κ': a wheel locked while rolling forward. */
export const KAPPA_MIN = -1;
/** Largest magnitude of the transient slip angle α', rad: a sideways slide. */
export const ALPHA_MAX = Math.PI / 2;
/**
 * Wheel speed over the ground below which the low-speed damping fades in, m/s (spec 4.2). Vx is
 * the wheel centre's longitudinal velocity in the wheel frame.
 */
export const LOW_SPEED_DAMPING_SPEED = 0.5;
/**
 * Shortest relaxation length, m (calibration): where the slip curve is flat or falling (at and past
 * its peak) the contact patch slides and its slip follows the motion within a few millimetres of
 * travel. It keeps the equations well posed there; the exact step is stable however short σ is.
 */
export const SIGMA_MIN = 0.002;

/** The transient slip states of one wheel. */
export interface TransientSlip {
  /** Transient slip ratio κ', dimensionless, positive when driving, -1 locked rolling forward. */
  kappa: number;
  /** Transient slip angle α', rad, Pacejka's sign (positive gives a leftward force). */
  alpha: number;
}

/** Relaxation lengths of one tire at its current surface, load and slip, m. */
export interface RelaxationLengths {
  /** Longitudinal relaxation length σx at the current slip, m, ≥ `SIGMA_MIN`. */
  sigmaX: number;
  /** Lateral relaxation length σy at the current slip, m, ≥ `SIGMA_MIN`. */
  sigmaY: number;
  /** Longitudinal relaxation length at zero slip, σx0 = C_Fκ/Cc,x, m, ≥ `SIGMA_MIN`. */
  sigmaX0: number;
  /** Lateral relaxation length at zero slip, σy0 = C_Fα/Cc,y, m, ≥ `SIGMA_MIN`. */
  sigmaY0: number;
}

/** Zeroed transient slip states (a wheel at rest with an undeflected tire), to be reused. */
export function createTransientSlip(): TransientSlip {
  return { kappa: 0, alpha: 0 };
}

/** Relaxation lengths at the floor, to be reused (filled by `relaxationLengths`). */
export function createRelaxationLengths(): RelaxationLengths {
  return { sigmaX: SIGMA_MIN, sigmaY: SIGMA_MIN, sigmaX0: SIGMA_MIN, sigmaY0: SIGMA_MIN };
}

/** Zeroes the states: an undeflected tire, when the car is placed. Returns `state`. */
export function resetTransientSlip(state: TransientSlip): TransientSlip {
  state.kappa = 0;
  state.alpha = 0;
  return state;
}

function clamp(x: number, lo: number, hi: number): number {
  // NaN stays NaN (comparisons are false), so a bug upstream is not hidden.
  return x < lo ? lo : x > hi ? hi : x;
}

/** max(x, SIGMA_MIN), with NaN kept NaN so a bug upstream is not hidden. */
function floorSigma(x: number): number {
  return x < SIGMA_MIN ? SIGMA_MIN : x;
}

/**
 * Slope of the Magic Formula with D = 1 (`magicFormula` in ./surfaces), d/dx of
 * sin(C·atan(B·x - E·(B·x - atan(B·x)))). B·C at x = 0; 0 at the peak; negative past it.
 *
 * @param x slip, unit of the shape's x
 * @param shape the curve's B, C, E
 * @returns the slope, 1/unit of x
 */
export function magicFormulaSlope(x: number, shape: MagicFormulaShape): number {
  const { B, C, E } = shape;
  const Bx = B * x;
  const phi = Bx - E * (Bx - Math.atan(Bx));
  const dphi = B * (1 - E) + (E * B) / (1 + Bx * Bx);
  return ((Math.cos(C * Math.atan(phi)) * C) / (1 + phi * phi)) * dphi;
}

/**
 * The relaxation lengths of one tire: the slope of the surface's slip curves at the current load
 * and combined normalised slip, over the carcass stiffness (see the module doc). Allocation-free.
 *
 * @param surface the surface under the tire
 * @param Fz vertical load, N, > 0
 * @param Fz0 reference (static corner) load, N, > 0
 * @param carcassLong longitudinal carcass stiffness Cc,x, N/m, > 0
 * @param carcassLat lateral carcass stiffness Cc,y, N/m, > 0
 * @param state the wheel's transient slip states
 * @param out the object to write into
 * @returns `out`
 */
export function relaxationLengths(
  surface: SurfaceParams,
  Fz: number,
  Fz0: number,
  carcassLong: number,
  carcassLat: number,
  state: TransientSlip,
  out: RelaxationLengths,
): RelaxationLengths {
  const D = frictionCoefficient(surface, Fz, Fz0) * Fz;
  const lon = surface.longitudinal;
  const lat = surface.lateral;
  const kappaPeak = surface.longitudinalPeakSlip;
  const alphaPeak = surface.lateralPeakSlipAngle;
  out.sigmaX0 = floorSigma((lon.B * lon.C * D) / carcassLong);
  out.sigmaY0 = floorSigma((lat.B * lat.C * D) / carcassLat);
  const s = Math.hypot(state.kappa / kappaPeak, state.alpha / alphaPeak);
  out.sigmaX = floorSigma((magicFormulaSlope(s * kappaPeak, lon) * D) / carcassLong);
  out.sigmaY = floorSigma((magicFormulaSlope(s * alphaPeak, lat) * D) / carcassLat);
  return out;
}

/**
 * Carries the carcass deflection across a change of load or surface (see the module doc, "Load
 * changes"). On the rising side of the curve the states hold a deflection, u ≈ σ0·s in each
 * direction (σ0 the zero-slip relaxation length), and a carcass at a given deflection pushes with
 * Cc·u whatever the load. So when the load or surface under the tire changes, the states are
 * scaled by σ0(before)/σ0(now), which keeps u and the force. If the new load cannot hold that
 * force (the scaled normalised slip passes 1), the patch slides: the states stop at the peak, in
 * the same direction. States past the peak (a slide) hold a kinematic slip, not a deflection, and
 * are left as they are. Allocation-free.
 *
 * Call it once per step, before `stepTireSlip`, with the `RelaxationLengths` that `stepTireSlip`
 * filled on the previous step (their σx0 and σy0 are the "before"). States that are zero (a reset,
 * a wheel that was off the ground) are unchanged, so lengths left at their initial floor are safe.
 *
 * @param state the wheel's transient slip states, updated in place
 * @param surface the surface under the tire this step
 * @param Fz vertical load this step, N; ≤ 0 leaves the states (`stepTireSlip` zeroes them)
 * @param Fz0 reference (static corner) load, N, > 0
 * @param carcassLong longitudinal carcass stiffness Cc,x, N/m, > 0
 * @param carcassLat lateral carcass stiffness Cc,y, N/m, > 0
 * @param previous the relaxation lengths of the previous step (read only)
 * @returns `state`
 */
export function carryCarcassDeflection(
  state: TransientSlip,
  surface: SurfaceParams,
  Fz: number,
  Fz0: number,
  carcassLong: number,
  carcassLat: number,
  previous: Readonly<RelaxationLengths>,
): TransientSlip {
  if (!(Fz > 0)) return state;
  const kappaPeak = surface.longitudinalPeakSlip;
  const alphaPeak = surface.lateralPeakSlipAngle;
  const s = Math.hypot(state.kappa / kappaPeak, state.alpha / alphaPeak);
  // No deflection, a slide (kinematic slip), or a non-finite state (left for the worker to see).
  if (!(s > 0) || s > 1) return state;
  const D = frictionCoefficient(surface, Fz, Fz0) * Fz;
  const lon = surface.longitudinal;
  const lat = surface.lateral;
  const sigmaX0 = floorSigma((lon.B * lon.C * D) / carcassLong);
  const sigmaY0 = floorSigma((lat.B * lat.C * D) / carcassLat);
  if (sigmaX0 === previous.sigmaX0 && sigmaY0 === previous.sigmaY0) return state;
  let kappa = (state.kappa * previous.sigmaX0) / sigmaX0;
  let alpha = (state.alpha * previous.sigmaY0) / sigmaY0;
  const scaled = Math.hypot(kappa / kappaPeak, alpha / alphaPeak);
  if (scaled > 1) {
    kappa /= scaled;
    alpha /= scaled;
  }
  state.kappa = clamp(kappa, KAPPA_MIN, KAPPA_MAX);
  state.alpha = clamp(alpha, -ALPHA_MAX, ALPHA_MAX);
  return state;
}

/**
 * One exact step of σ·ds/dt + |Vx|·s = u with u held over the step (see the module doc).
 *
 * @param s the state at the start of the step
 * @param u the right-hand side, m/s
 * @param speed |Vx|, m/s, ≥ 0
 * @param sigma relaxation length, m, > 0
 * @param dt step, s, > 0
 */
function relax(s: number, u: number, speed: number, sigma: number, dt: number): number {
  const a = (speed * dt) / sigma;
  // φ(a) = (1 - e^(-a))/a, with its series below 1e-8 where the division would lose precision.
  const phi = a > 1e-8 ? -Math.expm1(-a) / a : 1 - a / 2;
  return s * Math.exp(-a) + (dt / sigma) * phi * u;
}

function checkPositive(name: string, value: number): void {
  if (!(value > 0) || !Number.isFinite(value)) {
    throw new RangeError(`stepTransientSlip needs a positive, finite ${name} (${name}=${value})`);
  }
}

/**
 * Advances the transient slip states of one wheel by one step with given relaxation lengths
 * (spec 4.2, 5), the linear core of `stepTireSlip`. Allocation-free.
 *
 * @param state the wheel's states, updated in place
 * @param Vx wheel centre longitudinal velocity, m/s, wheel frame x
 * @param Vy wheel centre lateral velocity, m/s, wheel frame y (+left)
 * @param omega wheel spin rate, rad/s, positive rolling forward
 * @param R rolling radius, m
 * @param sigmaX longitudinal relaxation length σx, m, > 0
 * @param sigmaY lateral relaxation length σy, m, > 0
 * @param dt step, s, > 0
 * @returns `state`
 */
export function stepTransientSlip(
  state: TransientSlip,
  Vx: number,
  Vy: number,
  omega: number,
  R: number,
  sigmaX: number,
  sigmaY: number,
  dt: number,
): TransientSlip {
  checkPositive('sigmaX', sigmaX);
  checkPositive('sigmaY', sigmaY);
  checkPositive('dt', dt);
  const speed = Math.abs(Vx);
  state.kappa = clamp(relax(state.kappa, omega * R - Vx, speed, sigmaX, dt), KAPPA_MIN, KAPPA_MAX);
  state.alpha = clamp(relax(state.alpha, -Vy, speed, sigmaY, dt), -ALPHA_MAX, ALPHA_MAX);
  return state;
}

/**
 * Force magnitude of the combined slip model (./tire) with D = 1, at normalised slip r along the
 * unit direction (cx, cy) of the normalised slip.
 */
function combinedForce(surface: SurfaceParams, r: number, cx: number, cy: number): number {
  const lon = surface.longitudinal;
  const lat = surface.lateral;
  const fx = magicFormula(r * surface.longitudinalPeakSlip, lon.B, lon.C, 1, lon.E);
  const fy = magicFormula(r * surface.lateralPeakSlipAngle, lat.B, lat.C, 1, lat.E);
  return Math.hypot(fx * cx, fy * cy);
}

/**
 * When the states are past the peak (s > 1) and the motion now drives them back toward zero, the
 * slide has ended: moves them along their direction to the point of the rising side (s ≤ 1) that
 * gives the same force, the deflection the carcass holds (see the module doc). Bisection on the
 * rising side, where the combined force grows with s.
 */
function unloadSlide(
  state: TransientSlip,
  surface: SurfaceParams,
  ux: number,
  uy: number,
  lengths: RelaxationLengths,
): void {
  const kappaPeak = surface.longitudinalPeakSlip;
  const alphaPeak = surface.lateralPeakSlipAngle;
  const sx = state.kappa / kappaPeak;
  const sy = state.alpha / alphaPeak;
  const s = Math.hypot(sx, sy);
  if (!(s > 1) || !Number.isFinite(s)) return;
  // Rate of change of s from the motion alone (the relaxation term only pulls toward the slide's
  // own steady slip): negative when the motion unloads the tire. Each component moves at u/σ with
  // the relaxation length of the current state (past the peak both are near `SIGMA_MIN`), so the
  // test follows the direction in which s actually moves in a combined slide.
  const rate = sx * (ux / (lengths.sigmaX * kappaPeak)) + sy * (uy / (lengths.sigmaY * alphaPeak));
  if (!(rate < 0)) return;
  const cx = sx / s;
  const cy = sy / s;
  const target = combinedForce(surface, s, cx, cy);
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 40; i++) {
    const mid = 0.5 * (lo + hi);
    if (combinedForce(surface, mid, cx, cy) < target) lo = mid;
    else hi = mid;
  }
  const scale = lo / s;
  state.kappa *= scale;
  state.alpha *= scale;
}

/**
 * Advances the transient slip states of one wheel by one step (spec 4.2, 5), with the non-linear
 * relaxation lengths of its carcass on this surface and load, and the elastic unloading of the
 * carcass when a slide ends (see the module doc). Allocation-free.
 *
 * @param state the wheel's states, updated in place
 * @param Vx wheel centre longitudinal velocity, m/s, wheel frame x
 * @param Vy wheel centre lateral velocity, m/s, wheel frame y (+left)
 * @param omega wheel spin rate, rad/s, positive rolling forward
 * @param R rolling radius, m
 * @param surface the surface under the wheel
 * @param Fz vertical load, N; ≤ 0 (off the ground) zeroes the states
 * @param Fz0 reference (static corner) load, N, > 0
 * @param carcassLong longitudinal carcass stiffness Cc,x, N/m, > 0
 * @param carcassLat lateral carcass stiffness Cc,y, N/m, > 0
 * @param dt step, s, > 0
 * @param lengths caller-owned; receives the relaxation lengths used this step, for `lowSpeedSlip`
 * @returns `state`
 */
export function stepTireSlip(
  state: TransientSlip,
  Vx: number,
  Vy: number,
  omega: number,
  R: number,
  surface: SurfaceParams,
  Fz: number,
  Fz0: number,
  carcassLong: number,
  carcassLat: number,
  dt: number,
  lengths: RelaxationLengths,
): TransientSlip {
  checkPositive('carcassLong', carcassLong);
  checkPositive('carcassLat', carcassLat);
  if (Fz <= 0) {
    // Off the ground the carcass has nothing to hold it deflected.
    resetTransientSlip(state);
    relaxationLengths(surface, 0, Fz0, carcassLong, carcassLat, state, lengths);
    return state;
  }
  relaxationLengths(surface, Fz, Fz0, carcassLong, carcassLat, state, lengths);
  const s0 = state.kappa;
  const a0 = state.alpha;
  unloadSlide(state, surface, omega * R - Vx, -Vy, lengths);
  if (state.kappa !== s0 || state.alpha !== a0) {
    relaxationLengths(surface, Fz, Fz0, carcassLong, carcassLat, state, lengths);
  }
  return stepTransientSlip(state, Vx, Vy, omega, R, lengths.sigmaX, lengths.sigmaY, dt);
}

/**
 * Weight of the low-speed damping, 0.5·(1 + cos(π·|Vx|/0.5 m/s)) below 0.5 m/s, else 0
 * (MF-Tyre's fade, Pacejka 3rd ed., chapter 7). 1 at rest, 0 from 0.5 m/s up, with zero slope at
 * both ends.
 *
 * @param Vx wheel centre longitudinal velocity, m/s
 * @returns w, dimensionless, 0..1
 */
export function lowSpeedDampingWeight(Vx: number): number {
  const speed = Math.abs(Vx);
  if (speed >= LOW_SPEED_DAMPING_SPEED) return 0; // NaN falls through and stays NaN
  return 0.5 * (1 + Math.cos((Math.PI * speed) / LOW_SPEED_DAMPING_SPEED));
}

/**
 * Rate of the rotary damper the low-speed damping puts on a wheel's spin, N·m·s/rad: the change of
 * the tire's longitudinal force with the spin, dFx/dω = C_Fκ·w·τ·R/σx0 = Cc,x·w·τ·R, times the
 * radius (see the module doc). 0 from 0.5 m/s up and off the ground. The wheel update integrates
 * it implicitly, so a free wheel settles without chatter at any step.
 *
 * @param Vx wheel centre longitudinal velocity, m/s
 * @param R rolling radius, m
 * @param carcassLong longitudinal carcass stiffness Cc,x, N/m
 * @param dampingTime low-speed damping time constant τ, s
 * @param Fz vertical load, N; ≤ 0 gives 0
 */
export function lowSpeedSpinDampingRate(
  Vx: number,
  R: number,
  carcassLong: number,
  dampingTime: number,
  Fz: number,
): number {
  if (!(Fz > 0)) return 0;
  return carcassLong * lowSpeedDampingWeight(Vx) * dampingTime * R * R;
}

/**
 * The slips the tire model uses: the transient states plus the low-speed damping term (see the
 * module doc). Equal to the states from 0.5 m/s up. Allocation-free; pure (reads `state`, writes
 * only `out`).
 *
 * @param state the wheel's transient slip states, already advanced this step
 * @param Vx wheel centre longitudinal velocity, m/s, wheel frame x
 * @param Vy wheel centre lateral velocity, m/s, wheel frame y (+left)
 * @param omega wheel spin rate, rad/s, positive rolling forward
 * @param R rolling radius, m
 * @param surface the surface under the wheel
 * @param lengths the relaxation lengths `stepTireSlip` used this step (its σx0 and σy0)
 * @param dampingTime low-speed damping time constant τ, s, ≥ 0
 * @param out the object to write into (may not be `state`)
 * @returns `out`
 */
export function lowSpeedSlip(
  state: TransientSlip,
  Vx: number,
  Vy: number,
  omega: number,
  R: number,
  surface: SurfaceParams,
  lengths: RelaxationLengths,
  dampingTime: number,
  out: TransientSlip,
): TransientSlip {
  const w = lowSpeedDampingWeight(Vx) * dampingTime;
  if (w === 0) {
    out.kappa = state.kappa;
    out.alpha = state.alpha;
    return out;
  }
  let kappa = state.kappa - (w / lengths.sigmaX0) * (Vx - omega * R);
  let alpha = state.alpha - (w / lengths.sigmaY0) * Vy;
  // Past the peak a larger slip gives less force: keep the damped slip at or below the peak, or
  // at the states' own slip when they are already past it.
  const kappaPeak = surface.longitudinalPeakSlip;
  const alphaPeak = surface.lateralPeakSlipAngle;
  const limit = Math.max(1, Math.hypot(state.kappa / kappaPeak, state.alpha / alphaPeak));
  const s = Math.hypot(kappa / kappaPeak, alpha / alphaPeak);
  if (s > limit) {
    kappa *= limit / s;
    alpha *= limit / s;
  }
  out.kappa = clamp(kappa, KAPPA_MIN, KAPPA_MAX);
  out.alpha = clamp(alpha, -ALPHA_MAX, ALPHA_MAX);
  return out;
}
