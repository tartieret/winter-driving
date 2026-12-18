/**
 * Determinism and frame-rate independence (docs/spec.md, section 11, V11 and V13; Product Rule 4:
 * "Frame rate never changes handling. Physics runs in a Web Worker at a fixed step, deterministic
 * for the same inputs").
 *
 * The drive is `scriptedDrive` (./harness/workerRun.ts): continuous steering and pedals with all
 * three aids at work (TCS pulling away on snow, ESC in a lane change, ABS in a full stop), a left
 * and a right curve, a grade and a surface change. V11 runs it on the model alone and through the
 * worker loop with its recorder; V13 runs it through the loop with the input sent at 30 and at
 * 144 fps.
 */

import { beforeAll, describe, expect, it } from 'vitest';
import { inputAtStep, quantiseInput } from '../../src/coach/replay';
import { createDriverAids } from '../../src/physics/aids/driverAids';
import type { DriverInput, Vec3, VehicleState } from '../../src/physics/types';
import { stepVehicle, VEHICLE_STEP } from '../../src/physics/vehicle';
import { SEDAN } from '../../src/physics/vehicles/sedan';
import { placeVehicle } from '../../src/worker/placement';
import { isSnapshotStep } from '../../src/worker/recorder';
import { encodeVehicleState } from '../../src/worker/stateCodec';
import { createRapierWorld, loadRapier } from '../../src/worker/world/rapierWorld';
import {
  driveInput,
  drivePadScenario,
  maxPositionDeviation,
  replayRecordOf,
  runThroughLoop,
  scriptedDrive,
} from './harness';

/** An irregular worker timer: 4 ms with jitter and a frame-long stall now and then (ms). */
const IRREGULAR_TICKS = [4, 4, 5, 3, 4, 17, 4, 4, 2, 6, 33, 4] as const;

describe('V11: the same 60 s scripted run twice gives a bit-identical final state', () => {
  // Source: docs/spec.md, section 11, V11 ("Bit-identical final state"); Product Rule 4.
  it('on the model and the Rapier ground without the loop, with ABS, TCS and ESC at work', async () => {
    const first = await directRun(60, (ms) => ms);
    const second = await directRun(60, (ms) => ms);
    process.stdout.write(
      `V11 model: 60 s, steps with ABS active ${first.active.abs}, TCS ${first.active.tcs}, ` +
        `ESC ${first.active.esc}; final position (${first.final.position.x.toFixed(3)}, ` +
        `${first.final.position.z.toFixed(3)}) m\n`,
    );
    // The run exercises every aid, so their state is part of what must repeat.
    for (const n of Object.values(first.active)) expect(n).toBeGreaterThan(100);
    // Every slot of the state (pose, velocities, wheels, aids, drivetrain), byte for byte.
    expect(new Uint8Array(encodeVehicleState(second.final))).toEqual(
      new Uint8Array(encodeVehicleState(first.final)),
    );
  }, 60_000);

  it('through the worker loop: the same replay twice, and the replay re-simulates bit for bit', async () => {
    const scenario = drivePadScenario();
    scenario.run.timeLimit = 60;
    const run = () =>
      runThroughLoop({ scenario, seconds: 61, fps: 60, tickRhythm: IRREGULAR_TICKS });
    const first = await run();
    const second = await run();
    const end = first.messages.find((m) => m.type === 'runEnd');
    expect(end).toMatchObject({ reason: 'timeLimit', step: 60_000 });
    const records = [first, second].map((r) => {
      const m = r.messages.find((x) => x.type === 'replay');
      return new Uint8Array(m?.type === 'replay' ? m.record : new ArrayBuffer(0));
    });
    expect(records[0]?.length).toBeGreaterThan(0);
    expect(records[1]).toEqual(records[0]);
    expect(new Uint8Array(second.lastState)).toEqual(new Uint8Array(first.lastState));

    // Re-simulate from the recorded inputs, as the replay viewer will (W6), and compare every
    // recorded snapshot (8-byte precision) with the re-simulated state.
    const record = replayRecordOf(first.messages);
    await loadRapier();
    const world = await createRapierWorld(scenario);
    const vehicle = placeVehicle(
      SEDAN,
      scenario.start,
      world.geometries,
      world.ground,
      createDriverAids(SEDAN),
    );
    world.collisions.reset(vehicle);
    const bySteps = new Map(record.snapshots.map((s) => [s.step, s]));
    let compared = 0;
    let mismatches = 0;
    for (let k = 1; k <= record.end.step; k++) {
      stepVehicle(
        vehicle,
        inputAtStep(record.inputs, k) as DriverInput,
        VEHICLE_STEP,
        world.ground,
      );
      world.collisions.resolve(vehicle, () => undefined);
      const recorded = bySteps.get(k);
      if (!recorded) continue;
      compared++;
      const a = new Uint8Array(encodeVehicleState(vehicle.state));
      const b = new Uint8Array(encodeVehicleState(recorded));
      if (a.some((byte, i) => byte !== b[i])) mismatches++;
    }
    const final = new Uint8Array(encodeVehicleState(vehicle.state));
    world.free();
    process.stdout.write(
      `V11 worker: replay ${records[0]?.length} bytes, ${record.inputs.length} input runs, ` +
        `${compared} snapshots re-simulated, ${mismatches} differ\n`,
    );
    expect(compared).toBe(record.snapshots.length - 1);
    expect(mismatches).toBe(0);
    expect(final).toEqual(new Uint8Array(first.lastState));
  }, 60_000);
});

