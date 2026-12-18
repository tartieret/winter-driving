/**
 * ESC: electronic stability control (docs/spec.md, section 4.5; Transport Canada, "Electronic
 * Stability Control"; owner-review R21). It compares the car's yaw rate with the yaw rate the
 * driver asks for and brakes single wheels to bring them together, as Transport Canada describes
 * it: against oversteer it brakes the outer front wheel, against understeer the inner rear wheel,
 * and cuts engine torque. It also acts when the body slip angle passes a threshold.
 *
 * **What it measures.** Like a production ESC it reads the yaw rate sensor, the accelerometers,
 * the steering angle, the wheel speed sensors and its own brake pressures (`AidsSensors`), and it
 * carries a nominal model of the car (wheelbase, track, rolling radius, the linear bicycle model's
 * understeer gradient). It never reads the surface or its friction: it estimates the friction from
 * what the accelerometers measure.
 *
 * - **Friction estimate** μ̂ (`AidsState.esc.frictionEstimate`). The measured acceleration in the
 *   road plane, |a|/g from the longitudinal and lateral accelerometers, low-pass filtered
 *   (`ESC_ACCEL_FILTER_TIME`), is a lower bound on the road's friction: a road that gave the car
 *   that much grip has at least that much. So μ̂ rises to it at once. While the car shows it is at
 *   its limit (the yaw rate strays from the linear bicycle model beyond the dead band, or ABS or
 *   TCS acts), the measured acceleration is the friction, and μ̂ falls toward it
 *   (`ESC_FRICTION_FALL_TIME`). Otherwise it relaxes back toward `ESC_FRICTION_ESTIMATE_MAX`
 *   (`ESC_FRICTION_RECOVERY_TIME`): with no sign of a limit, the ECU assumes a good road. Bounded
 *   to `ESC_FRICTION_ESTIMATE_MIN` to `ESC_FRICTION_ESTIMATE_MAX`. The vehicle caps the intended
 *   yaw rate with it on the next step (`AidsSensors.yawRateTarget`, spec 4.5).
 * - **Intended yaw rate** r_t: `AidsSensors.yawRateTarget`, the linear bicycle model
 *   r = Vx·δ / (L + K·Vx²) with the car's own K (`understeerGradient` of ../vehicle, which comes out
 *   at 0 for the MVP sedan: its axles' cornering stiffnesses are proportional to their loads,
 *   owner-review R15), capped at μ̂·g/|Vx|.
 * - **Body slip angle** β̂: atan2(`lateralSpeed`, |`forwardSpeed`|), through a first-order lag
 *   (`ESC_BODY_SLIP_LAG`). `lateralSpeed` is the true value, standing in for a production body
 *   slip estimator (./hook); the lag stands in for that estimator's delay, so ESC catches a slide
 *   no sooner than a production system would. A production estimate also drifts on low friction;
 *   that error is not modelled (it would need a model of the estimator itself).
 *
 * **Control.** Above `ESC_MIN_SPEED`, two errors combine into one yaw moment demand u (+ left,
 * counter-clockwise from above), each beyond its dead band:
 * - yaw: e = r - r_t; beyond its dead band it asks for u = -`ESC_YAW_GAIN`·(|e| - band)·sign(e).
 *   The band depends on the side of the error. A car turning more slowly than asked (e·r ≤ 0,
 *   understeer) gets the wide band `ESC_YAW_DEADBAND` + `ESC_YAW_DEADBAND_SHARE`·|r_t|, which
 *   tolerates the car's own understeer: the linear model is neutral (K = 0), but the assembled car
 *   understeers a little from its front drive force and load transfer (owner-review R15: a few per
 *   cent of yaw rate at 0.5 g on dry), and a production ESC leaves normal driving alone. A car
 *   turning faster than asked (e·r > 0, oversteer) gets the narrow band `ESC_OVERSTEER_DEADBAND` +
 *   `ESC_OVERSTEER_DEADBAND_SHARE`·|r_t|: the car never does that in steady driving, and on snow a
 *   tail that starts to slide shows only a small yaw rate excess while the body slip builds
 *   (owner-review, V9 calibration).
 * - body slip: beyond `ESC_BODY_SLIP_THRESHOLD` (spec 4.5: 6°), u += `ESC_BODY_SLIP_GAIN`·
 *   (|β̂| - threshold)·sign(β̂): a car moving to the left of its heading (β̂ > 0) has its nose
 *   to the right of its path and needs a moment to the left.
 * - **Body slip first**, for a slide: the body slip has the tail-out sign (β̂·r < 0), is past
 *   `ESC_BODY_SLIP_PRIORITY_SHARE` of the threshold, and grows (its rate away from zero, `bodySlipRate`,
 *   above `ESC_BODY_SLIP_GROWTH_MIN`). Then (1) a yaw demand that adds rotation (u·r > 0: the
 *   inner rear brake while the tail is out) is dropped, since it would grow the slip; and (2) the
 *   body slip rule acts from the priority share instead of the threshold, u += `ESC_BODY_SLIP_GAIN`·
 *   (|β̂| - share·threshold)·sign(β̂), so the outer front brake replaces the dropped demand and is
 *   never blocked. A body slip that does not grow (a steady corner at the limit on snow, where β̂
 *   reaches about 3.4° with the tail-out sign) leaves the understeer intervention alone. Production
 *   ESC judges stability from the body slip and its rate and gives them priority over the yaw rate
 *   error (van Zanten, SAE 2000-01-1633): a sliding car's yaw rate can fall below the intended one
 *   while its tail is out, and braking the inner rear then feeds the slide. The share and the rate
 *   are calibration (owner-review R26, V9 and the brake sweep in tests/validation/liftOff.test.ts).
 * The demand u becomes a brake pressure on one wheel, on the side of the moment (braking a wheel
 * on the left gives a moment to the left):
 * - **Oversteer** (u slows the car's rotation, u·r ≤ 0, or the body slip rule acts in the same
 *   direction): the front wheel on that side, which is the outer front wheel of the turn. While the
 *   driver brakes, ESC also releases the inner rear wheel (a pressure ceiling of
 *   `ESC_OVERSTEER_REAR_CEILING`, ./driverAids): the braked inner rear both pulls the car into
 *   the turn and spends the rear grip the tail needs, and releasing it gives that grip back.
 *   Production ESC lowers as well as raises single wheels' pressures (van Zanten, SAE
 *   2000-01-1633); the released wheel shows in `wheels` while the pedal is pressed.
 * - **Understeer** (u adds to the rotation): the rear wheel on that side, the inner rear wheel,
 *   and an engine torque cut (`ESC_TORQUE_CUT_GAIN`).
 * The pressure is |u|, at most 1, as a request (./driverAids): the wheel's demand is the higher of
 * the pedal and the request. With ABS on, ABS has the last word on that wheel. With ABS off,
 * nothing then stops the request locking the wheel, so ESC limits it by the wheel's slip
 * (`ESC_SLIP_LIMIT`), read from the wheel speed sensor against the speed of that corner of the
 * body (./hook: off means off, nothing replaces ABS).
 *
 * Nothing here allocates during a step. Deterministic: no clock, no random number.
 */

