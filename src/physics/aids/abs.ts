/**
 * ABS: a per-wheel brake pressure modulator with build, hold and release phases (docs/spec.md,
 * section 4.5; owner-review R18).
 *
 * **What it measures.** Like a production ABS, it reads the four wheel speed sensors (the spin
 * rates of `AidsSensors.wheelSpin` times the nominal rolling radius), the yaw rate sensor the car
 * carries for ESC, the pedals and its own brake pressures (`AidsSensors.brakePressure`), and it
 * carries a nominal model of the car (mass, track, brake torque per unit pressure, wheel inertias,
 * drag area), as a production ECU does. It never reads the body's speed, the slip the tire model
 * computes, or the surface's friction: it infers the road from the wheels.
 *
 * - **Wheel speed and acceleration.** v = |ω|·R per wheel (the sensors do not see the direction);
 *   its acceleration is the step's difference, low-pass filtered (`ABS_ACCEL_FILTER_TIME`), as a
 *   production unit filters its sensor signal.
 * - **Which wheels count.** A driven wheel the engine may be spinning says nothing of the car's
 *   speed: under throttle the driven wheels are left out, and a driven wheel that has spun up
 *   stays out after the throttle closes until it is back within `ABS_STABLE_SLIP` of the car's
 *   speed (the undriven wheels, or the reference while they are slower).
 * - **Deceleration estimate** (how fast the car is slowing). The braking force the counted wheels
 *   pass to the road, from the brake model and the wheel speed sensors: per wheel
 *   (brake torque + I·ω̇)/R, leaving out the brake torque of a wheel turning slower than
 *   `ABS_LOCKED_SHARE` of the reference (a locked wheel passes only part of it to the road),
 *   summed and divided by the mass, then filtered (`ABS_REFERENCE_DECEL_FILTER_TIME`) and bounded
 *   (`ABS_REFERENCE_DECEL_MIN`, `ABS_REFERENCE_DECEL_MAX`). It adds the air drag at the reference
 *   speed and a dry-road rolling resistance (`ABS_AIR_DENSITY`, `ABS_ROLLING_RESISTANCE`), and
 *   leaves out engine braking and the extra rolling resistance of snow, so it is slightly low. It
 *   depends on the brake pressures the ABS itself sets and only weakly (through the drag and the
 *   locked-wheel test) on the reference speed, so an error in the reference barely feeds back
 *   into it. While ABS is switched off it keeps measuring (`observe`), so switched on mid-skid it
 *   knows the car's speed.
 * - **Reference speed** (the ABS's estimate of the car's speed, which the wheel slips are measured
 *   against). It follows the fastest counted wheel up at once ("select-high":
 *   a wheel with no engine torque on it cannot turn faster than the road). While every counted
 *   wheel is slower, it ramps down instead: at the deceleration estimate while ABS regulates a
 *   wheel, because then every wheel may be slipping, or while every wheel is locked; at
 *   `ABS_REFERENCE_DECEL_MAX` otherwise, so it follows the wheels of a car braking gently (a wheel
 *   heading for a lock falls faster than that, so its slip still shows). When the fastest counted
 *   wheel ends its re-acceleration after a release (the peak of its speed), or rolls with no brake
 *   on it, its speed is close to the road speed: a reference above it comes down to it. This is
 *   the textbook arrangement (Bosch, *Automotive Handbook*, "Antilock braking system": reference
 *   speed from the wheel speeds, its slope extrapolated between the re-acceleration peaks). Its
 *   known limit: on snow the wheels never spin all the way back up to the car's speed between
 *   cycles, so the reference runs low (by up to 1.5 m/s, ./abs.test.ts); the slip then reads
 *   small and the wheels run a little deeper before a release, which costs little on snow, where
 *   a locked tire keeps most of its peak grip.
 * - **Slip** of a wheel, from the ABS's point of view: λ = (v_ref,i - v) / v_ref,i, positive
 *   braking, with v_ref,i = v_ref - |r|·t/2 (yaw rate r, the track t of the wheel's axle). In a
 *   turn the inner wheels roll slower than the outer ones by about |r|·t with no slip at all; the
 *   sensors do not tell forward from backward travel (a car sliding backward after a spin), so the
 *   ECU cannot know which side is inner and splits the difference: every wheel reads within
 *   |r|·t/(2·v) of its true slip. A speed sample from a wheel in a turn sets the reference |r|·t
 *   above it, in case it is an inner wheel, so the outer wheels never read their slip low.

 * **Control cycle per wheel** (after the Bosch cycle with thresholds -a, +a and λ1; accelerations
 * are taken relative to the estimated deceleration of the car, so the thresholds mean the same on
 * snow and on dry asphalt):
 * - **Off** (not regulating): the wheel follows its pressure source. Regulation starts when the
 *   wheel decelerates faster than the car by more than `ABS_WHEEL_DECEL_THRESHOLD` (-a) with a
 *   slip above `ABS_STABLE_SLIP` (a wheel slows briefly while its tire force builds under a gentle
 *   pedal): hold, or release at once if its slip already exceeds λ1 (`ABS_RELEASE_SLIP`). A wheel
 *   past `ABS_LOCK_SLIP` is released whatever its deceleration. Once regulating, a hold needs only
 *   a slip above -`ABS_STABLE_SLIP` (not a wheel TCS brakes down from a spin).
 * - **Hold** after a deceleration peak: pressure kept. If the slip passes λ1, release; if the
 *   deceleration falls back under -a, the wheel has found a stable slip: build.
 * - **Release:** pressure dumped toward zero (at the hydraulic rate of ../brakes), down to at least
 *   `ABS_RELEASE_DEPTH` of the pressure at which the wheel broke away, and until the wheel picks up
 *   faster than the car by `ABS_WHEEL_ACCEL_THRESHOLD` (+a) or is back under `ABS_STABLE_SLIP`.
 * - **Hold** while the wheel re-accelerates. Back under `ABS_STABLE_SLIP`, or once its
 *   acceleration falls back under +a close to the reference (slip under λ1), it builds again. If
 *   it stops picking up with its slip still above λ1, the pressure goes down further (reported as
 *   release).
 * - **Build:** at the full hydraulic rate until the wheel has once broken away in this regulation;
 *   after that fast up to `ABS_FAST_BUILD_FRACTION` of the last break-away pressure, then in
 *   pulses (`ABS_PULSE_BUILD_TIME` of build, `ABS_PULSE_HOLD_TIME` of hold), so the slip creeps up
 *   to just past the peak of the tire's curve; then the wheel decelerates beyond -a again and the
 *   cycle repeats. The ABS never knows where the peak is: the wheel's deceleration shows when it has
 *   passed it. If the build reaches the source pressure and stays there for `ABS_EXIT_TIME`
 *   without the wheel breaking away, the wheel goes back to its source (off).
 * - Below `ABS_MIN_SPEED` reference speed, or with no pressure asked for, the wheel is off.
 *
 * The ABS regulates every wheel that has a pressure source, whatever it is: the pedal, TCS or ESC
 * (./driverAids settles the sources into one demand per wheel). Its target caps the demand; it never
 * adds pressure beyond it. A lower release slip asked for a wheel (ESC, ./driverAids) replaces λ1.
 *
 * Nothing here allocates during a step. Deterministic: no clock, no random number.
 */

