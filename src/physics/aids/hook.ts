/**
 * The interface between the vehicle step and the driver aids, ABS, TCS and ESC (docs/spec.md,
 * sections 4.5 and 5). The MVP aids (#15 to #17) implement `DriverAids`; until they merge the
 * vehicle runs with `NO_AIDS`, which never intervenes.
 *
 * Aids act only as a real car's do (spec 4.5, Product Rule 2): through the brake pressure of each
 * wheel (`AidsBrakeCommand.setOverride`, with the hydraulic rate limit of ../brakes) and through an
 * engine torque cut (`AidsState.tcs.torqueCut`, `AidsState.esc.torqueCut`; the vehicle applies the
 * larger of the two). They read what a car's sensors give (`AidsSensors`) and never touch the body,
 * the tires or the driver's input.
 *
 * Order within the step (spec 5): the vehicle computes the contacts, suspension and tire forces,
 * fills `AidsSensors`, hands every wheel back to the pedal (`clearOverrides`), sets each aid's
 * `enabled` flag from the driver's switches, then calls `update` once. The brakes and the
 * drivetrain then act on what the aids set, in the same step.
 *
 * One `DriverAids` object holds ABS, TCS and ESC together (#15 to #17 each add their part to it),
 * and its single `update` settles any conflict before it touches the brakes, because the last
 * `setOverride` on a wheel wins. The rule, per wheel and per step:
 * - TCS and ESC requests combine as the highest pressure target of the two (and of the pedal).
 * - ABS has the last word on a wheel it is regulating: in release or hold, its target caps that
 *   wheel's pressure, whoever asked for more. A locked wheel gives no lateral force, which is what
 *   ESC brakes a wheel for, so a build that would lock the wheel is never let through (the usual
 *   arrangement in production systems, where slip control sits under the stability control).
 * - The engine torque cut is the largest of TCS's and ESC's (the vehicle applies the larger).
 * So each aid computes its request first, then the object calls `setOverride` once per wheel with
 * the settled target.
 *
 * Nothing here allocates during a step.
 */

import type { Brakes } from '../brakes';
import type { AbsPhase, AidsState, DriverInput, PerWheel } from '../types';

/** What the aids may read each step. SI units; per-wheel arrays in wheel order FL, FR, RL, RR. */
export interface AidsSensors {
  /** Step, s. */
  dt: number;
  /** The driver's input this step, after clamping (pedals, steering, aid switches). */
  input: Readonly<DriverInput>;
  /** Wheel spin rates at the start of the step, rad/s, positive rolling forward. */
  wheelSpin: readonly number[];
  /** Transient slip ratio κ' per wheel this step, dimensionless (`WheelState.slipRatio`). */
  slipRatio: readonly number[];
  /** Transient slip angle α' per wheel this step, rad, Pacejka's sign (`WheelState.slipAngle`). */
  slipAngle: readonly number[];
  /** Brake pressure per wheel before this step's update, 0..1 (../brakes). */
  brakePressure: readonly number[];
  /** Forward speed of the centre of gravity, m/s, vehicle frame x. */
  forwardSpeed: number;
  /**
   * Lateral speed of the centre of gravity, m/s, vehicle frame y (+left). It stands for the output
   * of a production ESC's body-slip estimator (which fuses yaw rate, lateral acceleration, wheel
   * speeds and steering), so ESC can apply its body slip rule (spec 4.5: above 6°) as
   * atan2(lateralSpeed, |forwardSpeed|) without integrating `lateralAcceleration`, which drifts.
   */
  lateralSpeed: number;
  /** Yaw rate, rad/s, +left (vehicle frame z). */
  yawRate: number;
  /**
   * Lateral acceleration, m/s², +left: the kinematic acceleration of the centre of gravity over the
   * last step, vehicle frame y (`VehicleState.acceleration`). Kinematic, without gravity: a real
   * accelerometer reads specific force, which includes the cross-slope part of gravity on a crowned
   * or banked road. Equal on the MVP's flat drills; an ESC (#17) that must work on a banked road
   * would add that part.
   */
  lateralAcceleration: number;
  /** Longitudinal acceleration, m/s², +forward, as `lateralAcceleration`. */
  longitudinalAcceleration: number;
  /** Steering wheel angle, rad, +left. */
  steeringWheelAngle: number;
  /** Mean road-wheel angle of the front axle, rad, +left. */
  roadWheelAngle: number;
  /**
   * Intended yaw rate of the linear bicycle model, rad/s (`VehicleState.yawRateTarget`), computed
   * with the friction estimate ESC left in `AidsState.esc.frictionEstimate` on the previous step.
   */
  yawRateTarget: number;
}

/** What the aids may command on the brakes: a per-wheel pressure target (../brakes). */
export type AidsBrakeCommand = Pick<Brakes, 'setOverride'>;

/** The driver aids of one car, called once per step by the vehicle. */
export interface DriverAids {
  /** Back to the state at the start of a run: no intervention, no memory of past steps. */
  reset(): void;
  /**
   * One step. Reads `sensors`; may set per-wheel brake pressure targets on `brakes`; writes its
   * activity into `state` (`active`, `wheels`, `abs.phase`, the torque cuts and ESC's friction
   * estimate). `state.*.enabled` is already set from the driver's switches. With an aid switched
   * off, it must leave that aid inactive, with no brake override and no torque cut (spec 4.5,
   * "off means off").
   */
  update(sensors: Readonly<AidsSensors>, brakes: AidsBrakeCommand, state: AidsState): void;
}

/** Aids that never intervene: the default until ABS, TCS and ESC (#15 to #17) are wired in. */
export const NO_AIDS: DriverAids = {
  reset(): void {},
  update(_sensors: Readonly<AidsSensors>, _brakes: AidsBrakeCommand, state: AidsState): void {
    clearAidActivity(state);
  },
};

/**
 * Marks every aid inactive, with no brake intervention and no torque cut. Leaves `enabled` and
 * ESC's friction estimate as they are.
 */
export function clearAidActivity(state: AidsState): void {
  clearWheels(state.abs.wheels);
  clearWheels(state.tcs.wheels);
  clearWheels(state.esc.wheels);
  const phase = state.abs.phase as unknown as AbsPhase[];
  for (let i = 0; i < 4; i++) phase[i] = 'off';
  state.abs.active = false;
  state.tcs.active = false;
  state.esc.active = false;
  state.tcs.torqueCut = 0;
  state.esc.torqueCut = 0;
}

/** The vehicle owns its state's arrays; `PerWheel` is read-only only to the state's readers. */
function clearWheels(wheels: PerWheel<boolean>): void {
  const w = wheels as unknown as boolean[];
  for (let i = 0; i < 4; i++) w[i] = false;
}
