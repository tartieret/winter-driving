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
import { drivePadScenario, runThroughLoop } from './harness';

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
});
