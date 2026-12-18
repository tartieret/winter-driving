/**
 * TCS: traction control on the driven wheels, through the brake of a spinning wheel and an engine
 * torque cut (docs/spec.md, section 4.5; owner-review R20).
 *
 * **What it measures.** Like a production TCS (it shares the ABS unit's sensors), it reads the
 * four wheel speed sensors (`AidsSensors.wheelSpin` times the nominal rolling radius, without
 * direction), the yaw rate sensor and the accelerator pedal, with the car's wheelbase and track.
 * It never reads the body's speed, the slip the tire model computes or the surface's friction.
 *
 * - **Reference speed per driven wheel.** The undriven (rear, on the sedan) wheels carry no engine
 *   torque, so they roll at the road speed while the car pulls away: each driven wheel is compared
 *   with the undriven wheel on its own side, which turns about the same centre in a curve. The
 *   front axle's point on that side moves at the rear point's speed plus the yaw rate times the
 *   wheelbase across it, so the reference of a front wheel is sqrt(v_rear² + (r·L)²) (exact for a
 *   rigid body with no lateral slip at the rear; at full lock in a car park the inner front wheel
 *   rolls about 45 % faster than the rear wheel behind it). When the undriven wheel on that side
 *   is braked slower than the other one (the brake pedal, or ESC braking one rear wheel), the
 *   other undriven wheel, less the largest spread a turn gives across the axle (|r| × track), is
 *   used instead when it is higher: a braked wheel must not read as the car slowing and cut the
 *   engine.
 * - **Slip** of a driven wheel: λ = (v - v_ref) / max(v_ref, `TCS_MIN_REFERENCE_SPEED`). Below
 *   that speed the threshold is on the speed difference itself (a car pulling away from rest has
 *   a reference near zero, where a slip ratio means nothing). The controllers act on the excess
 *   spin speed e = v - v_ref - λ*·max(v_ref, `TCS_MIN_REFERENCE_SPEED`), with λ* the threshold
 *   `TCS_SLIP_THRESHOLD`.
 *
 * **Two controllers** (the textbook split of a production traction control, Bosch, *Automotive
 * Handbook*, "Traction control system": the engine for an even spin, the brakes for the
 * difference between the driven wheels):
 * - **Engine torque cut on the common spin.** Both driven wheels spinning (the lower excess of the
 *   two, "select-low", is above zero): a PI controller raises the cut `AidsState.tcs.torqueCut`
 *   until the slower wheel comes back to the threshold, and lowers it again as that wheel's excess
 *   falls below zero. The cut acts on the combustion torque only (../drivetrain), so it never adds
 *   engine braking (a cut of 1 removes all the pedal asks for).
 * - **Brake on the wheel that spins more.** On a split surface one driven wheel spins while the
 *   other grips; the open differential gives both the torque of the spinning one, so the car
 *   does not move. A PI controller brakes a wheel that is past the threshold and spins faster than
 *   the other by more than `TCS_SPLIT_SLIP` (its error is the smaller of the two margins). The
 *   brake torque comes back through the differential as drive on the gripping wheel: the
 *   limited-slip effect of a brake-based TCS. The band leaves an even spin to the engine cut, so
 *   on a uniform surface the brakes stay out, and the two controllers never hand the spin from one
 *   wheel to the other.
 *
 * TCS acts only while the accelerator is pressed. With the pedal up (or TCS switched off) both
 * controllers reset at once; the brake pressure then falls at the hydraulic rate of ../brakes and
 * the cut no longer matters (no combustion torque is asked for). Each PI output falls smoothly as
 * its error goes below zero: the integral winds down at its own rate, so there is no step in the
 * torque or the pressure when a wheel regains grip.
 *
 * Its brake requests go through ./driverAids, where ABS (when on) caps them like any brake source
 * (./hook). With ABS off, the request falls away as the wheel comes back under its margins and is
 * capped at `TCS_BRAKE_MAX`, so it brakes a spinning wheel down toward the threshold rather than
 * into a lock (./tcs.test.ts checks a split-surface launch with ABS on and off).
 *
 * Nothing here allocates during a step. Deterministic: no clock, no random number.
 */

import type { AidsState } from '../types';
import type { VehicleParams } from '../vehicles/params';
import type { BrakeAid, BrakeRequest } from './driverAids';
import type { AidsSensors } from './hook';

/** Driven-wheel slip above which TCS acts, dimensionless (spec 4.5: 0.15 on snow; calibration). */
export const TCS_SLIP_THRESHOLD = 0.15;
/**
 * Reference speed under which the threshold becomes a speed difference, m/s: λ*·this = 0.15 m/s
 * of wheel speed above the road when pulling away from rest.
 */
