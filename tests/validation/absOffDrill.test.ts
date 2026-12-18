/**
 * Drill 3, braking without ABS (issue #39; concept, drill 3), driven on its own scenario: the
 * training area's lane-change lane, 50 km/h, ABS off, a row of cones 35 m past the braking line
 * (src/scenarios/absOffDrill.ts). Not a validation target of spec 11 itself: these tests check that
 * the drill's lesson comes out of the model across a range of driver inputs (W18), and that the
 * score ranks the official technique above the classic mistake.
 *
 * - Locked wheels do not steer: spec 11 V4 (heading change under 3° from the steering input to the
 *   stop), from ICBC Learn to Drive Smart p. 116 and the Canada Safety Council (the wheels are
 *   locked, so steering does nothing). Here with any pedal past the lock and any steering.
 * - Threshold braking keeps steering: ICBC Learn to Drive Smart p. 116 (without ABS, "press down
 *   hard on the brake pedal, but not hard enough to lock the wheels") and p. 123 ("ease off the
 *   brakes and then re-apply them to maintain steering control").
 *
 * The driver holds 50 km/h with the throttle (0.15 holds it on the level snow) and brakes at the
 * braking line, 5 s after the start. The physics runs as in the worker: `driveScenario` (Rapier
 * world, collisions, run rules) for the handling, `runThroughLoop` (the worker loop at 60 fps, its
 * replay record) for the score.
 */

import { describe, expect, it } from 'vitest';
import type { DriverInput, VehicleState } from '../../src/physics/types';
import { radiansToDegrees } from '../../src/physics/units';
import {
  absOffDrillScenario,
  absOffRunReport,
  ABS_OFF_DRILL_ID,
} from '../../src/scenarios/absOffDrill';
import type { RunReport } from '../../src/coach/runReport';
import {
  driveScenario,
  replayRecordOf,
  runThroughLoop,
  steerForSteeringWheelDeg,
  timeline,
  type Phase,
} from './harness';

/** The drill's aid switches: ABS off, TCS and ESC on (`TRAINING_STARTS.drill3`). */
const AIDS = { abs: false, tcs: true, esc: true } as const;
/** Throttle that holds 50 km/h on the level packed snow. */
const CRUISE = 0.15;
/** When the driver brakes, s: the car reaches the braking line about then. */
const BRAKE_AT = 5;
/** Pedal ramp of a quick press, s. */
const PRESS = 0.15;
/** World x of the right lane's centre (the road runs along world -Z; + x is to its right). */
const LANE_X = 1.85;

/** Both front wheels locked (slip ratio past -0.5, as `SCORING_CALIBRATION.wheelLockSlip`). */
const frontLocked = (s: Readonly<VehicleState>) =>
  s.speed > 1 && s.wheels[0].slipRatio <= -0.5 && s.wheels[1].slipRatio <= -0.5;

interface Handling {
  endReason: string | null;
  /** Heading change from the steering input to the end, degrees, + left. */
  headingChangeDeg: number;
  /** Sideways move from the steering input to the end, m, + left. */
  leftShift: number;
  objectsHit: number[];
  /** World x where the car stopped (the right lane is around `LANE_X`). */
  x: number;
}

/** Drives the drill with `phases` after the approach; the steering phase is labelled 'steer'. */
async function handling(after: Phase[]): Promise<Handling> {
  const input = timeline(
    [{ at: 0, set: { throttle: CRUISE } }, { at: BRAKE_AT, set: { throttle: 0 } }, ...after],
    AIDS,
  );
  let at: { heading: number; x: number } | null = null;
  const result = await driveScenario({
    scenario: absOffDrillScenario(),
    input,
    duration: 20,
    onStep: (s) => {
      if (at === null && input.startTime('steer') !== undefined) {
        at = { heading: s.heading, x: s.position.x };
      }
    },
  });
  const end = result.vehicle.state;
  const from = at ?? { heading: end.heading, x: end.position.x };
  return {
    endReason: result.endReason,
    headingChangeDeg: radiansToDegrees(end.heading - from.heading),
    leftShift: from.x - end.position.x,
    objectsHit: result.objectsHit,
    x: end.position.x,
  };
}