interface DirectRun {
  /** Positions of the centre of gravity at the snapshot steps and the last step, by step. */
  positions: Map<number, Vec3>;
  /** The state after the last step. */
  final: VehicleState;
  /** Steps in which each aid was active. */
  active: { abs: number; tcs: number; esc: number };
}

/**
 * The model on the drive pad's Rapier world, stepped without the loop, with the scripted drive
 * sampled for step k at `sampleAtMs` of the step's start time ((k - 1) ms), quantised as the loop
 * records it, and the body's collisions resolved after each step as the loop does.
 */
async function directRun(
  seconds: number,
  sampleAtMs: (stepStartMs: number) => number,
): Promise<DirectRun> {
  const scenario = drivePadScenario();
  await loadRapier();
  const world = await createRapierWorld(scenario);
  const vehicle = placeVehicle(
    SEDAN,
    scenario.start,
    world.geometries,
    world.ground,
    createDriverAids(SEDAN),
  );
  world.collisions.reset(vehicle);
  const raw = driveInput();
  const positions = new Map<number, Vec3>();
  const active = { abs: 0, tcs: 0, esc: 0 };
  const steps = Math.round(seconds / VEHICLE_STEP);
  let lastSample = Number.NaN;
  let applied = quantiseInput(scriptedDrive(0, raw));
  for (let k = 1; k <= steps; k++) {
    const sampleMs = Math.max(0, sampleAtMs(k - 1));
    if (sampleMs !== lastSample) {
      lastSample = sampleMs;
      applied = quantiseInput(scriptedDrive(sampleMs / 1000, raw));
    }
    const state = stepVehicle(vehicle, applied, VEHICLE_STEP, world.ground);
    world.collisions.resolve(vehicle, () => undefined);
    if (state.aids.abs.active) active.abs++;
    if (state.aids.tcs.active) active.tcs++;
    if (state.aids.esc.active) active.esc++;
    if (isSnapshotStep(k) || k === steps) positions.set(k, { ...state.position });
  }
  world.free();
  return { positions, final: vehicle.state, active };
}

/** Sample and hold at `fps`: the time of the latest frame at or before `ms` (frames from 0). */
const frameSample =
  (fps: number) =>
  (ms: number): number => {
    const frameMs = 1000 / fps;
    // A frame at exactly the step's start counts (rounding of k · 1000 / fps).
    return Math.floor(ms / frameMs + 1e-9) * frameMs;
  };

