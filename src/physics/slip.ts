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
 * σ·dα'/dt = -Vy, so σ·κ' and σ·α' are the tire's deflections, and the tire acts as a spring
 * whose force builds over a rolling distance σ instead of jumping to its steady value.
 *
 * **Integration.** For the inputs held over the step (zero-order hold), both equations are linear
 * with constant coefficients, so `stepTransientSlip` uses their exact solution:
 *
 *   s(t + dt) = s·e^(-a) + (dt/σ)·φ(a)·u,   a = |Vx|·dt/σ,   φ(a) = (1 - e^(-a))/a,
 *
 * with u the right-hand side. It is exact for a step change in slip at any speed, unconditionally
 * stable (0 < e^(-a) ≤ 1, and the new state lies between the old one and the steady value, so it
 * never overshoots), and finite at Vx = 0 (φ(0) = 1, where it becomes s + dt·u/σ). Explicit Euler
 * would need a < 2, which fails above |Vx| = 2σ/dt (400 m/s at σ = 0.2 m and 1 ms: never in
 * practice), but implicit Euler under-damps the decay at high speed (a = 0.25 at 50 m/s gives
 * 1/(1 + a) = 0.800 for e^(-a) = 0.779). The exact form costs one `Math.expm1` per state, and the
 * velocities it uses are the step's current ones, which keeps the coupling with the body and the
 * wheel symplectic (see "How the assembly uses this").
 *
 * **Bounds.** κ' stays in [-1, `KAPPA_MAX`] and α' in [-π/2, π/2]. Without a power source that
 * spins a wheel backward (the MVP has no reverse gear), ω ≥ 0 when the car rolls forward, so
 * κ' ≥ -1; when it rolls backward (Vx < 0) a braked wheel gives κ' in [0, 1] (+1 locked) and a
 * spinning one κ' > 0. The upper bound only stops wheel spin at near-zero speed from growing κ'
 * without limit (its steady value (ω·R - Vx)/|Vx| tends to infinity there), past where the tire
 * curve carries any meaning. A powered reverse would need the lower bound lowered to -KAPPA_MAX.
 * |α'| ≤ π/2 is a sideways slide; α' approximates the tangent of the slip angle, and the bound
 * stops it from growing without limit when the car slides sideways at near-zero forward speed.
 *
 * **Low-speed damping.** At low speed the slip states hardly relax (their time constant σ/|Vx|
 * grows without limit), so each tire is an undamped spring of stiffness C/σ (C the slip stiffness)
 * between the road and the car. A braked car on a slope would then rock on its tires instead of
 * holding still (V12). Below `LOW_SPEED_DAMPING_SPEED` (0.5 m/s, spec 4.2), `lowSpeedSlip` adds a
 * damping term to the slips the tire model uses, as MF-Tyre does (Pacejka, 3rd ed., chapter 7,
 * the low-speed damping coefficient faded in below VXLOW by 0.5·(1 + cos(π·|Vx|/VXLOW))):
 *
 *   κ = κ' - w·(τ/σx)·(Vx - ω·R),   α = α' - w·(τ/σy)·Vy,   w = 0.5·(1 + cos(π·|Vx|/0.5 m/s)).
 *
 * At low speed dκ'/dt = -(Vx - ω·R)/σx, so the term is τ·dκ'/dt: through the tire's slip stiffness
 * it is a damper of rate C·τ/σ in parallel with the tire spring C/σ (a Kelvin-Voigt element of
 * time constant τ, `VehicleParams.lowSpeedSlipDampingTime`). Because it goes through the tire
 * model, the damping force can never exceed the friction ellipse (no hidden grip), and it acts
 * equally on the wheel and on the body. w is 1 at rest, fades smoothly (zero slope at both ends)
 * and is 0 from 0.5 m/s up, so it leaves normal driving untouched. The damped slips are clamped to
 * the same bounds as the states.
 *
 * **How the assembly uses this (#13, #14).** Each step, per wheel in contact: compute Vx, Vy with
 * `wheelCentreVelocity` from the current body velocities and steer angle; call
 * `stepTransientSlip` with them and the current spin rate; call `lowSpeedSlip` with the same
 * inputs; feed its `kappa` and `alpha` to `computeTireForces`; then integrate the wheel spin and
 * the body with those forces. Using the slip states advanced with the current velocities and then
 * forces from them makes the tire spring symplectic Euler, stable for the tire-on-wheel mode
 * (about 200 rad/s on dry asphalt, 0.2 rad per step). `WheelState.slipRatio` and `slipAngle`
 * report the states κ' and α' (not the damped slips, which equal them from 0.5 m/s up). The
 * damping also acts on the wheel spin: its rate on a wheel is C·τ/σ against the wheel's
 * equivalent mass I/R², so `lowSpeedSlipDampingTime` is kept small enough (see sedan.ts) that an
 * explicit wheel update stays non-oscillating; a wheel model that integrates spin implicitly can
 * use dκ/dω = w·τ·R/σx. A wheel off the ground keeps its states: reset them with
 * `resetTransientSlip` only when the car is placed (scenario start, reset).
 *
 * Non-finite inputs (NaN, ±Infinity) are not hidden: they give non-finite states, which the
 * physics worker (#20) detects in the state it publishes, as the tire model's doc explains.
 *
 * Cost: allocation-free; the step and the damped slips write into objects the caller owns.
 */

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

/** The transient slip states of one wheel. */
export interface TransientSlip {
  /** Transient slip ratio κ', dimensionless, positive when driving, -1 locked rolling forward. */
  kappa: number;
  /** Transient slip angle α', rad, Pacejka's sign (positive gives a leftward force). */
  alpha: number;
}

/** Zeroed transient slip states (a wheel at rest with an undeflected tire), to be reused. */
export function createTransientSlip(): TransientSlip {
  return { kappa: 0, alpha: 0 };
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
 * Advances the transient slip states of one wheel by one step (spec 4.2, 5). Allocation-free.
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
 * The slips the tire model uses: the transient states plus the low-speed damping term (see the
 * module doc). Equal to the states from 0.5 m/s up. Allocation-free; pure (reads `state`, writes
 * only `out`).
 *
 * @param state the wheel's transient slip states, already advanced this step
 * @param Vx wheel centre longitudinal velocity, m/s, wheel frame x
 * @param Vy wheel centre lateral velocity, m/s, wheel frame y (+left)
 * @param omega wheel spin rate, rad/s, positive rolling forward
 * @param R rolling radius, m
 * @param sigmaX longitudinal relaxation length σx, m, > 0
 * @param sigmaY lateral relaxation length σy, m, > 0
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
  sigmaX: number,
  sigmaY: number,
  dampingTime: number,
  out: TransientSlip,
): TransientSlip {
  const w = lowSpeedDampingWeight(Vx) * dampingTime;
  if (w === 0) {
    out.kappa = state.kappa;
    out.alpha = state.alpha;
    return out;
  }
  out.kappa = clamp(state.kappa - (w / sigmaX) * (Vx - omega * R), KAPPA_MIN, KAPPA_MAX);
  out.alpha = clamp(state.alpha - (w / sigmaY) * Vy, -ALPHA_MAX, ALPHA_MAX);
  return out;
}