import type { AbsPhase, AidsState } from '../types';
import { GRAVITY } from '../units';
import type { VehicleParams } from '../vehicles/params';
import type { AidsSensors } from './hook';

/** Reference speed under which ABS hands every wheel back to its source, m/s (5.4 km/h). */
export const ABS_MIN_SPEED = 1.5;
/**
 * Wheel deceleration beyond the car's estimated deceleration that starts a hold or release (-a),
 * m/s², as a positive value.
 */
export const ABS_WHEEL_DECEL_THRESHOLD = 1.0 * GRAVITY;
/**
 * Wheel acceleration above the car's estimated one that ends a release and, falling back, ends the
 * hold after it (+a), m/s².
 */
export const ABS_WHEEL_ACCEL_THRESHOLD = 0.5 * GRAVITY;
/**
 * A wheel turning slower than this share of the reference speed counts as locked: its brake torque
 * is left out of the deceleration estimate. Dimensionless.
 */
export const ABS_LOCKED_SHARE = 0.1;
/** Slip λ1 beyond which a decelerating wheel is released, dimensionless. */
export const ABS_RELEASE_SLIP = 0.16;
/** Slip beyond which a wheel is released whatever its deceleration, dimensionless. */
export const ABS_LOCK_SLIP = 0.5;
/** Slip under which a re-accelerating wheel is back on the stable side of its curve. */
export const ABS_STABLE_SLIP = 0.1;
/** Pressure under which a released wheel counts as unbraked, 0..1. */
export const ABS_RELEASED_PRESSURE = 0.02;
/** Share of the break-away pressure a release goes down to at least, dimensionless. */
export const ABS_RELEASE_DEPTH = 0.6;
/** Share of the last break-away pressure rebuilt at the full hydraulic rate, dimensionless. */
export const ABS_FAST_BUILD_FRACTION = 0.95;
/** Build part of one pressure pulse, s. */
export const ABS_PULSE_BUILD_TIME = 0.003;
/** Hold part of one pressure pulse, s. */
export const ABS_PULSE_HOLD_TIME = 0.007;
/** Time at the source pressure without a break-away before a wheel goes back to its source, s. */
export const ABS_EXIT_TIME = 0.1;
/** Time constant of the wheel acceleration filter, s. */
export const ABS_ACCEL_FILTER_TIME = 0.008;