describe('V13: the same 30 s run with inputs at 30 fps and at 144 fps', () => {
  // Source: docs/spec.md, section 11, V13 ("Same trajectory within 1 cm (only input timing
  // differs)"); Product Rule 4. The driver's input is continuous (`scriptedDrive`), sampled at each
  // frame and sent through the loop's `input` message; the worker timer ticks every 4 ms. The
  // target is missed by design of the input path, not of the physics: see docs/owner-review.md,
  // R22. `it.fails` keeps the target as written and turns red once it is met, so the test is then
  // switched back to `it`.
  const SECONDS = 30;
  const TOLERANCE = 0.01;

  /** The two runs of the target, through the loop with a regular 4 ms timer. */
  let gap: ReturnType<typeof maxPositionDeviation>;
  beforeAll(async () => {
    const at30 = await runThroughLoop({ scenario: drivePadScenario(), seconds: SECONDS, fps: 30 });
    const at144 = await runThroughLoop({
      scenario: drivePadScenario(),
      seconds: SECONDS,
      fps: 144,
    });
    gap = maxPositionDeviation(at30.positions, at144.positions);
    process.stdout.write(
      `V13: 30 vs 144 fps through the loop, largest gap ${(gap.max * 100).toFixed(1)} cm at ` +
        `${(gap.atStep / 1000).toFixed(2)} s (target 1 cm)\n`,
    );
  }, 120_000);

  it('runs the whole drive at both frame rates', () => {
    // 30 s of snapshots at 60 Hz, compared step for step.
    expect(gap.compared).toBe(1800);
    expect(Number.isFinite(gap.max)).toBe(true);
  });

  it.fails('V13 as specified: 30 fps and 144 fps give the same trajectory within 1 cm', () => {
    expect(gap.max).toBeLessThan(TOLERANCE);
  });

  it('splits the gap: frame-rate sampling of the input, and the timer batching steps', async () => {
    const exact30 = await directRun(SECONDS, frameSample(30));
    const exact144 = await directRun(SECONDS, frameSample(144));
    const continuous = await directRun(SECONDS, (ms) => ms);
    const lateByOneMs = await directRun(SECONDS, (ms) => ms - 1);
    const sampling = maxPositionDeviation(exact30.positions, exact144.positions).max;
    const oneMs = maxPositionDeviation(continuous.positions, lateByOneMs.positions).max;
    const lines = [
      `V13 split: sample and hold at 30 vs 144 fps, applied exactly at each frame: ` +
        `${(sampling * 100).toFixed(1)} cm`,
      `V13 split: the same input 1 ms later (1 kHz sampling): ${(oneMs * 100).toFixed(1)} cm`,
    ];
    for (const [fps, exact] of [
      [30, exact30],
      [144, exact144],
    ] as const) {
      const regular = await runThroughLoop({ scenario: drivePadScenario(), seconds: SECONDS, fps });
      const irregular = await runThroughLoop({
        scenario: drivePadScenario(),
        seconds: SECONDS,
        fps,
        tickRhythm: IRREGULAR_TICKS,
      });
      const r = maxPositionDeviation(regular.positions, exact.positions);
      const i = maxPositionDeviation(irregular.positions, exact.positions);
      lines.push(
        `V13 split: ${fps} fps through the loop vs applied exactly at each frame: ` +
          `${(r.max * 100).toFixed(1)} cm with a 4 ms timer, ${(i.max * 100).toFixed(1)} cm ` +
          `with an irregular timer (stalls up to 33 ms)`,
      );
      expect(r.compared).toBeGreaterThan(1700);
    }
    process.stdout.write(`${lines.join('\n')}\n`);
    // Input timing alone moves the path: a 1 ms shift already exceeds 1 cm over this drive, so
    // V13's 1 cm needs both frame rates to put every input change on the same millisecond.
    expect(oneMs).toBeGreaterThan(TOLERANCE);
    expect(sampling).toBeGreaterThan(oneMs);
  }, 180_000);
});
