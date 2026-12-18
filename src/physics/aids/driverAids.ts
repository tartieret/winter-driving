/**
 * The car's driver aids as one `DriverAids` object (./hook): ABS (./abs), with a slot each for TCS
 * (#16) and ESC (#17). It settles their brake requests into one pressure target per wheel, applying
 * the conflict rule of ./hook, and sets each wheel's override once.
 *
 * **Adding TCS or ESC.** Each implements `BrakeAid` in its own file and replaces its slot's default
 * in `createDriverAids` (one line each, `tcs` and `esc`). An aid writes its own part of `AidsState`
 * (`active`, `wheels`, `torqueCut`, and for ESC `frictionEstimate`) and fills its `BrakeRequest`; it
 * never calls the brakes. Its `update` runs only while its switch is on; while it is off this
 * object resets it and clears its request (spec 4.5, "off means off").
 *
 * **Per step, per wheel** (./hook gives the reasons):
 * 1. TCS, then ESC, fill their requests (if switched on). Each aid's activity in the state is
 *    cleared just before that aid runs (`enabled` and ESC's friction estimate stay), so TCS and
 *    ESC read one another's and ABS's activity of the previous step (ABS phases included).
 * 2. Demand = the highest of the pedal, TCS's and ESC's `pressure`; then the lowest `ceiling`
 *    (ESC lowering a wheel) caps it, so a lower ESC target wins over the highest.
 * 3. ABS (if switched on) regulates every wheel with a demand above zero, whatever its source, with
 *    its release slip lowered to an aid's `absSlipLimit` where one is asked for; its target caps the
 *    demand. Switched off, it keeps measuring the wheels and the reference speed (`Abs.observe`)
 *    and regulates nothing.
 * 4. `setOverride` once per wheel that an aid acted on (an ABS regulation, a request or a ceiling);
 *    the other wheels follow the pedal with no override at all.
 *
 * Nothing here allocates during a step.
 */

import type { AidsState } from '../types';
import type { VehicleParams } from '../vehicles/params';
import { Abs, NO_SLIP_LIMIT } from './abs';
import { Esc } from './esc';
import {
  clearAbsActivity,
  clearEscActivity,
  clearTcsActivity,
  type AidsBrakeCommand,
  type AidsSensors,
  type DriverAids,
} from './hook';
import { createTcs } from './tcs';

/** No request on a wheel, in the arrays of `BrakeRequest`. */
export const NO_REQUEST = -1;

/** What one aid asks of the brakes this step; per-wheel arrays in the order FL, FR, RL, RR. */
export interface BrakeRequest {
  /**
   * Pressure the aid asks for, 0..1, or `NO_REQUEST`. Raises the wheel's demand: the demand is the
   * highest of the pedal and every aid's request.
   */
  readonly pressure: number[];
  /**
   * Pressure ceiling, 0..1, or `NO_REQUEST`. Lowers the wheel's demand below the pedal and every
   * request (ESC releasing a wheel); the lowest ceiling wins. ABS may still cap below it.
   */
  readonly ceiling: number[];
  /**
   * Release slip for ABS on this wheel, dimensionless, or `NO_REQUEST`: ABS uses it in place of its
   * own when it is lower (ESC asking for less slip on a wheel ABS controls).
   */
  readonly absSlipLimit: number[];
}

/** A request with nothing asked. */
export function createBrakeRequest(): BrakeRequest {
  return {
    pressure: [NO_REQUEST, NO_REQUEST, NO_REQUEST, NO_REQUEST],
    ceiling: [NO_REQUEST, NO_REQUEST, NO_REQUEST, NO_REQUEST],
    absSlipLimit: [NO_REQUEST, NO_REQUEST, NO_REQUEST, NO_REQUEST],
  };
}

/** Clears every entry of a request. */
export function clearBrakeRequest(r: BrakeRequest): void {
  for (let i = 0; i < 4; i++) {
    r.pressure[i] = NO_REQUEST;
    r.ceiling[i] = NO_REQUEST;
    r.absSlipLimit[i] = NO_REQUEST;
  }
}

/** An aid that acts through brake requests and its own torque cut: TCS (#16) and ESC (#17). */
export interface BrakeAid {
  /** Back to the state at the start of a run. */
  reset(): void;
  /**
   * One step, with the aid switched on. Fills `out` (cleared before the call) and writes the aid's
   * own part of `state`.
   */
  update(sensors: Readonly<AidsSensors>, state: AidsState, out: BrakeRequest): void;
}

/** A slot with no aid in it yet: asks for nothing. */
export const NO_BRAKE_AID: BrakeAid = {
  reset(): void {},
  update(): void {},
};

