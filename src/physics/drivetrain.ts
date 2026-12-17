/**
 * Drivetrain: engine, launch clutch, automatic gearbox, final drive and open differential, and the
 * spin integration of all four wheels (docs/spec.md, sections 4.4, 4.5 and 5).
 *
 * **Engine.** Torque = combustion share × full-throttle curve - drag share × closed-throttle drag:
 *
 *   T_e = max((1 - cut)·θ, θ_idle)·T_full(rpm)·limiter(rpm) - (1 - max(θ, θ_idle))·T_drag(rpm)
 *
 * with θ the accelerator pedal, `cut` the engine torque cut of TCS and ESC (0..1), θ_idle the idle
 * governor's own opening (it rises over `IDLE_GOVERNOR_BAND_RPM` below idle, so the engine never
 * stalls), and the rev limiter fading combustion out over `REV_LIMITER_BAND_RPM` below the limit.
 * A torque cut removes combustion torque only: a full cut at full throttle gives no drive and no
 * extra engine braking, and it never stalls the engine. The drag rises linearly from idle to the
 * limiter (spec 4.4 parameters) and falls to zero at a standstill.
 *
 * **Launch clutch** (spec 4.4: no torque converter). Its torque capacity rises linearly with engine
 * speed from 0 at `clutchEngageRpm` to `clutchTorqueCapacity` at `clutchLockRpm`. Slipping, it
 * passes its capacity in the direction of the speed difference. Locked, it passes what keeps the
 * engine and the gearbox input together, and opens again as soon as that exceeds the capacity
 * (pulling away, hard braking, the engine falling toward idle).
 *
 * **Gearbox.** Six forward gears, a fixed shift schedule on road speed and the accelerator pedal:
 * shift up when the engine speed the current gear would give at the road speed passes an upshift
 * point that rises with the throttle, down below a downshift point that rises with the throttle too
 * (`upshiftRpm`, `downshiftRpm`). Road speed is the mean spin of the undriven wheels, as a modern
 * gearbox controller reads it from the ABS wheel speed sensors: spinning the driven wheels on snow
 * does not upshift (it would then shift straight back down once they grip, over and over), and the
 * engine runs into the rev limiter instead, as it does in a real car. Every upshift lands above the new gear's downshift point, so the
 * gearbox never hunts at a steady speed (`validateShiftSchedule`). A shift takes `shiftTime`,
 * during which no torque crosses the gearbox and the gearbox controls the engine speed, moving it
 * linearly toward the new gear's speed (as a real automatic does with spark retard and its
 * clutches); at the end the launch clutch is locked again if the speeds match.
 *
 * **Open differential.** Equal torque to both driven wheels, which spin freely at different rates.
 *
 * **Integration: why the driven wheels carry the engine.** While the clutch is locked, the engine
 * and the driven wheels are one rotating system: ω_e = G·(ω_L + ω_R)/2, with G the overall ratio
 * (gear × final drive). Its kinetic energy, ½·I_w·(ω_L² + ω_R²) + ½·I_e·G²·((ω_L + ω_R)/2)², gives
 * the driven wheels an inertia matrix I_w·[[1, 0], [0, 1]] + (I_e·G²/4)·[[1, 1], [1, 1]]: the
 * engine's inertia, reflected through the gear, sits on the wheels' mean spin (the differential's
 * carrier) and not on their difference, which the open differential leaves free. Both wheels are
 * integrated with that matrix in one implicit-free step (./wheel, `integrateWheelPair`), with the
 * engine torque as a generalised torque G·T_e/2 on each wheel; the engine speed then follows from
 * the constraint. This holds the rigid coupling exactly, with no stiff spring between the engine and
 * the wheels, so it is stable at any step and deterministic. The alternative, integrating the
 * engine separately with a stiff coupling, needs a spring stiff enough to hide its own deflection
 * yet stable at 1 ms against a 1.2 kg·m² wheel: a narrow window that a gear change moves.
 * The torque the locked clutch carries comes out of the result (engine torque minus the engine's
 * own inertia torque); if it exceeds the clutch's capacity, the step is redone with the clutch
 * slipping at its capacity. While slipping, the engine and the wheels are integrated separately,
 * each with the clutch torque, and the clutch locks when their speeds cross, conserving angular
 * momentum.
 *
 * Brake and rolling resistance torques oppose spin and can never reverse a wheel (./wheel); the
 * undriven wheels are integrated alone.
 *
 * Signs: spin rates are positive rolling forward, `fx` positive pushing the car forward.
 *
 * Nothing here allocates during a step.
 */