/** Lower bound of the deceleration estimate, m/s². */
export const ABS_REFERENCE_DECEL_MIN = 0.05 * GRAVITY;
/** Upper bound of the deceleration estimate, m/s². */
export const ABS_REFERENCE_DECEL_MAX = 1.2 * GRAVITY;
/** Air density in the ECU's drag model, kg/m³ (sea level, 15 °C). */
export const ABS_AIR_DENSITY = 1.225;
/** Rolling resistance coefficient in the ECU's model, dimensionless (dry asphalt, spec 4.2). */
export const ABS_ROLLING_RESISTANCE = 0.012;
/** Time constant of the filter on the deceleration estimate, s. */
export const ABS_REFERENCE_DECEL_FILTER_TIME = 0.05;

/** Mode of one wheel's modulator. */
const OFF = 0;
const BUILD = 1;
/** Hold after a deceleration peak. */
const HOLD = 2;
const RELEASE = 3;
/** Hold while the wheel re-accelerates after a release. */
const RECOVER = 4;
type Mode = typeof OFF | typeof BUILD | typeof HOLD | typeof RELEASE | typeof RECOVER;

const PHASE_OF_MODE: readonly AbsPhase[] = ['off', 'build', 'hold', 'release', 'hold'];

/** No slip limit asked for a wheel (./driverAids). */
export const NO_SLIP_LIMIT = Infinity;

export class Abs {
  /** Wheel speed ω·R per wheel at the last update, m/s. */
  readonly wheelSpeed: number[] = [0, 0, 0, 0];
  /** Filtered wheel acceleration per wheel, m/s². */
  readonly wheelAcceleration: number[] = [0, 0, 0, 0];
  /** Pressure target per wheel this step, 0..1 (valid where `regulating`). */
  readonly target: number[] = [0, 0, 0, 0];
  /** Whether the ABS regulates the wheel this step. */
  readonly regulating: boolean[] = [false, false, false, false];
  /** Number of releases per wheel since the last reset (cycle count, for tests and telemetry). */
  readonly releases: number[] = [0, 0, 0, 0];
  /** Per wheel: its slip as the ABS reads it this step (0 below `ABS_MIN_SPEED` or unbraked). */
  readonly slip: number[] = [0, 0, 0, 0];
  /** The ABS's estimate of the car's speed, m/s. */
  referenceSpeed = 0;
  /** The ABS's estimate of the car's deceleration, m/s², positive slowing down. */
  decelerationEstimate = ABS_REFERENCE_DECEL_MIN;

