/**
 * Test support only: a car driving in a straight line on flat ground, with the real drivetrain,
 * brakes and tire model, for the drivetrain and brake tests. Not used by the app.
 *
 * The body is a point mass on a line (no pitch, static corner loads, no lateral motion), so the
 * tests isolate the wheel spin, drivetrain and brake behaviour. An optional constant grade (uphill
 * positive) adds the weight's component along the slope and scales the corner loads by the cosine
 * of the slope angle; the load transfer a slope causes is left out.
 *
 * Each wheel's slip is the transient (relaxation-length) slip of spec 4.2 (./slip, #11), used as
 * the vehicle model (#14) will: `stepTireSlip` with the current speeds, `lowSpeedSlip`, then
 * `computeTireForces`, then the wheel spin and the body. Only the body is simplified. The
 * assembled car (../vehicle, #14) adds pitch, load transfer and the suspension; these tests keep
 * the one-dimensional car on purpose, so a drivetrain or brake result does not depend on them.
 */

import { Brakes } from '../brakes';
import { Drivetrain } from '../drivetrain';
import {
  createRelaxationLengths,
  createTransientSlip,
  lowSpeedSlip,
  stepTireSlip,
  type RelaxationLengths,
  type TransientSlip,
} from '../slip';
import { SURFACES } from '../surfaces';
import { computeTireForces, createTireForces, type TireForces } from '../tire';
import type { SurfaceId } from '../types';
import { GRAVITY } from '../units';
import type { VehicleParams } from '../vehicles/params';
import { deriveChassis } from '../vehicles/params';
import { SEDAN } from '../vehicles/sedan';

/** Production step, s (spec 5). */
export const DT = 0.001;

/** Air density, kg/m³ (sea level, 15 °C), for the aerodynamic drag. */
const AIR_DENSITY = 1.225;

export interface StraightLineInput {
  throttle: number;
  brake: number;
  torqueCut: number;
  /** Whether the handbrake is pulled (default false). */
  handbrake?: boolean;
}

export class StraightLineCar {
  /** Road speed, m/s. */
  speed = 0;
  readonly drivetrain: Drivetrain;
  readonly brakes: Brakes;
  /** Transient slip ratio κ' per wheel (`WheelState.slipRatio`), dimensionless. */
  readonly slip: number[] = [0, 0, 0, 0];
  readonly fx: number[] = [0, 0, 0, 0];
  readonly rolling: number[] = [0, 0, 0, 0];
  readonly tires: TireForces[] = [0, 1, 2, 3].map(() => createTireForces());
  private readonly states: TransientSlip[] = [0, 1, 2, 3].map(() => createTransientSlip());
  private readonly lengths: RelaxationLengths[] = [0, 1, 2, 3].map(() => createRelaxationLengths());
  private readonly damped: TransientSlip = createTransientSlip();
  private readonly loads: number[];
  private readonly slopeSin: number;

  constructor(
    readonly surfaces: readonly [SurfaceId, SurfaceId, SurfaceId, SurfaceId],
    speed = 0,
    readonly params: Readonly<VehicleParams> = SEDAN,
    /** Road grade, rise over run (0.08 for 8 %), positive uphill in the direction of travel. */
    readonly grade = 0,
  ) {
    const angle = Math.atan(grade);
    this.slopeSin = Math.sin(angle);
    const cos = Math.cos(angle);
    this.loads = deriveChassis(params).corners.map((c) => c.staticLoad * cos);
    this.drivetrain = new Drivetrain(params);
    this.brakes = new Brakes(params);
    this.speed = speed;
    this.drivetrain.reset(speed);
  }

  step(input: StraightLineInput): void {
    const p = this.params;
    const R = p.rollingRadius;
    let force = 0;
    for (let i = 0; i < 4; i++) {
      const spin = this.drivetrain.spinRate[i] ?? 0;
      const load = this.loads[i] ?? 0;
      const surface = SURFACES[this.surfaces[i] ?? 'dryAsphalt'];
      const state = this.states[i] ?? createTransientSlip();
      const lengths = this.lengths[i] ?? createRelaxationLengths();
      const Vx = this.speed;
      const carcassLong = p.tireCarcassStiffnessLong;
      const carcassLat = p.tireCarcassStiffnessLat;
      stepTireSlip(
        state,
        Vx,
        0,
        spin,
        R,
        surface,
        load,
        load,
        carcassLong,
        carcassLat,
        DT,
        lengths,
      );
      const tau = p.lowSpeedSlipDampingTime;
      lowSpeedSlip(state, Vx, 0, spin, R, surface, lengths, tau, this.damped);
      this.slip[i] = state.kappa;
      const tire = this.tires[i] ?? createTireForces();
      computeTireForces(surface, load, load, this.damped.kappa, 0, tire);
      this.fx[i] = tire.fx;
      this.rolling[i] = tire.rollingResistance;
      force += tire.fx;
    }
    this.brakes.update(input.brake, input.handbrake ?? false, DT);
    this.drivetrain.step(
      input.throttle,
      input.torqueCut,
      this.fx,
      this.rolling,
      this.brakes.torque,
      DT,
    );
    const drag = 0.5 * AIR_DENSITY * p.dragArea * this.speed * Math.abs(this.speed);
    const weight = p.mass * GRAVITY * this.slopeSin;
    this.speed += (DT * (force - drag - weight)) / p.mass;
  }

  run(seconds: number, input: StraightLineInput, each?: (car: StraightLineCar) => void): void {
    const n = Math.round(seconds / DT);
    for (let k = 0; k < n; k++) {
      this.step(input);
      each?.(this);
    }
  }
}