const NINETY_DEG = steerForSteeringWheelDeg(90);

describe('drill 3: locked wheels do not steer (V4, W15)', () => {
  // Every pedal past the lock (about 0.35 here), every steering from a nudge to half a turn.
  for (const brake of [0.5, 0.75, 1]) {
    for (const steer of [0.05, NINETY_DEG, 0.3]) {
      it(`brake ${brake}, steering ${steer.toFixed(2)} once the fronts lock: straight on`, async () => {
        const run = await handling([
          { at: BRAKE_AT, set: { brake }, ramp: PRESS },
          { label: 'steer', when: frontLocked, set: { steer }, ramp: 0.2 },
        ]);
        expect(run.endReason).toBe('stopped');
        expect(Math.abs(run.headingChangeDeg)).toBeLessThan(3);
        expect(Math.abs(run.leftShift)).toBeLessThan(0.3);
        // Still in the right lane, short of the cones (35 m past the line; the stop takes 28 m).
        expect(Math.abs(run.x - LANE_X)).toBeLessThan(0.5);
        expect(run.objectsHit).toEqual([]);
      });
    }
  }
});

describe('drill 3: below the lock, or after easing off, the car steers', () => {
  // Threshold braking: pedals from 0.26 to 0.3 keep the fronts rolling at most of their grip.
  // "Turns" is over 10°, more than three times V4's locked bound (3°); V5 asks 15° of an ABS stop,
  // whose pedal is full, against the lighter pedal here.
  for (const brake of [0.26, 0.28, 0.3]) {
    it(`brake ${brake} with 90° of steering: the car turns`, async () => {
      const run = await handling([
        { at: BRAKE_AT, set: { brake }, ramp: PRESS },
        { label: 'steer', at: BRAKE_AT + 0.6, set: { steer: NINETY_DEG }, ramp: 0.2 },
      ]);
      expect(run.endReason).toBe('stopped');
      expect(run.headingChangeDeg).toBeGreaterThan(10);
      expect(run.leftShift).toBeGreaterThan(2);
      expect(run.objectsHit).toEqual([]);
    });
  }

  // Locked, then eased off to a pedal below the lock (ICBC p. 123): steering comes back.
  for (const easeTo of [0.2, 0.25]) {
    it(`locked, eased off to ${easeTo}, then steered: the car turns`, async () => {
      const run = await handling([
        { at: BRAKE_AT, set: { brake: 1 }, ramp: PRESS },
        { when: frontLocked, set: { brake: easeTo }, ramp: 0.2 },
        { label: 'steer', at: BRAKE_AT + 0.8, set: { steer: NINETY_DEG }, ramp: 0.2 },
      ]);
      expect(run.endReason).toBe('stopped');
      expect(run.headingChangeDeg).toBeGreaterThan(10);
      expect(run.leftShift).toBeGreaterThan(2);
    });
  }
});

/** A time-based driver for the worker loop: the approach, then the pedal and steering given. */
function driver(brake: number, steer: number, easeTo: number | null = null) {
  const ramp = (t: number, t0: number, over: number, from: number, to: number) =>
    t <= t0 ? from : t >= t0 + over ? to : from + ((to - from) * (t - t0)) / over;
  return (t: number, out: DriverInput): DriverInput => {
    out.aids.abs = AIDS.abs;
    out.aids.tcs = AIDS.tcs;
    out.aids.esc = AIDS.esc;
    out.handbrake = false;
    out.throttle = t < BRAKE_AT ? CRUISE : 0;
    out.brake = ramp(t, BRAKE_AT, PRESS, 0, brake);
    // A locked pedal eased off 0.6 s after the press (the driver feels the car go straight).
    if (easeTo !== null) out.brake = ramp(t, BRAKE_AT + 0.6, 0.2, out.brake, easeTo);
    out.steer = ramp(t, BRAKE_AT + 0.6, 0.3, 0, steer);
    return out;
  };
}

