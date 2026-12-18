/**
 * The physics budget (docs/spec.md, section 5: "one step costs under 0.1 ms on average on the
 * reference laptop", section 10: "real time at 1000 Hz with under 10 % of a core").
 *
 * Measures the average cost of one step as the worker runs it: the loop's tick with the vehicle
 * model, ABS, TCS and ESC, the wheels' Rapier ray casts, the body's collision sweep, the replay
 * recorder and the 60 Hz snapshots, on the scripted drive (./harness/workerRun.ts). The figure is
 * printed for the CI log, with whether it is under the 0.1 ms target. The machine running the tests
 * is not the reference laptop, so the test fails only when the cost is clearly over the budget
 * (twice it), not on noise near it: a figure between the two is printed as over the target.
 */

import { describe, expect, it } from 'vitest';
import type { DriverInput, VehicleState } from '../../src/physics/types';
import { buildRoadGeometry } from '../../src/scenarios/geometry';
import { HIGHWAY_LANE_WIDTH, mountainHighway } from '../../src/scenarios/highway';
import type { Road } from '../../src/scenarios/types';
import {
  AIDS_ON,
  drivePadScenario,
  driveScenario,
  holdSpeed,
  type InputSource,
  pathDriver,
  RoadPath,
  runThroughLoop,
} from './harness';

/** Spec 5 budget, ms per step. */
const STEP_BUDGET_MS = 0.1;

describe('physics budget (spec 5)', () => {
  it('prints the mean cost of one worker step on the scripted drive', async () => {
    const result = await runThroughLoop({
      scenario: drivePadScenario(),
      seconds: 40,
      fps: 60,
      // The first 10 s warm up the JIT; the next 30 s (TCS, the curves, ESC, ABS) are timed.
      measure: { clock: () => performance.now(), fromSeconds: 10 },
    });
    const measured = result.measured as { wallMs: number; steps: number };
    const perStepMs = measured.wallMs / measured.steps;
    const verdict =
      perStepMs < STEP_BUDGET_MS
        ? 'UNDER the 0.1 ms target'
        : 'OVER the 0.1 ms target (the test still passes up to twice it: read this before merging)';
    process.stdout.write(
      `physics budget: ${(perStepMs * 1000).toFixed(1)} µs per worker step on average, ` +
        `${verdict} (target ${STEP_BUDGET_MS * 1000} µs, spec 5), over ${measured.steps} steps ` +
        `(model, aids, Rapier ground and collisions, recorder), ` +
        `${(perStepMs * 100).toFixed(1)} % of a core at 1000 steps per second\n`,
    );
    expect(measured.steps).toBeGreaterThanOrEqual(30_000);
    expect(perStepMs).toBeLessThan(2 * STEP_BUDGET_MS);
  }, 60_000);

  // The scene of the frame-rate target (spec 10: "on the mountain highway"): the car in the right
  // lane at 80 km/h, through the highway's curves, climbs and bridge, with every wheel's ray cast
  // into the highway's terrain mesh and the body's sweep against its guard rails each step. Timed
  // as the vehicle model, aids, ground and collisions per step (no worker loop, recorder or
  // snapshots: the drive pad figure above has them), minus the test driver's own time.
  it('prints the mean cost of one step on the mountain highway at 80 km/h', async () => {
    const geometry = buildRoadGeometry(mountainHighway.roads[0] as Road);
    const driver = pathDriver({
      path: new RoadPath(geometry, -HIGHWAY_LANE_WIDTH / 2),
      base: holdSpeed(() => 80 / 3.6, AIDS_ON),
    });
    const warmUpS = 10;
    let driverMs = 0;
    let firstMs: number | null = null;
    let lastMs = 0;
    let timedSteps = 0;
    // The test driver searches the whole road for the car's station: its time is not physics.
    const timedDriver: InputSource = {
      reset: () => driver.reset(),
      sample(state: Readonly<VehicleState>, out: DriverInput) {
        const t0 = performance.now();
        driver.sample(state, out);
        if (firstMs !== null) driverMs += performance.now() - t0;
      },
    };
    const run = await driveScenario({
      scenario: mountainHighway,
      input: timedDriver,
      duration: 40,
      onStep: (state) => {
        if (state.time < warmUpS) return;
        const now = performance.now();
        if (firstMs === null) firstMs = now;
        else timedSteps++;
        lastMs = now;
      },
    });
    expect(run.endReason).toBeNull();
    expect(run.vehicle.state.speed * 3.6).toBeGreaterThan(70);
    expect(timedSteps).toBeGreaterThanOrEqual(29_000);
    const perStepMs = (lastMs - (firstMs ?? lastMs) - driverMs) / timedSteps;
    process.stdout.write(
      `physics budget, mountain highway at 80 km/h: ${(perStepMs * 1000).toFixed(1)} µs per step ` +
        `on average (model, aids, Rapier ground and collisions), over ${timedSteps} steps, ` +
        `${(perStepMs * 100).toFixed(1)} % of a core at 1000 steps per second, ` +
        `${(1 / perStepMs).toFixed(1)} times real time on one core\n`,
    );
    expect(perStepMs).toBeLessThan(2 * STEP_BUDGET_MS);
  }, 120_000);
});
