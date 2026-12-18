/**
 * Runs one scripted manoeuvre on the vehicle model directly, at the production step, without the
 * worker or rendering (docs/spec.md, section 11; CLAUDE.md, Testing Guidelines).
 *
 * The car is the MVP sedan, placed at the world's start, settled at rest on the ground
 * (`settleVehicle`), given its start speed, then stepped at `VEHICLE_STEP` (1 ms) with the input
 * sampled before each step. The run ends at `duration` or after the first step for which `until`
 * holds.
 */

import type { DriverAids } from '../../../src/physics/aids/hook';
import type { DriverInput, VehicleState } from '../../../src/physics/types';
import {
  createVehicle,
  settleVehicle,
  stepVehicle,
  VEHICLE_STEP,
  type Vehicle,
} from '../../../src/physics/vehicle';
import type { VehicleParams } from '../../../src/physics/vehicles/params';
import { SEDAN } from '../../../src/physics/vehicles/sedan';
import type { InputSource } from './inputs';
import { createTrace, recordSample, type Probe, type Trace } from './trace';
import type { World } from './worlds';

export interface RunOptions {
  world: World;
  input: InputSource;
  /** Start speed, m/s, along the start heading (default 0). */
  speed?: number;
  /**
   * The driver aids object (default: the vehicle's default, no aids until #15 to #17 merge). The
   * aid switches come from the input.
   */
  aids?: DriverAids;
  /** Brake pressure the car starts with, 0..1 (default 0; `SettleOptions.brake`). */
  startBrake?: number;
  /** Longest run, s. */
  duration: number;
  /** Ends the run after the first step for which it holds. */
  until?: (state: Readonly<VehicleState>) => boolean;
  /** Record every n-th step into the trace (default 1: every step). The start and end always are. */
  recordEvery?: number;
  /** Extra channels recorded with each sample. */
  probes?: Readonly<Record<string, Probe>>;
  /** Vehicle (default the MVP sedan). */
  params?: Readonly<VehicleParams>;
  /** Step, s (default `VEHICLE_STEP`, the production step). */
  dt?: number;
}

export interface RunResult {
  /** The car after the run (its `state` is the final state). */
  vehicle: Vehicle;
  /** Recorded time series, from the settled start (t = 0) on. */
  trace: Trace;
  /** Steps taken. */
  steps: number;
  /** Whether `until` ended the run (false: it ran for `duration`). */
  stopped: boolean;
}

/** A neutral input, aids off: the object a run fills each step. */
export function neutralInput(): DriverInput {
  return {
    steer: 0,
    throttle: 0,
    brake: 0,
    handbrake: false,
    aids: { abs: false, tcs: false, esc: false },
  };
}

/** Runs a manoeuvre (see the module doc). Deterministic for the same options. */
export function runManoeuvre(options: RunOptions): RunResult {
  const dt = options.dt ?? VEHICLE_STEP;
  const { world } = options;
  const vehicle = createVehicle(
    options.params ?? SEDAN,
    { ...world.start, position: { ...world.start.position }, speed: options.speed ?? 0 },
    options.aids,
  );
  const startOptions = options.startBrake === undefined ? {} : { brake: options.startBrake };
  settleVehicle(vehicle, world.ground, startOptions);
  const source = options.input;
  source.reset();
  const input = neutralInput();
  const probes = options.probes ?? {};
  const trace = createTrace(Object.keys(probes));
  const every = Math.max(1, Math.floor(options.recordEvery ?? 1));
  const maxSteps = Math.round(options.duration / dt);

  // Each sample holds a state and the input the driver holds from that time over the next step.
  let steps = 0;
  let stopped = false;
  for (;;) {
    source.sample(vehicle.state, input);
    const last = stopped || steps >= maxSteps;
    if (last || steps % every === 0) recordSample(trace, vehicle.state, input, probes);
    if (last) break;
    const state = stepVehicle(vehicle, input, dt, world.ground);
    steps++;
    stopped = options.until?.(state) ?? false;
  }
  return { vehicle, trace, steps, stopped };
}