/** The aids `createDriverAids` puts in the TCS and ESC slots (defaults: the car's TCS and ESC). */
export interface BrakeAidSlots {
  tcs?: BrakeAid;
  esc?: BrakeAid;
}

/** ABS, TCS and ESC of one car (see the module doc). */
export class CompositeDriverAids implements DriverAids {
  readonly abs: Abs;
  readonly tcs: BrakeAid;
  readonly esc: BrakeAid;
  /** Per wheel, the settled demand before ABS, 0..1. */
  readonly demand: number[] = [0, 0, 0, 0];
  private readonly tcsRequest = createBrakeRequest();
  private readonly escRequest = createBrakeRequest();
  private readonly slipLimit: number[] = [
    NO_SLIP_LIMIT,
    NO_SLIP_LIMIT,
    NO_SLIP_LIMIT,
    NO_SLIP_LIMIT,
  ];
  private readonly requested: boolean[] = [false, false, false, false];

  constructor(params: Readonly<VehicleParams>, slots: BrakeAidSlots = {}) {
    this.abs = new Abs(params);
    this.tcs = slots.tcs ?? NO_BRAKE_AID;
    this.esc = slots.esc ?? NO_BRAKE_AID;
  }

  reset(): void {
    this.abs.reset();
    this.tcs.reset();
    this.esc.reset();
    clearBrakeRequest(this.tcsRequest);
    clearBrakeRequest(this.escRequest);
  }

  update(sensors: Readonly<AidsSensors>, brakes: AidsBrakeCommand, state: AidsState): void {
    // TCS and ESC read one another's and ABS's activity of the previous step, so each aid's part
    // of the state is cleared only just before that aid writes it.
    clearTcsActivity(state);
    runSlot(this.tcs, state.tcs.enabled, sensors, state, this.tcsRequest);
    clearEscActivity(state);
    runSlot(this.esc, state.esc.enabled, sensors, state, this.escRequest);

    const pedal = sensors.input.brake;
    const tcs = this.tcsRequest;
    const esc = this.escRequest;
    for (let i = 0; i < 4; i++) {
      const raiseTcs = tcs.pressure[i] ?? NO_REQUEST;
      const raiseEsc = esc.pressure[i] ?? NO_REQUEST;
      const ceilTcs = tcs.ceiling[i] ?? NO_REQUEST;
      const ceilEsc = esc.ceiling[i] ?? NO_REQUEST;
      let d = Math.max(pedal, raiseTcs, raiseEsc);
      if (ceilTcs !== NO_REQUEST) d = Math.min(d, ceilTcs);
      if (ceilEsc !== NO_REQUEST) d = Math.min(d, ceilEsc);
      this.demand[i] = d;
      this.requested[i] =
        raiseTcs !== NO_REQUEST ||
        raiseEsc !== NO_REQUEST ||
        ceilTcs !== NO_REQUEST ||
        ceilEsc !== NO_REQUEST;
      let limit = NO_SLIP_LIMIT;
      const limTcs = tcs.absSlipLimit[i] ?? NO_REQUEST;
      const limEsc = esc.absSlipLimit[i] ?? NO_REQUEST;
      if (limTcs !== NO_REQUEST) limit = Math.min(limit, limTcs);
      if (limEsc !== NO_REQUEST) limit = Math.min(limit, limEsc);
      this.slipLimit[i] = limit;
    }

    const abs = this.abs;
    clearAbsActivity(state);
    if (state.abs.enabled) abs.update(sensors, this.demand, this.slipLimit, state);
    else abs.observe(sensors);

    for (let i = 0; i < 4; i++) {
      if (state.abs.enabled && abs.regulating[i]) {
        brakes.setOverride(i, Math.min(abs.target[i] ?? 0, this.demand[i] ?? 0));
      } else if (this.requested[i]) {
        brakes.setOverride(i, this.demand[i] ?? 0);
      }
    }
  }
}

function runSlot(
  aid: BrakeAid,
  enabled: boolean,
  sensors: Readonly<AidsSensors>,
  state: AidsState,
  out: BrakeRequest,
): void {
  clearBrakeRequest(out);
  if (enabled) aid.update(sensors, state, out);
  else aid.reset();
}

/**
 * The driver aids of a car: ABS, TCS (./tcs), and ESC (./esc). Pass it to
 * `createVehicle` (../vehicle).
 *
 * @param params the car (the ABS converts wheel spin with its rolling radius)
 * @param slots aids for the TCS and ESC slots (tests; the defaults are the car's own)
 */
export function createDriverAids(
  params: Readonly<VehicleParams>,
  slots: BrakeAidSlots = {},
): CompositeDriverAids {
  return new CompositeDriverAids(params, {
    tcs: slots.tcs ?? createTcs(params),
    esc: slots.esc ?? new Esc(params),
  });
}