  private readonly mode: Mode[] = [OFF, OFF, OFF, OFF];
  private readonly breakAwayPressure: number[] = [0, 0, 0, 0];
  /** Per wheel: stopped re-accelerating with the slip still high, so released further. */
  private readonly stalled: boolean[] = [false, false, false, false];
  /** Per wheel: has re-accelerated beyond +a since its last release. */
  private readonly reaccelerated: boolean[] = [false, false, false, false];
  private readonly pulseTime: number[] = [0, 0, 0, 0];
  private readonly exitTime: number[] = [0, 0, 0, 0];
  private started = false;
  /** Speed of the fastest wheel this step, m/s. */
  /** Speed of the fastest wheel that counts toward the reference, m/s. */
  private fastestCounted = 0;
  /** Per driven wheel: spun up by the engine and not yet back to the road speed. */
  private readonly spinning: boolean[] = [false, false, false, false];
  /** Per wheel: left out of the reference this step (engine torque on it). */
  private readonly excluded: boolean[] = [false, false, false, false];
  /** Per wheel: half the track of its axle, m. */
  private readonly halfTrack: readonly number[];
  /** Magnitude of the yaw rate this step, rad/s. */
  private yawRate = 0;
  private readonly rollingRadius: number;
  private readonly mass: number;
  /** Brake torque at full pressure per wheel, N·m (the brake model the ECU carries). */
  private readonly brakeGain: readonly number[];
  /** Nominal spin inertia per wheel, kg·m². */
  private readonly wheelInertia: readonly number[];
  /** Per wheel: whether the engine drives it. */
  private readonly driven: readonly boolean[];
  /** Air drag over the speed squared, ½·ρ·Cd·A, kg/m. */
  private readonly dragPerSpeedSquared: number;
  /** Rolling resistance force, N. */
  private readonly rollingForce: number;

  /** @param params the car: the ECU's nominal rolling radius, mass, brake gains, wheel inertias */
  constructor(params: Readonly<VehicleParams>) {
    this.rollingRadius = params.rollingRadius;
    this.mass = params.mass;
    const bf = params.brakeTorqueMaxFront;
    const br = params.brakeTorqueMaxRear;
    this.brakeGain = [bf, bf, br, br];
    const jf = params.wheelInertiaFront;
    const jr = params.wheelInertiaRear;
    this.wheelInertia = [jf, jf, jr, jr];
    const tf = params.trackFront / 2;
    const tr = params.trackRear / 2;
    this.halfTrack = [tf, tf, tr, tr];
    const front = params.drivenAxle === 'front';
    this.driven = [front, front, !front, !front];
    this.dragPerSpeedSquared = 0.5 * ABS_AIR_DENSITY * params.dragArea;
    this.rollingForce = ABS_ROLLING_RESISTANCE * params.mass * GRAVITY;
  }

  /** No regulation, no memory of past steps. */
  reset(): void {
    for (let i = 0; i < 4; i++) {
      this.wheelSpeed[i] = 0;
      this.wheelAcceleration[i] = 0;
      this.target[i] = 0;
      this.regulating[i] = false;
      this.releases[i] = 0;
      this.slip[i] = 0;
      this.mode[i] = OFF;
      this.breakAwayPressure[i] = 0;
      this.reaccelerated[i] = false;
      this.stalled[i] = false;
      this.pulseTime[i] = 0;
      this.exitTime[i] = 0;
      this.spinning[i] = false;
      this.excluded[i] = false;
    }
    this.fastestCounted = 0;
    this.yawRate = 0;
    this.referenceSpeed = 0;
    this.decelerationEstimate = ABS_REFERENCE_DECEL_MIN;
    this.started = false;
  }

