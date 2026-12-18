/**
 * Brakes: per-wheel brake pressure with finite build and release rates, and the brake torque it
 * gives (docs/spec.md, sections 4.4 and 4.5).
 *
 * Pressure is normalised, 0..1 (1 is the pressure of a full pedal). Each wheel's pressure moves
 * toward its target at a fixed rate, so going from zero to full, or back, takes
 * `BRAKE_PRESSURE_FULL_TIME` (spec 4.5: full pressure in 0.15 s). The target is the pedal, unless an
 * aid overrides it on that wheel. Brake torque = pressure × the wheel's largest brake torque
 * (spec 4.4: 1700 N·m front, 750 N·m rear), plus the handbrake on the rear wheels.
 *
 * Interface for the aids (spec 4.5: aids act only through per-wheel brake pressure and engine
 * torque; the engine torque cut is an input of ./drivetrain):
 * - `setOverride(wheel, target)` replaces the pedal as that wheel's pressure target for the step.
 *   ABS releases with a target below the current pressure, holds with the current pressure
 *   (`pressure[wheel]`) as the target, and builds again toward the pedal. TCS and ESC build pressure
 *   on a wheel with any pedal position. The hydraulic rate limit applies to every target.
 * - `clearOverrides()` hands every wheel back to the pedal. The vehicle calls it once per step,
 *   before the aids set their overrides and before `update` (./aids/hook).
 *
 * With every aid off nothing calls `setOverride`: the pedal alone sets the pressure (spec 4.5, "off
 * means off").
 *
 * Nothing here allocates during a step.
 */

import type { VehicleParams } from './vehicles/params';

/**
 * Time for the brake pressure to go from zero to full, or from full to zero, s (spec 4.5,
 * calibration; release at the same rate as the build, owner-review R12).
 */
export const BRAKE_PRESSURE_FULL_TIME = 0.15;

/**
 * Handbrake torque on each rear wheel while the lever is pulled, N·m, applied at once (a cable, not
 * the hydraulic circuit). Enough to lock a rear wheel on dry asphalt. Not used by MVP drills
 * (calibration, owner-review R12).
 */
export const HANDBRAKE_TORQUE_REAR = 1200;

export class Brakes {
  /** Brake pressure per wheel (FL, FR, RL, RR), 0..1. Dimensionless. */
  readonly pressure: number[] = [0, 0, 0, 0];
  /**
   * Brake torque per wheel, N·m, ≥ 0: pressure times the wheel's largest torque, plus the handbrake
   * on the rear wheels. This is `WheelState.brakeTorque`.
   */
  readonly torque: number[] = [0, 0, 0, 0];
  /** Per wheel: whether an aid overrides the pedal this step. */
  readonly overridden: boolean[] = [false, false, false, false];
  /** Per wheel: the aid's pressure target, 0..1, used while `overridden`. */
  readonly overrideTarget: number[] = [0, 0, 0, 0];

  private readonly maxTorque: readonly number[];

  constructor(params: Readonly<VehicleParams>) {
    const f = params.brakeTorqueMaxFront;
    const r = params.brakeTorqueMaxRear;
    this.maxTorque = [f, f, r, r];
  }

  /** An aid sets a wheel's pressure target, 0..1, in place of the pedal for this step. */
  setOverride(wheel: number, target: number): void {
    this.overridden[wheel] = true;
    this.overrideTarget[wheel] = Math.min(Math.max(target, 0), 1);
  }

  /** Every wheel follows the pedal again. */
  clearOverrides(): void {
    for (let i = 0; i < 4; i++) this.overridden[i] = false;
  }

  /** All pressures and torques to zero, no override. */
  reset(): void {
    for (let i = 0; i < 4; i++) {
      this.pressure[i] = 0;
      this.torque[i] = 0;
      this.overridden[i] = false;
      this.overrideTarget[i] = 0;
    }
  }

  /**
   * Moves each wheel's pressure toward its target and computes the brake torques.
   *
   * @param pedal brake pedal, 0..1
   * @param handbrake whether the handbrake lever is pulled
   * @param dt step, s
   */
  update(pedal: number, handbrake: boolean, dt: number): void {
    const pedalTarget = Math.min(Math.max(pedal, 0), 1);
    const maxChange = dt / BRAKE_PRESSURE_FULL_TIME;
    // Within a rounding error of one step's change, the target is reached: zero to full then takes
    // exactly BRAKE_PRESSURE_FULL_TIME / dt steps, not one more for a residue of 1e-15.
    const snap = maxChange * (1 + 1e-9);
    for (let i = 0; i < 4; i++) {
      const target = this.overridden[i] ? (this.overrideTarget[i] ?? 0) : pedalTarget;
      const p = this.pressure[i] ?? 0;
      const diff = target - p;
      let next: number;
      if (Math.abs(diff) <= snap) next = target;
      else next = diff > 0 ? p + maxChange : p - maxChange;
      this.pressure[i] = next;
      this.torque[i] =
        next * (this.maxTorque[i] ?? 0) + (handbrake && i >= 2 ? HANDBRAKE_TORQUE_REAR : 0);
    }
  }
}