import type { AidsState } from '../types';
import { GRAVITY } from '../units';
import { understeerGradient } from '../vehicle';
import { deriveChassis, type VehicleParams } from '../vehicles/params';
import type { BrakeAid, BrakeRequest } from './driverAids';
import type { AidsSensors } from './hook';

const DEG = Math.PI / 180;

/** Forward speed under which ESC never intervenes, m/s (18 km/h). */
export const ESC_MIN_SPEED = 5;
/** Fixed part of the yaw rate dead band against understeer, rad/s (about 2.9°/s). */
export const ESC_YAW_DEADBAND = 0.05;
/** Part of the understeer dead band that grows with the intended yaw rate, dimensionless. */
export const ESC_YAW_DEADBAND_SHARE = 0.15;
/** Fixed part of the yaw rate dead band against oversteer, rad/s (about 0.6°/s). */
export const ESC_OVERSTEER_DEADBAND = 0.01;
/** Part of the oversteer dead band that grows with the intended yaw rate, dimensionless. */
export const ESC_OVERSTEER_DEADBAND_SHARE = 0.03;
/** Brake pressure per rad/s of yaw rate error beyond the dead band, 0..1 per rad/s. */
export const ESC_YAW_GAIN = 4;
/** Body slip angle beyond which ESC acts, rad (spec 4.5: 6°). */
export const ESC_BODY_SLIP_THRESHOLD = 6 * DEG;
/** Brake pressure per rad of body slip angle beyond the threshold, 0..1 per rad (0.2 per degree). */
export const ESC_BODY_SLIP_GAIN = 0.2 / DEG;
/** Time constant of the body slip estimate's lag, s. */
export const ESC_BODY_SLIP_LAG = 0.1;
/**
 * Share of the body slip threshold beyond which a growing tail-out body slip comes first: a demand
 * that would grow it is dropped and the body slip rule acts from there, dimensionless.
 */