  /**
   * One step with ABS switched off: keeps measuring the wheels and the reference speed, so ABS
   * switched on mid-stop knows the car's speed, but regulates nothing.
   */
  observe(s: Readonly<AidsSensors>): void {
    this.measure(s);
    for (let i = 0; i < 4; i++) {
      this.handBack(i);
      this.regulating[i] = false;
      this.target[i] = 0;
    }
  }

  /**
   * One step: measures the wheels, updates the reference speed, runs each wheel's modulator and
   * writes ABS activity into `state.abs` (`active`, `wheels`, `phase`).
   *
   * @param demand per wheel, the pressure its sources ask for, 0..1 (pedal, TCS, ESC settled)
   * @param slipLimit per wheel, a release slip lower than λ1 asked for by ESC, or `NO_SLIP_LIMIT`
   */
  update(
    s: Readonly<AidsSensors>,
    demand: readonly number[],
    slipLimit: readonly number[],
    state: AidsState,
  ): void {
    const dt = s.dt;
    this.measure(s);
    const phase = state.abs.phase as unknown as AbsPhase[];
    const wheels = state.abs.wheels as unknown as boolean[];
    let active = false;
    for (let i = 0; i < 4; i++) {
      const regulating = this.modulate(
        i,
        s.brakePressure[i] ?? 0,
        demand[i] ?? 0,
        slipLimit[i] ?? NO_SLIP_LIMIT,
        dt,
      );
      this.regulating[i] = regulating;
      wheels[i] = regulating;
      phase[i] = !regulating
        ? 'off'
        : this.stalled[i]
          ? 'release'
          : (PHASE_OF_MODE[this.mode[i] ?? OFF] ?? 'off');
      active ||= regulating;
    }
    state.abs.active = active;
  }

  /** Wheel speeds, filtered accelerations, the deceleration estimate and the reference speed. */
  private measure(s: Readonly<AidsSensors>): void {
    const dt = s.dt;
    const R = this.rollingRadius;
    const k = dt / (ABS_ACCEL_FILTER_TIME + dt);
    const traction = s.input.throttle > 0;
    for (let i = 0; i < 4; i++) {
      // Wheel speed sensors do not report the direction of rotation.
      const v = Math.abs(s.wheelSpin[i] ?? 0) * R;
      if (this.started && dt > 0) {
        const raw = (v - (this.wheelSpeed[i] ?? 0)) / dt;
        const a = this.wheelAcceleration[i] ?? 0;
        this.wheelAcceleration[i] = a + k * (raw - a);
      }
      this.wheelSpeed[i] = v;
    }
    // In a turn the inner wheels roll slower than the outer ones with no slip at all, by the yaw
    // rate times the track. The sensors do not tell forward from backward travel, so the ECU does
    // not know which side is inner: each wheel's reference is lowered by half that spread
    // (`modulate`), never raised.
    this.yawRate = Math.abs(s.yawRate);
    const w = this.wheelSpeed;
    let undriven = 0;
    for (let i = 0; i < 4; i++) {
      const v = w[i] ?? 0;
      if (!this.driven[i] && v > undriven) undriven = v;
    }
    // A driven wheel the engine spins up says nothing of the car's speed until it is back to the
    // car's speed (the undriven wheels, or the reference if they are slower, held by the
    // handbrake), even after the throttle closes (the ECU reads the pedal).
    const roadSpeed = Math.max(undriven, this.referenceSpeed);
    let fastest = 0;
    let force = 0;
    for (let i = 0; i < 4; i++) {
      const c = w[i] ?? 0;
      if (this.driven[i]) {
        const above = c > (1 + ABS_STABLE_SLIP) * roadSpeed;
        if (traction && above) this.spinning[i] = true;
        else if (!above) this.spinning[i] = false;
      }
      const excluded = this.driven[i] === true && (traction || this.spinning[i] === true);
      this.excluded[i] = excluded;
      if (excluded) continue;
      if (c > fastest) fastest = c;
      // Braking force on the road: (brake torque - inertia torque) / R. A wheel turning far
      // slower than the reference is locked or nearly so: the road takes only part of its brake
      // torque, which the ECU cannot tell, so it is left out (the estimate errs low, the
      // reference high: the safe side).
      const rolling = (this.wheelSpeed[i] ?? 0) > ABS_LOCKED_SHARE * this.referenceSpeed;
      const brakeTorque = rolling ? (s.brakePressure[i] ?? 0) * (this.brakeGain[i] ?? 0) : 0;
      const inertiaTorque = ((this.wheelInertia[i] ?? 0) * (this.wheelAcceleration[i] ?? 0)) / R;
      force += (brakeTorque + inertiaTorque) / R;
    }
    this.fastestCounted = fastest;
    if (!this.started) {
      this.started = true;
      this.referenceSpeed = fastest;
      return;
    }
    if (dt > 0) {
      // Plus the air drag at the reference speed and a dry-road rolling resistance (the low end).
      const vRef = this.referenceSpeed;
      force += this.dragPerSpeedSquared * vRef * vRef + this.rollingForce;
      const measured = Math.min(
        Math.max(force / this.mass, ABS_REFERENCE_DECEL_MIN),
        ABS_REFERENCE_DECEL_MAX,
      );
      this.decelerationEstimate +=
        (dt / (ABS_REFERENCE_DECEL_FILTER_TIME + dt)) * (measured - this.decelerationEstimate);
    }
    // While no wheel is regulated and a wheel still rolls, the wheels turn close to the road
    // speed: the reference follows the fastest down as fast as a car can slow (a wheel heading for
    // a lock falls faster, so its slip still shows). While ABS regulates, or every wheel is locked
    // (ABS switched off), it ramps at the estimate.
    let anyRegulating = false;
    for (let i = 0; i < 4; i++) anyRegulating ||= this.regulating[i] ?? false;
    const rolling = fastest > ABS_LOCKED_SHARE * this.referenceSpeed;
    const slope = anyRegulating || !rolling ? this.decelerationEstimate : ABS_REFERENCE_DECEL_MAX;
    const ramp = this.referenceSpeed - slope * dt;
    if (fastest >= ramp) {
      // A wheel rolls at or above the ramp: with no engine torque on it, it cannot turn faster
      // than the road, so it is the best measure of the car's speed.
      this.referenceSpeed = fastest;
    } else {
      this.referenceSpeed = Math.max(ramp, 0);
    }
  }

