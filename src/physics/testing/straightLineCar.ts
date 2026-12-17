/**
 * Test support only: a car driving in a straight line on flat ground, with the real drivetrain,
 * brakes and tire model, for the drivetrain and brake tests. Not used by the app.
 *
 * The body is a point mass on a line (no pitch, static corner loads, no lateral motion), so the
 * tests isolate the wheel spin, drivetrain and brake behaviour. An optional constant grade (uphill
 * positive) adds the weight's component along the slope and scales the corner loads by the cosine
 * of the slope angle; the load transfer a slope causes is left out.
 *
 * STAND-IN FOR #11 AND #14: the slip ratio here is the STATIC one,
 * κ = (ω·R - Vx) / max(|Vx|, ε), not the transient (relaxation-length) slip of spec 4.2 that #11
 * implements. Once #11 merges, the vehicle model (#14) replaces this harness's slip with the
 * transient slip state; these tests should then run on that model.
 */

import { Brakes } from '../brakes';
import { Drivetrain } from '../drivetrain';
import { SURFACES } from '../surfaces';
import { computeTireForces, createTireForces, type TireForces } from '../tire';
import type { SurfaceId } from '../types';
import { GRAVITY } from '../units';
import type { VehicleParams } from '../vehicles/params';
import { deriveChassis } from '../vehicles/params';
import { SEDAN } from '../vehicles/sedan';

/** Production step, s (spec 5). */
export const DT = 0.001;

/**
 * Speed floor of the static slip stand-in, m/s. Keeps κ finite at rest and the explicit wheel
 * integration stable at 1 ms for the lightest wheel (spin stiffness C_κ·R²/(ε·I) times dt under 2).
 */
export const SLIP_SPEED_FLOOR = 2;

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
  readonly slip: number[] = [0, 0, 0, 0];
  readonly fx: number[] = [0, 0, 0, 0];
  readonly rolling: number[] = [0, 0, 0, 0];
  readonly tires: TireForces[] = [0, 1, 2, 3].map(() => createTireForces());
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
      const kappa = (spin * R - this.speed) / Math.max(Math.abs(this.speed), SLIP_SPEED_FLOOR);
      this.slip[i] = kappa;
      const surface = this.surfaces[i] ?? 'dryAsphalt';
      const tire = this.tires[i] ?? createTireForces();
      computeTireForces(SURFACES[surface], load, load, kappa, 0, tire);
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