export const ESC_BODY_SLIP_PRIORITY_SHARE = 0.35;
/**
 * Rate of growth of the body slip angle, away from zero, above which the body slip counts as
 * growing (a slide, not a steady corner), rad/s (0.5°/s).
 */
export const ESC_BODY_SLIP_GROWTH_MIN = 0.5 * DEG;
/** Brake pressure ceiling on the inner rear wheel during an oversteer intervention, 0..1. */
export const ESC_OVERSTEER_REAR_CEILING = 0;
/** Engine torque cut per unit of understeer brake pressure, dimensionless. */
export const ESC_TORQUE_CUT_GAIN = 1;
/** Brake pressure under which ESC leaves a wheel alone, 0..1. */
export const ESC_MIN_PRESSURE = 0.02;
/** Wheel slip above which ESC lowers its own request while ABS is off, dimensionless. */
export const ESC_SLIP_LIMIT = 0.15;
/** Rate at which the slip limiter moves a wheel's pressure limit, 1/s. */
export const ESC_SLIP_LIMITER_RATE = 5;

/** Lowest friction estimate, dimensionless. */
export const ESC_FRICTION_ESTIMATE_MIN = 0.1;
/** Highest friction estimate, and its value after a reset, dimensionless. */
export const ESC_FRICTION_ESTIMATE_MAX = 1;
/** Time constant of the filter on the measured acceleration, s. */
export const ESC_ACCEL_FILTER_TIME = 0.05;
/** Time constant of the friction estimate's fall toward the measured acceleration at the limit, s. */
export const ESC_FRICTION_FALL_TIME = 0.3;
/** Time constant of the friction estimate's recovery away from the limit, s. */
export const ESC_FRICTION_RECOVERY_TIME = 3;

const FL = 0;
const FR = 1;
const RL = 2;
const RR = 3;

export class Esc implements BrakeAid {
  /** Filtered measured acceleration in the road plane over g, dimensionless. */
  measuredFriction = 0;
  /** The friction estimate μ̂, dimensionless. */
  frictionEstimate = ESC_FRICTION_ESTIMATE_MAX;
  /** The lagged body slip estimate β̂, rad. */
  bodySlip = 0;
  /** Rate of change of the body slip estimate, lagged, rad/s. */
  bodySlipRate = 0;
  /** Yaw moment demand of the last step, as a brake pressure, + left. */
  demand = 0;
  /** Per wheel: the slip limiter's pressure limit, 0..1 (used while ABS is off). */
  readonly pressureLimit: number[] = [1, 1, 1, 1];

  private ax = 0;
  private ay = 0;
  private started = false;
  private readonly wheelbase: number;
  private readonly understeerGradient: number;
  private readonly rollingRadius: number;
  /** Per wheel: lateral position, m, + left. */
  private readonly lateralPosition: readonly number[];

