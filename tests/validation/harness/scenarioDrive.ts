/**
 * Drives a scenario the way the worker does, step by step with a closed-loop input: the scenario's
 * Rapier world (roads, terrain, objects), the car placed at the scenario's start, the driver aids,
 * the body's collisions and the scenario runtime's run rules (src/worker/runRules.ts). Unlike
 * `runThroughLoop` (./workerRun.ts), the input reads the car's state every step, so a test driver
 * (./driver.ts) can follow a road; there is no clock, message or replay.
 *
 * TEST CODE, NEVER SHIPPED: `RoadPath` gives the test driver a road to follow. The app never steers
 * for the driver (Product Rule 2).
 */

import type { ReplayEvent } from '../../../src/coach/replay';
import { wrapAngle } from '../../../src/physics/frames';
import type { DriverInput, Vec3, VehicleState } from '../../../src/physics/types';
import {
  settleVehicle,
  stepVehicle,
  VEHICLE_STEP,
  type Vehicle,
} from '../../../src/physics/vehicle';
import { SEDAN } from '../../../src/physics/vehicles/sedan';
import { sampleRoad, stationAt, type RoadGeometry } from '../../../src/scenarios/geometry';
import type { Scenario } from '../../../src/scenarios/types';
import { formatScenarioErrors, validateScenario } from '../../../src/scenarios/validate';
import { createDriverAids } from '../../../src/worker/loop';
import { placeVehicle } from '../../../src/worker/placement';
import { ScenarioRunMonitor } from '../../../src/worker/runRules';
import { createRapierWorld } from '../../../src/worker/world/rapierWorld';
import type { InputSource } from './inputs';
import { neutralInput } from './runner';
import type { Path, PathError } from './worlds';

/**
 * A road of a scenario as a path for the test driver: its centreline shifted by `offset` (m, + left,
 * a constant or a function of the station). Searches the whole road each call (no hint), so it
 * follows a closed loop across its seam.
 */
export class RoadPath implements Path {
  /** Station of the car on the road at the last call, m. */
  station = 0;

  constructor(
    readonly geometry: RoadGeometry,
    readonly offset: number | ((station: number) => number),
  ) {}

  error(position: Readonly<Vec3>, heading: number, out: PathError): PathError {
    const location = stationAt(this.geometry, position);
    this.station = location.station;
    const sample = sampleRoad(this.geometry, location.station);
    const target = typeof this.offset === 'number' ? this.offset : this.offset(location.station);
    // The car is to the right of the path when its offset (+ left) is below the target.
    out.offsetRight = target - location.offset;
    out.headingError = wrapAngle(sample.heading - heading);
    // Curvature of the offset line: the centreline's, over (1 - k·offset).
    out.curvature = sample.curvature / (1 - sample.curvature * target);
    return out;
  }
}

/**
 * Pedals that hold a target speed, m/s: throttle below it, brake above it (proportional, both
 * capped), aids from `aids`. For the base input of a test driver on a road with climbs and
 * descents.
 */
export function holdSpeed(
  target: (state: Readonly<VehicleState>) => number,
  aids: DriverInput['aids'],
): InputSource {
  return {
    reset() {},
    sample(state, out) {
      const error = target(state) - state.velocity.x;
      out.throttle = Math.min(0.6, Math.max(0, 0.3 * error));
      out.brake = Math.min(0.5, Math.max(0, -0.3 * (error + 0.5)));
      out.steer = 0;
      out.handbrake = false;
      out.aids.abs = aids.abs;
      out.aids.tcs = aids.tcs;
      out.aids.esc = aids.esc;
    },
  };
}

export interface ScenarioDriveOptions {
  /** The scenario; validated first (it throws on an invalid one). */
  scenario: Scenario;
  input: InputSource;
  /** Longest run, s. */
  duration: number;
  /** Ends the run after the first step for which it holds. */
  until?: (state: Readonly<VehicleState>) => boolean;
  /**
   * Called with each run event of a step (`ReplayEvent`: marker crossings, hits, the end
   * condition), before `onStep`, in the order the worker records them.
   */
  onEvent?: (event: Readonly<ReplayEvent>) => void;
  /** Called after every step with the new state. */
  onStep?: (state: Readonly<VehicleState>) => void;
  /**
   * Brake pedal the car is settled with, 0..1, as `runManoeuvre`'s `startBrake` (spec 11 V12: the
   * hold then starts from the first step). Default: the worker's placement, brakes released.
   */
  startBrake?: number;
}

export interface ScenarioDriveResult {
  /** The car after the run. */
  vehicle: Vehicle;
  /** The run rules' end reason (`RunEndReason`), or null if they did not end the run. */
  endReason: string | null;
  /** Indices (in `Scenario.objects`) of the objects the body hit. */
  objectsHit: number[];
  /** Ids of the markers crossed, in order. */
  markersCrossed: string[];
  steps: number;
}

/** Drives a scenario (see the module doc). Deterministic for the same options. */
export async function driveScenario(options: ScenarioDriveOptions): Promise<ScenarioDriveResult> {
  const validation = validateScenario(options.scenario);
  if (!validation.ok) throw new Error(formatScenarioErrors(validation.errors));
  const scenario = validation.scenario;
  const world = await createRapierWorld(scenario);
  try {
    const vehicle = placeVehicle(
      SEDAN,
      scenario.start,
      world.geometries,
      world.ground,
      createDriverAids(),
    );
    if (options.startBrake !== undefined) {
      settleVehicle(vehicle, world.ground, { brake: options.startBrake });
    }
    world.collisions.reset(vehicle);
    const monitor = new ScenarioRunMonitor(scenario, {
      geometries: world.geometries,
      vehicle: SEDAN,
      start: vehicle.state,
    });
    const objectsHit: number[] = [];
    const markersCrossed: string[] = [];
    const source = options.input;
    source.reset();
    const input = neutralInput();
    const maxSteps = Math.round(options.duration / VEHICLE_STEP);
    let endReason: string | null = null;
    let steps = 0;
    while (steps < maxSteps) {
      source.sample(vehicle.state, input);
      const state = stepVehicle(vehicle, input, VEHICLE_STEP, world.ground);
      world.collisions.resolve(vehicle, (event) => monitor.collision(event));
      steps++;
      endReason = monitor.check(state);
      for (const event of monitor.takeEvents()) {
        options.onEvent?.(event);
        const value = event.value ?? -1;
        if (event.kind === 'collision') objectsHit.push(value);
        if (event.kind === 'markerCrossed') {
          markersCrossed.push(scenario.markers[value]?.id ?? String(value));
        }
      }
      options.onStep?.(state);
      if (endReason !== null || options.until?.(state)) break;
    }
    return { vehicle, endReason, objectsHit, markersCrossed, steps };
  } finally {
    world.free();
  }
}
