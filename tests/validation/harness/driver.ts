/**
 * TEST DRIVER, NEVER SHIPPED. A closed-loop path follower for the constant-radius validation runs
 * (docs/spec.md, section 11, V6 to V9), standing in for the human who holds the car on the circle.
 *
 * It lives under tests/ on purpose: the app's input layer never steers for the driver (Product
 * Rule 2). This driver only produces a `DriverInput`, as a person on a gamepad would; it reads the
 * car's position, heading and speed (what a driver sees), never touches the car's state, and its
 * steering passes through the same input clamping and steering ratio as anyone's.
 *
 * Steering (road-wheel angle, rad, + left), a Stanley-type law with integral action:
 *   δ = atan(L·κ) + k_ψ·ψe + atan(k_e·e / (|v| + v0)) + k_i·∫e dt
 * where κ is the path curvature, ψe the path heading minus the car's course (heading plus body slip
 * angle: the way the car is actually moving), e the distance to the right of the path. The
 * integral takes up the extra steer an understeering car needs. Anti-windup: the integral stops
 * while the steering is at full lock.
 *
 * Speed (optional): a PI controller on the throttle toward a target speed that may change with
 * time (a slow ramp for V6), with the brake released. Without a target, the pedals come from the
 * base input.
 *
 * `release`: once it holds, the driver lets go of the loop and holds the steering wheel where it
 * is (the fixed-steer convention of the lift-off test, ISO 9816), and the pedals come from the base
 * input from then on. With `releaseRamp`, the throttle and brake move from the driver's last values
 * to the base input's linearly over that time (V8's "throttle lifted in 0.1 s"); without it they
 * jump to the base input in one step.
 */

import type { DriverInput, VehicleState } from '../../../src/physics/types';
import { SEDAN } from '../../../src/physics/vehicles/sedan';
import type { InputSource } from './inputs';
import type { Path, PathError } from './worlds';

export interface PathDriverOptions {
  /** The path to hold. */
  path: Path;
  /** Pedals, handbrake and aid switches (and the pedals after `release`). */
  base: InputSource;
  /** Target speed, m/s, at run time t, s. Omit to take the pedals from `base`. */
  speed?: (t: number) => number;
  /** Let go of the loop the first step this holds (latched). */
  release?: (state: Readonly<VehicleState>) => boolean;
  /**
   * After `release`, time over which the throttle and brake move from the driver's last values to
   * the base input's, s (default 0: a step).
   */
  releaseRamp?: number;
  /** Gains (defaults below). */
  gains?: Partial<PathDriverGains>;
}

export interface PathDriverGains {
  /** Heading gain k_ψ, dimensionless. */
  heading: number;
  /** Cross-track gain k_e, 1/s. */
  crossTrack: number;
  /** Cross-track softening speed v0, m/s. */
  softening: number;
  /** Integral gain k_i, rad/(m·s). */
  integral: number;
  /** Throttle proportional gain, 1/(m/s). */
  speedP: number;
  /** Throttle integral gain, 1/m. */
  speedI: number;
}

export const DEFAULT_PATH_DRIVER_GAINS: Readonly<PathDriverGains> = {
  heading: 1,
  crossTrack: 0.5,
  softening: 1,
  integral: 0.002,
  speedP: 0.3,
  speedI: 0.1,
};

/** The closed-loop test driver (see the module doc). */
export class PathDriver implements InputSource {
  /** Whether `release` has fired; the time it did, s. */
  releasedAt: number | undefined;
  private readonly gains: PathDriverGains;
  private readonly error: PathError = { offsetRight: 0, headingError: 0, curvature: 0 };
  private crossTrackIntegral = 0;
  private speedIntegral = 0;
  private lastTime = 0;
  private steer = 0;
  private throttle = 0;
  private brake = 0;

  constructor(readonly options: PathDriverOptions) {
    this.gains = { ...DEFAULT_PATH_DRIVER_GAINS, ...options.gains };
  }

  reset(): void {
    this.options.base.reset();
    this.releasedAt = undefined;
    this.crossTrackIntegral = 0;
    this.speedIntegral = 0;
    this.lastTime = 0;
    this.steer = 0;
    this.throttle = 0;
    this.brake = 0;
  }

  sample(state: Readonly<VehicleState>, out: DriverInput): void {
    const o = this.options;
    o.base.sample(state, out);
    const t = state.time;
    const dt = Math.max(0, t - this.lastTime);
    this.lastTime = t;
    if (this.releasedAt === undefined && o.release?.(state)) this.releasedAt = t;
    if (this.releasedAt !== undefined) {
      out.steer = this.steer;
      const ramp = o.releaseRamp ?? 0;
      const u = ramp > 0 ? Math.min(1, (t - this.releasedAt) / ramp) : 1;
      out.throttle = this.throttle + (out.throttle - this.throttle) * u;
      out.brake = this.brake + (out.brake - this.brake) * u;
      return;
    }
    const g = this.gains;
    const e = o.path.error(state.position, state.heading + state.bodySlipAngle, this.error);
    const v = state.speed;
    const delta =
      Math.atan(SEDAN.wheelbase * e.curvature) +
      g.heading * e.headingError +
      Math.atan((g.crossTrack * e.offsetRight) / (v + g.softening)) +
      g.integral * this.crossTrackIntegral;
    const steer = delta / SEDAN.maxRoadWheelAngle;
    if (Math.abs(steer) < 1) this.crossTrackIntegral += e.offsetRight * dt;
    this.steer = Math.max(-1, Math.min(1, steer));
    out.steer = this.steer;

    if (o.speed) {
      const speedError = o.speed(t) - state.velocity.x;
      const throttle = g.speedP * speedError + g.speedI * this.speedIntegral;
      if (throttle > 0 && throttle < 1) this.speedIntegral += speedError * dt;
      else if (throttle <= 0 && speedError > 0) this.speedIntegral += speedError * dt;
      else if (throttle >= 1 && speedError < 0) this.speedIntegral += speedError * dt;
      out.throttle = Math.max(0, Math.min(1, throttle));
      out.brake = 0;
    }
    this.throttle = out.throttle;
    this.brake = out.brake;
  }
}

/** A closed-loop test driver (see `PathDriver`). */
export function pathDriver(options: PathDriverOptions): PathDriver {
  return new PathDriver(options);
}