export const TCS_MIN_REFERENCE_SPEED = 0.5;
/** Time constant of the wheel speed filter, s (sensor signal conditioning, as ABS's). */
export const TCS_SPEED_FILTER_TIME = 0.008;
/** Engine cut per m/s of excess spin (proportional gain), 1/(m/s). */
export const TCS_ENGINE_KP = 0.5;
/** Engine cut per m of integrated excess spin (integral gain), 1/m. */
export const TCS_ENGINE_KI = 4;
/** Brake pressure per m/s of excess spin over the other driven wheel (proportional), 1/(m/s). */
export const TCS_BRAKE_KP = 0.3;
/** Brake pressure per m of integrated excess (integral gain), 1/m. */
export const TCS_BRAKE_KI = 2;
/**
 * Slip by which a driven wheel must spin faster than the other before TCS brakes it,
 * dimensionless: the band between the brake and the engine controllers.
 */
export const TCS_SPLIT_SLIP = 0.05;
/** Highest brake pressure TCS asks for on one wheel, 0..1. */
export const TCS_BRAKE_MAX = 0.6;
/** Cut or pressure under which TCS counts as not intervening, for the state's activity flags. */
export const TCS_ACTIVE_LEVEL = 0.005;

export class Tcs implements BrakeAid {
  /** Filtered wheel speed per wheel, m/s (`TCS_SPEED_FILTER_TIME`). */
  readonly wheelSpeed: number[] = [0, 0, 0, 0];
  /** Per wheel: its slip as TCS reads it this step (0 on the undriven wheels). */
  readonly slip: number[] = [0, 0, 0, 0];
  /** Per wheel: the reference speed it is compared with this step, m/s (0 on the undriven). */
  readonly referenceSpeed: number[] = [0, 0, 0, 0];
  /** Engine torque cut this step, 0..1. */
  torqueCut = 0;
  /** Per wheel: brake pressure TCS asks for this step, 0..1 (0 where it asks for none). */
  readonly brakePressure: number[] = [0, 0, 0, 0];

  private started = false;
  private engineIntegral = 0;
  private readonly brakeIntegral: number[] = [0, 0, 0, 0];
  /** Excess spin speed per wheel this step, m/s. */
  private readonly excess: number[] = [0, 0, 0, 0];
  /** Spin speed above the reference per wheel this step, m/s. */
  private readonly spin: number[] = [0, 0, 0, 0];
  /** Speed the slip is measured against per wheel this step, m/s. */
  private readonly base: number[] = [0, 0, 0, 0];
  /** Wheel indices: the driven pair (left, right) and the undriven pair (left, right). */
  private readonly drivenLeft: number;
  private readonly drivenRight: number;
  private readonly freeLeft: number;
  private readonly freeRight: number;
  /** Whether the driven axle is the front one (the axle that steers). */
  private readonly drivenSteers: boolean;
  private readonly rollingRadius: number;
  /** Track of the undriven axle, m. */
  private readonly freeTrack: number;
  /** Wheelbase, m. */
  private readonly wheelbase: number;

  /** @param params the car: nominal rolling radius, driven axle, tracks */
  constructor(params: Readonly<VehicleParams>) {
    this.rollingRadius = params.rollingRadius;
    const front = params.drivenAxle === 'front';
    this.drivenLeft = front ? 0 : 2;
    this.drivenRight = front ? 1 : 3;
    this.freeLeft = front ? 2 : 0;
    this.freeRight = front ? 3 : 1;
    this.drivenSteers = front;
    this.freeTrack = front ? params.trackRear : params.trackFront;
    this.wheelbase = params.wheelbase;
  }

  reset(): void {
    for (let i = 0; i < 4; i++) {
      this.wheelSpeed[i] = 0;
      this.slip[i] = 0;
      this.referenceSpeed[i] = 0;
      this.brakePressure[i] = 0;
      this.brakeIntegral[i] = 0;
      this.excess[i] = 0;
      this.spin[i] = 0;
      this.base[i] = 0;
    }
    this.torqueCut = 0;
    this.engineIntegral = 0;
    this.started = false;
  }