  /** @param params the car: the ECU's nominal wheelbase, track, rolling radius and understeer gradient */
  constructor(params: Readonly<VehicleParams>) {
    this.wheelbase = params.wheelbase;
    this.understeerGradient = understeerGradient(deriveChassis(params));
    this.rollingRadius = params.rollingRadius;
    const tf = params.trackFront / 2;
    const tr = params.trackRear / 2;
    this.lateralPosition = [tf, -tf, tr, -tr];
  }

  reset(): void {
    this.measuredFriction = 0;
    this.frictionEstimate = ESC_FRICTION_ESTIMATE_MAX;
    this.bodySlip = 0;
    this.bodySlipRate = 0;
    this.demand = 0;
    for (let i = 0; i < 4; i++) this.pressureLimit[i] = 1;
    this.ax = 0;
    this.ay = 0;
    this.started = false;
  }

  update(s: Readonly<AidsSensors>, state: AidsState, out: BrakeRequest): void {
    const dt = s.dt;
    const Vx = s.forwardSpeed;
    const speed = Math.abs(Vx);
    const r = s.yawRate;

    // Body slip estimate, lagged.
    const beta = speed < 1 ? 0 : Math.atan2(s.lateralSpeed, speed);
    if (this.started) {
      const k = dt / (ESC_BODY_SLIP_LAG + dt);
      const previous = this.bodySlip;
      this.bodySlip += k * (beta - this.bodySlip);
      this.bodySlipRate += k * ((this.bodySlip - previous) / dt - this.bodySlipRate);
    } else {
      this.bodySlip = beta;
      this.bodySlipRate = 0;
    }

    // Yaw rate error against the intended yaw rate, beyond the dead band.
    const target = s.yawRateTarget;
    const band = ESC_YAW_DEADBAND + ESC_YAW_DEADBAND_SHARE * Math.abs(target);
    const e = r - target;
    const yawBand =
      e * r > 0 ? ESC_OVERSTEER_DEADBAND + ESC_OVERSTEER_DEADBAND_SHARE * Math.abs(target) : band;
    const yawExcess = Math.max(0, Math.abs(e) - yawBand);

    // Friction estimate from the measured acceleration.
    this.updateFriction(s, state, speed, band);

    // Moment demand, as a brake pressure, + left.
    let betaExcess = Math.max(0, Math.abs(this.bodySlip) - ESC_BODY_SLIP_THRESHOLD);
    let u = 0;
    if (speed >= ESC_MIN_SPEED && Vx > 0) {
      let yawDemand = -ESC_YAW_GAIN * yawExcess * Math.sign(e);
      // Body slip first (see the module doc): a tail-out slip past the priority share that grows.
      const pastPriority =
        Math.abs(this.bodySlip) - ESC_BODY_SLIP_PRIORITY_SHARE * ESC_BODY_SLIP_THRESHOLD;
      const tailOut = this.bodySlip * r < 0;
      const growing = this.bodySlipRate * Math.sign(this.bodySlip) > ESC_BODY_SLIP_GROWTH_MIN;
      if (pastPriority > 0 && tailOut && growing) {
        // Drop a demand that would add rotation, and act against the slip from the priority share.
        if (yawDemand * r > 0) yawDemand = 0;
        betaExcess = Math.max(betaExcess, pastPriority);
      }
      u = yawDemand + ESC_BODY_SLIP_GAIN * betaExcess * Math.sign(this.bodySlip);
    }
    this.demand = u;
    const pressure = Math.min(1, Math.abs(u));

    const esc = state.esc;
    esc.frictionEstimate = this.frictionEstimate;
    const wheels = esc.wheels as unknown as boolean[];
    for (let i = 0; i < 4; i++) wheels[i] = false;
    esc.torqueCut = 0;
    esc.active = false;
    this.limitSlip(s, state.abs.enabled);
    if (pressure < ESC_MIN_PRESSURE) return;

    const left = u > 0;
    const slipRule = betaExcess > 0 && Math.sign(this.bodySlip) === Math.sign(u);
    const oversteer = u * r <= 0 || slipRule;
    const wheel = oversteer ? (left ? FL : FR) : left ? RL : RR;
    const limited = state.abs.enabled
      ? pressure
      : Math.min(pressure, this.pressureLimit[wheel] ?? 1);
    if (limited >= ESC_MIN_PRESSURE) {
      out.pressure[wheel] = limited;
      wheels[wheel] = true;
      esc.active = true;
    }
    if (oversteer) {
      // Release the inner rear wheel (the rear wheel on the other side of the moment).
      const innerRear = left ? RR : RL;
      out.ceiling[innerRear] = ESC_OVERSTEER_REAR_CEILING;
      if (s.input.brake > 0) {
        wheels[innerRear] = true;
        esc.active = true;
      }
    }
    if (!oversteer) {
      esc.torqueCut = Math.min(1, ESC_TORQUE_CUT_GAIN * pressure);
      esc.active = true;
    }
  }