  /** Wheel `i` back to its source: the next regulation starts afresh. */
  private handBack(i: number): void {
    this.mode[i] = OFF;
    this.stalled[i] = false;
    this.reaccelerated[i] = false;
    this.breakAwayPressure[i] = 0;
    this.pulseTime[i] = 0;
    this.exitTime[i] = 0;
  }

  /** Runs wheel `i`'s modulator for the step; returns whether it regulates the wheel. */
  private modulate(
    i: number,
    pressure: number,
    demand: number,
    limit: number,
    dt: number,
  ): boolean {
    const vRef = this.referenceSpeed;
    if (vRef < ABS_MIN_SPEED || !(demand > 0)) {
      this.handBack(i);
      this.slip[i] = 0;
      return false;
    }
    const v = this.wheelSpeed[i] ?? 0;
    // The reference at this wheel: less half the spread a turn gives across its axle.
    const vWheelRef = Math.max(vRef - this.yawRate * (this.halfTrack[i] ?? 0), 0.5 * vRef);
    // Wheel acceleration relative to the car's estimated, so the thresholds hold on any surface.
    const a = (this.wheelAcceleration[i] ?? 0) + this.decelerationEstimate;
    const slip = (vWheelRef - v) / vWheelRef;
    this.slip[i] = slip;
    const releaseSlip = Math.min(ABS_RELEASE_SLIP, limit);
    const decelerating = a < -ABS_WHEEL_DECEL_THRESHOLD;
    const previous = this.mode[i] ?? OFF;
    let mode = previous;
    let stalled = false;

    switch (previous) {
      case OFF:
      case BUILD:
        if (slip > ABS_LOCK_SLIP || (decelerating && slip > releaseSlip)) mode = RELEASE;
        // Not regulating yet, a wheel needs a real braking slip as well (a wheel slows briefly
        // as its tire force builds under a gentle pedal). Regulating, a wheel spinning faster than
        // the car (TCS braking it down) is not heading for a lock.
        else if (decelerating && slip > (previous === OFF ? ABS_STABLE_SLIP : -ABS_STABLE_SLIP)) {
          mode = HOLD;
        }
        break;
      case HOLD:
        if (slip > releaseSlip) mode = RELEASE;
        else if (!decelerating) mode = BUILD;
        break;
      case RELEASE:
        // Down to at least a share of the break-away pressure, until the wheel picks up again
        // (or is already back on the stable side).
        // A wheel with no brake left on it that does not pick up already rolls at about the road
        // speed: the reference is too high (RECOVER takes the sample).
        if (
          ((a > ABS_WHEEL_ACCEL_THRESHOLD || slip < ABS_STABLE_SLIP) &&
            pressure <= ABS_RELEASE_DEPTH * (this.breakAwayPressure[i] ?? 0)) ||
          pressure <= ABS_RELEASED_PRESSURE
        ) {
          mode = RECOVER;
          this.reaccelerated[i] = a > ABS_WHEEL_ACCEL_THRESHOLD;
        }
        break;
      case RECOVER:
        if (a > ABS_WHEEL_ACCEL_THRESHOLD) {
          this.reaccelerated[i] = true;
          // Back on the stable side of its curve while still picking up: build again.
          if (slip < ABS_STABLE_SLIP) mode = BUILD;
        } else {
          const unbraked = pressure <= ABS_RELEASED_PRESSURE;
          if (slip <= releaseSlip || unbraked) {
            // The wheel has stopped re-accelerating close to the reference, or with no brake on
            // it: if it is the fastest wheel, it rolls at about the road speed, a speed sample
            // (the peak of its speed).
            // In a turn the sampled wheel may be an inner one: the outer wheels roll up to |r|·t
            // faster, and the reference must not drop below them (their slip would read low).
            const sample = !this.excluded[i] && v >= this.fastestCounted;
            const road = v + 2 * this.yawRate * (this.halfTrack[i] ?? 0);
            if ((this.reaccelerated[i] || unbraked) && sample) {
              if (road < this.referenceSpeed) this.referenceSpeed = road;
            }
            mode = BUILD;
          } else {
            // Stopped picking up with the slip still high: release further.
            stalled = true;
          }
        }
        break;
    }

    if (mode === RELEASE && previous !== RELEASE) {
      this.breakAwayPressure[i] = pressure;
      this.releases[i] = (this.releases[i] ?? 0) + 1;
    }
    if (mode !== previous) {
      this.pulseTime[i] = 0;
      this.exitTime[i] = 0;
    }
    this.mode[i] = mode;
    this.stalled[i] = stalled;
    if (mode === OFF) return false;

    let target: number;
    if (mode === RELEASE || stalled) target = 0;
    else if (mode === HOLD || mode === RECOVER) target = pressure;
    else {
      // Build: at the full rate until the wheel has once broken away, then fast to a share of the
      // last break-away pressure and in pulses beyond it.
      const breakAway = this.breakAwayPressure[i] ?? 0;
      if (breakAway <= 0 || pressure < ABS_FAST_BUILD_FRACTION * breakAway) target = demand;
      else {
        const t = this.pulseTime[i] ?? 0;
        target = t < ABS_PULSE_BUILD_TIME ? demand : pressure;
        const next = t + dt;
        this.pulseTime[i] = next >= ABS_PULSE_BUILD_TIME + ABS_PULSE_HOLD_TIME ? 0 : next;
      }
      if (pressure >= demand) {
        const held = (this.exitTime[i] ?? 0) + dt;
        this.exitTime[i] = held;
        if (held >= ABS_EXIT_TIME) {
          this.handBack(i);
          return false;
        }
      } else this.exitTime[i] = 0;
    }
    this.target[i] = Math.min(target, demand);
    return true;
  }
}