  update(s: Readonly<AidsSensors>, state: AidsState, out: BrakeRequest): void {
    const dt = s.dt;
    this.measure(s);
    const dl = this.drivenLeft;
    const dr = this.drivenRight;
    const traction = s.input.throttle > 0;
    if (!traction) {
      this.release();
    } else {
      const eL = this.excess[dl] ?? 0;
      const eR = this.excess[dr] ?? 0;
      // Engine: the common spin (the slower wheel's excess).
      this.torqueCut = this.pi(Math.min(eL, eR), TCS_ENGINE_KP, TCS_ENGINE_KI, 1, dt, -1);
      // Brakes: a wheel above the threshold that also spins faster than the other driven wheel by
      // more than the split band. The band leaves a common spin to the engine, so the brakes do
      // not hand the spin from one wheel to the other.
      const band = TCS_SPLIT_SLIP * 0.5 * ((this.base[dl] ?? 0) + (this.base[dr] ?? 0));
      const split = (this.spin[dl] ?? 0) - (this.spin[dr] ?? 0);
      this.brakePressure[dl] = this.pi(
        Math.min(eL, split - band),
        TCS_BRAKE_KP,
        TCS_BRAKE_KI,
        TCS_BRAKE_MAX,
        dt,
        dl,
      );
      this.brakePressure[dr] = this.pi(
        Math.min(eR, -split - band),
        TCS_BRAKE_KP,
        TCS_BRAKE_KI,
        TCS_BRAKE_MAX,
        dt,
        dr,
      );
    }

    const wheels = state.tcs.wheels as unknown as boolean[];
    let active = false;
    for (let n = 0; n < 2; n++) {
      const i = n === 0 ? dl : dr;
      const p = this.brakePressure[i] ?? 0;
      const braking = p > TCS_ACTIVE_LEVEL;
      wheels[i] = braking;
      if (braking) {
        out.pressure[i] = p;
        active = true;
      }
    }
    const cut = this.torqueCut > TCS_ACTIVE_LEVEL ? this.torqueCut : 0;
    state.tcs.torqueCut = cut;
    state.tcs.active = active || cut > 0;
  }

  /** Both controllers back to rest: no cut, no brake, integrals cleared. */
  private release(): void {
    this.torqueCut = 0;
    this.engineIntegral = 0;
    for (let i = 0; i < 4; i++) {
      this.brakePressure[i] = 0;
      this.brakeIntegral[i] = 0;
    }
  }

  /**
   * One PI step with the integral clamped to [0, max] (anti-windup) and the output to [0, max].
   * `slot` -1 is the engine controller, otherwise the wheel index of a brake controller.
   */
  private pi(error: number, kp: number, ki: number, max: number, dt: number, slot: number): number {
    const previous = slot < 0 ? this.engineIntegral : (this.brakeIntegral[slot] ?? 0);
    const integral = Math.min(Math.max(previous + ki * error * dt, 0), max);
    if (slot < 0) this.engineIntegral = integral;
    else this.brakeIntegral[slot] = integral;
    return Math.min(Math.max(kp * error + integral, 0), max);
  }

  /** Filtered wheel speeds, the reference of each driven wheel, its slip and its excess spin. */
  private measure(s: Readonly<AidsSensors>): void {
    const R = this.rollingRadius;
    const k = this.started ? s.dt / (TCS_SPEED_FILTER_TIME + s.dt) : 1;
    this.started = true;
    for (let i = 0; i < 4; i++) {
      // Wheel speed sensors do not report the direction of rotation.
      const v = Math.abs(s.wheelSpin[i] ?? 0) * R;
      const w = this.wheelSpeed[i] ?? 0;
      this.wheelSpeed[i] = w + k * (v - w);
    }
    const vFreeL = this.wheelSpeed[this.freeLeft] ?? 0;
    const vFreeR = this.wheelSpeed[this.freeRight] ?? 0;
    // A turn spreads the undriven wheels by at most |r|·track; a wider gap is a braked wheel.
    const spread = Math.abs(s.yawRate) * this.freeTrack;
    const refL = Math.max(vFreeL, vFreeR - spread);
    const refR = Math.max(vFreeR, vFreeL - spread);
    // The two axles turn about the same centre: a point of the front axle moves at the rear
    // point's speed plus the yaw rate times the wheelbase across it.
    const yaw = s.yawRate * this.wheelbase;
    this.excessOf(this.drivenLeft, this.axleSpeed(refL, yaw));
    this.excessOf(this.drivenRight, this.axleSpeed(refR, yaw));
  }

  /** Speed of the driven axle's point given the undriven axle's on the same side, m/s. */
  private axleSpeed(free: number, yaw: number): number {
    if (this.drivenSteers) return Math.sqrt(free * free + yaw * yaw);
    return Math.sqrt(Math.max(free * free - yaw * yaw, 0));
  }

  private excessOf(i: number, reference: number): void {
    const v = this.wheelSpeed[i] ?? 0;
    const base = Math.max(reference, TCS_MIN_REFERENCE_SPEED);
    this.referenceSpeed[i] = reference;
    this.base[i] = base;
    this.spin[i] = v - reference;
    this.slip[i] = (v - reference) / base;
    this.excess[i] = v - reference - TCS_SLIP_THRESHOLD * base;
  }
}

/** The car's TCS, for the TCS slot of `createDriverAids` (./driverAids). */
export function createTcs(params: Readonly<VehicleParams>): Tcs {
  return new Tcs(params);
}