import type { PowertrainState } from './types';
import { radiansPerSecondToRpm, rpmToRadiansPerSecond } from './units';
import type { TorquePoint, VehicleParams } from './vehicles/params';
import { createWheelPair, integrateWheelPair, integrateWheelSpin } from './wheel';

/**
 * Engine speed band below idle over which the idle governor opens the throttle from 0 to fully
 * open, rpm (calibration, owner-review R12). With the clutch open the engine settles about 10 rpm
 * under idle.
 */
export const IDLE_GOVERNOR_BAND_RPM = 100;

/**
 * Engine speed band below the rev limit over which combustion torque fades to zero, rpm
 * (calibration, owner-review R12). A soft limiter: the engine settles inside the band instead of
 * bouncing off a hard cut.
 */
export const REV_LIMITER_BAND_RPM = 100;

/**
 * Smallest margin between an upshift's landing speed and the new gear's downshift point, as a
 * fraction of the downshift point, that `validateShiftSchedule` accepts. Dimensionless.
 */
export const SHIFT_HYSTERESIS_MIN_MARGIN = 0.05;

/** A per-wheel value; NaN for a missing entry, so a short array shows up instead of reading as 0. */
const at = (values: ArrayLike<number>, i: number): number => values[i] ?? NaN;

const clamp01 = (x: number) => Math.min(Math.max(x, 0), 1);

/** Full-throttle engine torque at an engine speed, N·m: the curve, linear between points, flat outside. */
export function fullThrottleTorque(p: Readonly<VehicleParams>, engineRpm: number): number {
  let prev: TorquePoint | undefined;
  for (const point of p.torqueCurve) {
    if (engineRpm <= point.rpm) {
      if (!prev) return point.torque;
      const t = (engineRpm - prev.rpm) / (point.rpm - prev.rpm);
      return prev.torque + (point.torque - prev.torque) * t;
    }
    prev = point;
  }
  return prev ? prev.torque : 0;
}

/**
 * Closed-throttle drag torque magnitude, N·m, ≥ 0: linear from idle to the rev limit, and from zero
 * at a standstill up to the idle value.
 */
export function engineDragTorque(p: Readonly<VehicleParams>, engineRpm: number): number {
  const rpm = Math.max(engineRpm, 0);
  if (rpm <= p.idleRpm) return (p.engineDragTorqueAtIdle * rpm) / p.idleRpm;
  const t = (rpm - p.idleRpm) / (p.revLimitRpm - p.idleRpm);
  return p.engineDragTorqueAtIdle + (p.engineDragTorqueAtRevLimit - p.engineDragTorqueAtIdle) * t;
}

/**
 * Net engine torque at the crankshaft, N·m (negative when the engine brakes). See the module doc.
 *
 * @param engineRpm engine speed, rpm
 * @param throttle accelerator pedal, 0..1
 * @param torqueCut engine torque cut of the aids, 0..1 (the larger of TCS's and ESC's)
 */
export function engineTorque(
  p: Readonly<VehicleParams>,
  engineRpm: number,
  throttle: number,
  torqueCut: number,
): number {
  const rpm = Math.max(engineRpm, 0);
  const pedal = clamp01(throttle);
  const idle = clamp01((p.idleRpm - rpm) / IDLE_GOVERNOR_BAND_RPM);
  const combustion = Math.max((1 - clamp01(torqueCut)) * pedal, idle);
  const limiter = clamp01((p.revLimitRpm - rpm) / REV_LIMITER_BAND_RPM);
  const drag = 1 - Math.max(pedal, idle);
  return combustion * fullThrottleTorque(p, rpm) * limiter - drag * engineDragTorque(p, rpm);
}

/** Launch clutch torque capacity at an engine speed, N·m, ≥ 0. */
export function clutchCapacity(p: Readonly<VehicleParams>, engineRpm: number): number {
  const t = (engineRpm - p.clutchEngageRpm) / (p.clutchLockRpm - p.clutchEngageRpm);
  return p.clutchTorqueCapacity * clamp01(t);
}

/** Engine speed above which the gearbox shifts up at this throttle, rpm. */
export function upshiftRpm(p: Readonly<VehicleParams>, throttle: number): number {
  const t = clamp01(throttle);
  return p.shiftUpRpmClosedThrottle + (p.shiftUpRpm - p.shiftUpRpmClosedThrottle) * t;
}