/** Runs the drill through the worker loop and builds its report from the replay. */
async function report(drive: (t: number, out: DriverInput) => DriverInput): Promise<RunReport> {
  const run = await runThroughLoop({
    scenario: absOffDrillScenario(),
    seconds: 26,
    fps: 60,
    driver: drive,
  });
  const record = replayRecordOf(run.messages);
  expect(record.header.scenarioId).toBe(ABS_OFF_DRILL_ID);
  const built = absOffRunReport(record);
  if (!built.ok) throw new Error(built.message);
  return built.report;
}

function print(name: string, r: RunReport): void {
  const s = r.score;
  const parts = s?.components.map((c) => `${c.id} ${c.points.toFixed(1)}/${c.weight}`);
  const checks = s?.techniqueChecks.map((c) => `${c.id} ${c.score.toFixed(2)}`);
  process.stdout.write(
    `drill 3, ${name}: ${r.result.outcome}, ${s?.total.toFixed(1)}\n  ${parts?.join(', ')}\n  ${checks?.join(', ')}\n`,
  );
}

const total = (r: RunReport) => r.score?.total ?? NaN;
const keys = (r: RunReport) => r.feedback.map((f) => f.key);

describe('drill 3: the score ranks threshold braking above a locked stop', () => {
  it('threshold braking and steering outscores the brake stamped down, at every pedal', async () => {
    const threshold: RunReport[] = [];
    for (const brake of [0.26, 0.28, 0.3]) {
      const r = await report(driver(brake, 0.05));
      print(`threshold ${brake}`, r);
      threshold.push(r);
    }
    const locked: RunReport[] = [];
    for (const [brake, steer] of [
      [0.6, 0.05],
      [1, 0.05],
      [1, NINETY_DEG],
    ] as const) {
      const r = await report(driver(brake, steer));
      print(`locked ${brake}, steer ${steer.toFixed(2)}`, r);
      locked.push(r);
    }
    const worstThreshold = Math.min(...threshold.map(total));
    const bestLocked = Math.max(...locked.map(total));
    expect(worstThreshold).toBeGreaterThan(bestLocked + 20);

    for (const r of threshold) {
      expect(r.result.outcome).toBe('completed');
      expect(
        r.score?.techniqueChecks.find((c) => c.id === 'progressiveBraking')?.score,
      ).toBeGreaterThan(0.8);
      expect(keys(r)).not.toContain('checks.releaseLockedBrakesToSteer');
    }
    for (const r of locked) {
      // The car stops short of the cones: the outcome alone does not tell the two apart, the
      // technique does (W12).
      expect(r.result.outcome).toBe('completed');
      expect(r.score?.techniqueChecks.every((c) => c.score < 0.1)).toBe(true);
      expect(keys(r)).toContain('checks.releaseLockedBrakesToSteer');
      expect(keys(r)).toContain('checks.progressiveBraking');
    }
  }, 120_000);

  it('easing off a locked brake earns back most of the technique marks', async () => {
    const eased = await report(driver(1, 0.05, 0.25));
    const held = await report(driver(1, 0.05));
    print('locked then eased off to 0.25', eased);
    const release = eased.score?.techniqueChecks.find((c) => c.id === 'releaseLockedBrakesToSteer');
    expect(release?.score).toBeGreaterThan(0.9);
    expect(total(eased)).toBeGreaterThan(total(held) + 20);
  }, 60_000);

  it('hitting the cones fails the run: a light pedal without steering', async () => {
    const r = await report(driver(0.2, 0));
    print('light pedal, no steering', r);
    expect(r.result.reason).toBe('collision');
    expect(r.result.outcome).toBe('failed');
    expect(keys(r)).toContain('components.failed');
  }, 60_000);
});