  /** The friction estimate (see the module doc). */
  private updateFriction(
    s: Readonly<AidsSensors>,
    state: Readonly<AidsState>,
    speed: number,
    band: number,
  ): void {
    const dt = s.dt;
    if (this.started) {
      const k = dt / (ESC_ACCEL_FILTER_TIME + dt);
      this.ax += k * (s.longitudinalAcceleration - this.ax);
      this.ay += k * (s.lateralAcceleration - this.ay);
    } else {
      this.ax = s.longitudinalAcceleration;
      this.ay = s.lateralAcceleration;
      this.started = true;
    }
    const measured = Math.hypot(this.ax, this.ay) / GRAVITY;
    this.measuredFriction = measured;
    let mu = this.frictionEstimate;
    if (measured >= mu) {
      mu = measured;
    } else if (speed >= ESC_MIN_SPEED && this.atLimit(s, state, speed, band)) {
      mu += (dt / (ESC_FRICTION_FALL_TIME + dt)) * (measured - mu);
    } else {
      mu += (dt / (ESC_FRICTION_RECOVERY_TIME + dt)) * (ESC_FRICTION_ESTIMATE_MAX - mu);
    }
    this.frictionEstimate = Math.min(
      ESC_FRICTION_ESTIMATE_MAX,
      Math.max(ESC_FRICTION_ESTIMATE_MIN, mu),
    );
  }

  /**
   * Whether the car shows it is at its friction limit: its yaw rate strays from the linear
   * bicycle model's (uncapped) beyond the dead band, or ABS or TCS acted on the last step.
   */
  private atLimit(
    s: Readonly<AidsSensors>,
    state: Readonly<AidsState>,
    speed: number,
    band: number,
  ): boolean {
    if (state.abs.active || state.tcs.active) return true;
    const Vx = s.forwardSpeed;
    const linear =
      (Vx * s.roadWheelAngle) / (this.wheelbase + this.understeerGradient * speed * speed);
    return Math.abs(s.yawRate - linear) > band;
  }

  /**
   * The slip limiter for ABS off: per wheel, a pressure limit that falls while the wheel's slip is
   * above `ESC_SLIP_LIMIT` and rises back otherwise. The slip is read from the wheel speed sensor
   * against the speed of that corner of the body along the car, Vx - r·y.
   */
  private limitSlip(s: Readonly<AidsSensors>, absOn: boolean): void {
    const step = ESC_SLIP_LIMITER_RATE * s.dt;
    for (let i = 0; i < 4; i++) {
      const limit = this.pressureLimit[i] ?? 1;
      if (absOn) {
        this.pressureLimit[i] = 1;
        continue;
      }
      const ref = s.forwardSpeed - s.yawRate * (this.lateralPosition[i] ?? 0);
      const v = Math.abs(s.wheelSpin[i] ?? 0) * this.rollingRadius;
      const slip = ref > 1 ? (ref - v) / ref : 0;
      // Past the limit, from the pressure the wheel has now, so the cut acts at once.
      this.pressureLimit[i] =
        slip > ESC_SLIP_LIMIT
          ? Math.max(0, Math.min(limit, s.brakePressure[i] ?? 0) - step)
          : Math.min(1, limit + step);
    }
  }
}