/** Engine speed below which the gearbox shifts down at this throttle, rpm. */
export function downshiftRpm(p: Readonly<VehicleParams>, throttle: number): number {
  const t = clamp01(throttle);
  return p.shiftDownRpm + (p.shiftDownRpmFullThrottle - p.shiftDownRpm) * t;
}

/** Overall ratio of a forward gear (1..n), gear × final drive. Dimensionless. */
export function overallRatio(p: Readonly<VehicleParams>, gear: number): number {
  const ratio = p.gearRatios[gear - 1];
  if (ratio === undefined) throw new RangeError(`No forward gear ${gear}`);
  return ratio * p.finalDriveRatio;
}

/** Gearbox input speed in a gear for a given output speed (at the wheels, rad/s), rpm. */
function inputRpm(p: Readonly<VehicleParams>, gear: number, roadSpin: number): number {
  return radiansPerSecondToRpm(roadSpin * overallRatio(p, gear));
}

/**
 * The gear the shift schedule asks for. Shifts up while the engine speed the candidate gear gives
 * at the road speed is above the upshift point, down while it is below the downshift point; it can
 * skip gears (a stop in sixth asks for first).
 *
 * @param gear current forward gear, 1..n
 * @param roadSpin road speed as a wheel spin rate, rad/s: the mean spin of the undriven wheels
 *   (see the module doc)
 * @param throttle accelerator pedal, 0..1
 */
export function selectGear(
  p: Readonly<VehicleParams>,
  gear: number,
  roadSpin: number,
  throttle: number,
): number {
  const up = upshiftRpm(p, throttle);
  const down = downshiftRpm(p, throttle);
  let g = gear;
  while (g < p.gearRatios.length && inputRpm(p, g, roadSpin) > up) g++;
  if (g === gear) while (g > 1 && inputRpm(p, g, roadSpin) < down) g--;
  return g;
}

/**
 * Throws if the shift schedule could hunt: at every throttle, an upshift must land in the next gear
 * at least `SHIFT_HYSTERESIS_MIN_MARGIN` above that gear's downshift point. Both points are linear
 * in the throttle, so checking closed and full throttle covers every throttle in between.
 */
export function validateShiftSchedule(p: Readonly<VehicleParams>): void {
  let maxStep = 1;
  for (let i = 1; i < p.gearRatios.length; i++) {
    maxStep = Math.max(maxStep, overallRatio(p, i) / overallRatio(p, i + 1));
  }
  for (const throttle of [0, 1]) {
    const landing = upshiftRpm(p, throttle) / maxStep;
    const needed = downshiftRpm(p, throttle) * (1 + SHIFT_HYSTERESIS_MIN_MARGIN);
    if (!(landing >= needed)) {
      throw new Error(
        `Shift schedule hunts at throttle ${throttle}: an upshift lands at ${landing.toFixed(0)} rpm, ` +
          `under ${needed.toFixed(0)} rpm (downshift point plus margin).`,
      );
    }
  }
}

/** Indices of the driven and undriven wheels for a driven axle. */
function axleWheels(axle: 'front' | 'rear'): { driven: [number, number]; free: [number, number] } {
  return axle === 'front' ? { driven: [0, 1], free: [2, 3] } : { driven: [2, 3], free: [0, 1] };
}

export class Drivetrain {
  /** Wheel spin rates, rad/s, positive rolling forward (FL, FR, RL, RR). `WheelState.spinRate`. */
  readonly spinRate: number[] = [0, 0, 0, 0];
  /**
   * Drive torque delivered to each wheel over the last step, N·m, positive forward
   * (`WheelState.driveTorque`): half the differential's input torque on each driven wheel, zero on
   * the others and during a shift.
   */
  readonly driveTorque: number[] = [0, 0, 0, 0];
  /** Engine and gearbox state after the last step (`VehicleState.powertrain`). */
  readonly state: PowertrainState = { engineRpm: 0, engineTorque: 0, gear: 1, clutch: 0 };

  /** Engine speed, rad/s. */
  private engineSpeed = 0;
  private gear = 1;
  private clutchLocked = false;
  /** Time left in the current shift, s; 0 when not shifting. */
  private shiftTimeLeft = 0;
  /** Engine speed when the current shift started, rad/s. */
  private shiftStartEngineSpeed = 0;

  private readonly d0: number;
  private readonly d1: number;
  private readonly f0: number;
  private readonly f1: number;
  private readonly drivenInertia: number;
  private readonly freeInertia: number;
  private readonly idleSpeed: number;
  private readonly pair = createWheelPair();

  constructor(private readonly params: Readonly<VehicleParams>) {
    validateShiftSchedule(params);
    const { driven, free } = axleWheels(params.drivenAxle);
    [this.d0, this.d1] = driven;
    [this.f0, this.f1] = free;
    const front = params.wheelInertiaFront;
    const rear = params.wheelInertiaRear;
    this.drivenInertia = params.drivenAxle === 'front' ? front : rear;
    this.freeInertia = params.drivenAxle === 'front' ? rear : front;
    this.idleSpeed = rpmToRadiansPerSecond(params.idleRpm);
    this.reset(0);
  }

  /**
   * All wheels rolling at a road speed, in the gear the schedule picks with the throttle closed, the
   * engine at that gear's speed (or idling, with the clutch open, when that is below the clutch's
   * engagement speed), no shift in progress.
   *
   * @param speed road speed, m/s, ≥ 0
   */
  reset(speed: number): void {
    const p = this.params;
    const spin = speed / p.rollingRadius;
    for (let i = 0; i < 4; i++) {
      this.spinRate[i] = spin;
      this.driveTorque[i] = 0;
    }
    this.gear = selectGear(p, 1, spin, 0);
    this.shiftTimeLeft = 0;
    const synced = overallRatio(p, this.gear) * spin;
    this.clutchLocked = radiansPerSecondToRpm(synced) >= p.clutchEngageRpm;
    this.engineSpeed = this.clutchLocked ? synced : this.idleSpeed;
    this.publish(engineTorque(p, radiansPerSecondToRpm(this.engineSpeed), 0, 0));
  }

  /**
   * One step: shift decision, engine and clutch, and the spin of all four wheels.
   *
   * @param throttle accelerator pedal, 0..1
   * @param torqueCut engine torque cut of the aids, 0..1 (the larger of TCS's and ESC's)
   * @param fx tire longitudinal force per wheel, N, positive forward (wheel order)
   * @param rollingResistance rolling resistance force per wheel, N, ≥ 0 (applied as a torque
   *   opposing spin)
   * @param brakeTorque brake torque per wheel, N·m, ≥ 0 (./brakes)
   * @param dt step, s
   */
  step(
    throttle: number,
    torqueCut: number,
    fx: ArrayLike<number>,
    rollingResistance: ArrayLike<number>,
    brakeTorque: ArrayLike<number>,
    dt: number,
  ): void {
    const p = this.params;
    const R = p.rollingRadius;
    const spin = this.spinRate;

    // Undriven wheels: tire reaction, brake and rolling resistance only.
    for (let k = 0; k < 2; k++) {
      const i = k === 0 ? this.f0 : this.f1;
      spin[i] = integrateWheelSpin(
        at(spin, i),
        this.freeInertia,
        -at(fx, i) * R,
        at(brakeTorque, i) + at(rollingResistance, i) * R,
        dt,
      );
      this.driveTorque[i] = 0;
    }

    const d0 = this.d0;
    const d1 = this.d1;
    const s0 = at(spin, d0);
    const s1 = at(spin, d1);
    const tq0 = -at(fx, d0) * R;
    const tq1 = -at(fx, d1) * R;
    const res0 = at(brakeTorque, d0) + at(rollingResistance, d0) * R;
    const res1 = at(brakeTorque, d1) + at(rollingResistance, d1) * R;
    const outputSpeed = 0.5 * (s0 + s1);

    if (this.shiftTimeLeft <= 0) {
      const roadSpin = 0.5 * (at(spin, this.f0) + at(spin, this.f1));
      const target = selectGear(p, this.gear, roadSpin, throttle);
      if (target !== this.gear) {
        this.gear = target;
        this.shiftTimeLeft = p.shiftTime;
        this.shiftStartEngineSpeed = this.engineSpeed;
        this.clutchLocked = false;
      }
    }

    const G = overallRatio(p, this.gear);
    const Ie = p.engineInertia;
    const Iw = this.drivenInertia;
    const rpm = radiansPerSecondToRpm(this.engineSpeed);
    const Te = engineTorque(p, rpm, throttle, torqueCut);
    const pair = this.pair;
    let clutchTorque = 0;

    if (this.shiftTimeLeft > 0) {
      // Shifting: no torque through the gearbox; the gearbox brings the engine to the new gear's
      // speed (never below idle) by the end of the shift.
      pair.spin0 = s0;
      pair.spin1 = s1;
      integrateWheelPair(pair, Iw, 0, Iw, tq0, tq1, res0, res1, dt);
      spin[d0] = pair.spin0;
      spin[d1] = pair.spin1;
      // Ends after exactly shiftTime / dt steps, not one more for a rounding residue.
      this.shiftTimeLeft -= dt;
      if (this.shiftTimeLeft < 1e-6 * dt) this.shiftTimeLeft = 0;
      const synced = G * 0.5 * (pair.spin0 + pair.spin1);
      const target = Math.max(synced, this.idleSpeed);
      const progress = 1 - this.shiftTimeLeft / p.shiftTime;
      this.engineSpeed =
        this.shiftStartEngineSpeed + (target - this.shiftStartEngineSpeed) * progress;
      if (this.shiftTimeLeft === 0) this.clutchLocked = synced >= this.idleSpeed;
    } else {
      const capacity = clutchCapacity(p, rpm);
      // Speeds already equal with the clutch open: try to carry the torque locked.
      if (!this.clutchLocked && capacity > 0 && this.engineSpeed === G * outputSpeed) {
        this.clutchLocked = true;
      }
      let slip = !this.clutchLocked;
      if (this.clutchLocked) {
        // Locked: the engine's inertia, reflected through the gear, sits on the carrier (module doc).
        const J = 0.25 * Ie * G * G;
        pair.spin0 = s0;
        pair.spin1 = s1;
        const drive = 0.5 * G * Te;
        integrateWheelPair(pair, Iw + J, J, Iw + J, drive + tq0, drive + tq1, res0, res1, dt);
        const engineNext = G * 0.5 * (pair.spin0 + pair.spin1);
        const needed = Te - (Ie * (engineNext - this.engineSpeed)) / dt;
        if (Math.abs(needed) <= capacity) {
          spin[d0] = pair.spin0;
          spin[d1] = pair.spin1;
          this.engineSpeed = engineNext;
          clutchTorque = needed;
        } else {
          slip = true;
          this.clutchLocked = false;
          clutchTorque = needed > 0 ? capacity : -capacity;
        }
      } else {
        const diff = this.engineSpeed - G * outputSpeed;
        clutchTorque = diff > 0 ? capacity : diff < 0 ? -capacity : 0;
      }
      if (slip) {
        const drive = 0.5 * G * clutchTorque;
        pair.spin0 = s0;
        pair.spin1 = s1;
        integrateWheelPair(pair, Iw, 0, Iw, drive + tq0, drive + tq1, res0, res1, dt);
        let engine = Math.max(this.engineSpeed + (dt * (Te - clutchTorque)) / Ie, 0);
        const carrier = 0.5 * (pair.spin0 + pair.spin1);
        const after = engine - G * carrier;
        // The clutch torque pulls the speeds together; once they cross in that direction they met
        // within the step: lock, conserving angular momentum about the carrier. (Testing the sign
        // of `after` against the torque, not against the speed difference before the step, keeps
        // a clutch that has just let go from locking again at once.)
        if (clutchTorque !== 0 && after * clutchTorque <= 0) {
          const merged = (2 * Iw * carrier + Ie * G * engine) / (2 * Iw + Ie * G * G);
          pair.spin0 += merged - carrier;
          pair.spin1 += merged - carrier;
          engine = G * merged;
          this.clutchLocked = true;
        }
        spin[d0] = pair.spin0;
        spin[d1] = pair.spin1;
        this.engineSpeed = engine;
      }
    }

    const wheelDrive = 0.5 * G * clutchTorque;
    this.driveTorque[d0] = wheelDrive;
    this.driveTorque[d1] = wheelDrive;
    this.publish(Te);
  }

  private publish(Te: number): void {
    const p = this.params;
    const rpm = radiansPerSecondToRpm(this.engineSpeed);
    this.state.engineRpm = rpm;
    this.state.engineTorque = Te;
    this.state.gear = this.gear;
    this.state.clutch =
      this.shiftTimeLeft > 0
        ? 0
        : this.clutchLocked
          ? 1
          : clutchCapacity(p, rpm) / p.clutchTorqueCapacity;
  }
}
