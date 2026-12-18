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
import { drillRunReport, type DrillRunReport } from '../../src/coach/drillReport';
import { COACH_EVENT_THRESHOLDS } from '../../src/coach/events';
import type { ReplayRecord } from '../../src/coach/replay';
import { SCORING_CALIBRATION } from '../../src/coach/score';
import type { DriverInput, VehicleState } from '../../src/physics/types';
import { radiansToDegrees } from '../../src/physics/units';
import {
  absOffDrillScenario,
  ABS_OFF_DRILL_ID,
  ABS_OFF_SCORE_OPTIONS,
} from '../../src/scenarios/absOffDrill';
import { DRILLS, type DrillEntry } from '../../src/scenarios/drills';
import {
  driveScenario,
  type KeyChange,
  replayRecordOf,
  runKeysThroughLoop,
  runThroughLoop,
  steerForSteeringWheelDeg,
  timeline,
  type Phase,
} from './harness';

/** The registered drill, as the app reports its runs. */
const DRILL = DRILLS.get(ABS_OFF_DRILL_ID) as DrillEntry;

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
/**
 * How long a driver who steers into the free left lane holds a quarter turn before straightening,
 * s: long enough to change lanes, short of the left snowbank (a wheel on it fails the run).
 */
const STEER_HOLD = 0.7;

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
  // Threshold braking: pedals from 0.26 to 0.3 keep the fronts rolling at most of their grip. The
  // driver steers a quarter turn toward the free left lane for `STEER_HOLD`, then straightens (a
  // wheel held at a quarter turn to the stop reaches the left snowbank, which fails the run).
  // "Turns" is a heading change over 6°, twice V4's locked bound (3°), and a move of over 1.5 m
  // toward the left lane, five times the locked bound below (0.3 m).
  for (const brake of [0.26, 0.28, 0.3]) {
    it(`brake ${brake} with 90° of steering: the car turns`, async () => {
      const steerAt = BRAKE_AT + 0.6;
      const run = await handling([
        { at: BRAKE_AT, set: { brake }, ramp: PRESS },
        { label: 'steer', at: steerAt, set: { steer: NINETY_DEG }, ramp: 0.2 },
        { at: steerAt + STEER_HOLD, set: { steer: 0 }, ramp: 0.3 },
      ]);
      expect(run.endReason).toBe('stopped');
      expect(run.headingChangeDeg).toBeGreaterThan(6);
      expect(run.leftShift).toBeGreaterThan(1.5);
      expect(run.objectsHit).toEqual([]);
    });
  }

  // Locked, then eased off to a pedal below the lock (ICBC p. 123): steering comes back.
  for (const easeTo of [0.2, 0.25]) {
    it(`locked, eased off to ${easeTo}, then steered: the car turns`, async () => {
      const steerAt = BRAKE_AT + 0.8;
      const run = await handling([
        { at: BRAKE_AT, set: { brake: 1 }, ramp: PRESS },
        { when: frontLocked, set: { brake: easeTo }, ramp: 0.2 },
        { label: 'steer', at: steerAt, set: { steer: NINETY_DEG }, ramp: 0.2 },
        { at: steerAt + STEER_HOLD, set: { steer: 0 }, ramp: 0.3 },
      ]);
      expect(run.endReason).toBe('stopped');
      expect(run.headingChangeDeg).toBeGreaterThan(6);
      expect(run.leftShift).toBeGreaterThan(1.5);
    });
  }
});

/**
 * A time-based driver for the worker loop: the approach, then the pedal and steering given, the
 * steering straightened after `steerHold` s.
 */
function driver(
  brake: number,
  steer: number,
  easeTo: number | null = null,
  late = 0,
  steerHold = Infinity,
) {
  const brakeAt = BRAKE_AT + late;
  const ramp = (t: number, t0: number, over: number, from: number, to: number) =>
    t <= t0 ? from : t >= t0 + over ? to : from + ((to - from) * (t - t0)) / over;
  return (t: number, out: DriverInput): DriverInput => {
    out.aids.abs = AIDS.abs;
    out.aids.tcs = AIDS.tcs;
    out.aids.esc = AIDS.esc;
    out.handbrake = false;
    out.throttle = t < brakeAt ? CRUISE : 0;
    out.brake = ramp(t, brakeAt, PRESS, 0, brake);
    // A locked pedal eased off 0.6 s after the press (the driver feels the car go straight).
    if (easeTo !== null) out.brake = ramp(t, brakeAt + 0.6, 0.2, out.brake, easeTo);
    out.steer = ramp(t, brakeAt + 0.6, 0.3, 0, steer);
    // Straightened after `steerHold` (a lane change), or held to the stop.
    out.steer = ramp(t, brakeAt + 0.6 + steerHold, 0.3, out.steer, 0);
    return out;
  };
}

/** The report of a run of the registered drill, as the app builds it (`drillRunReport`). */
function reportOf(record: ReplayRecord, drill: DrillEntry = DRILL): DrillRunReport {
  expect(record.header.scenarioId).toBe(ABS_OFF_DRILL_ID);
  const built = drillRunReport(drill, record);
  if (!built.ok) throw new Error(built.message);
  return built.report;
}

/** A run's report, with the replay record it was built from. */
type RunReport = DrillRunReport & { record: ReplayRecord };

/** Runs the drill through the worker loop and builds its report from the replay. */
async function report(drive: (t: number, out: DriverInput) => DriverInput): Promise<RunReport> {
  const run = await runThroughLoop({
    scenario: absOffDrillScenario(),
    seconds: 26,
    fps: 60,
    driver: drive,
  });
  const record = replayRecordOf(run.messages);
  return { ...reportOf(record), record };
}

function print(name: string, r: DrillRunReport): void {
  const s = r.score;
  const parts = s.components.map((c) => `${c.id} ${c.points.toFixed(1)}/${c.weight}`);
  const checks = s.techniqueChecks.map((c) => `${c.id} ${c.score.toFixed(2)}`);
  process.stdout.write(
    `drill 3, ${name}: ${r.result.outcome}, ${s.total.toFixed(1)}\n  ${parts.join(', ')}\n  ${checks.join(', ')}\n`,
  );
}

const total = (r: DrillRunReport) => r.score.total;
const keys = (r: DrillRunReport) => r.feedback.map((f) => f.key);
const check = (r: DrillRunReport, id: string) =>
  r.score.techniqueChecks.find((c) => c.id === id)?.score;
/**
 * Share of the braking time with every wheel rolling but the front friction use under the drill's
 * threshold, as `ScoreOptions.failedTotalCapLightBrakingAbove` reads it (src/coach/score.ts).
 */
function lightBrakingShare(r: RunReport): number | null {
  const use = ABS_OFF_SCORE_OPTIONS.calibration?.thresholdBrakingUse as number;
  const { brakeReleased, minSpeed } = COACH_EVENT_THRESHOLDS;
  let n = 0;
  let light = 0;
  for (const s of r.record.snapshots) {
    if (s.step === 0 || !(s.input.brake > brakeReleased && s.speed >= minSpeed)) continue;
    n++;
    const locked = s.wheels.some(
      (w) => w.inContact && w.slipRatio <= -SCORING_CALIBRATION.wheelLockSlip,
    );
    if (!locked && s.frontFrictionUse < use) light++;
  }
  return n === 0 ? null : light / n;
}
const component = (r: DrillRunReport, id: string) =>
  r.score.components.find((c) => c.id === id)?.fraction;

describe('drill 3: the score ranks threshold braking above a locked stop', () => {
  it('every completed threshold stop outscores every locked stop and every failed run', async () => {
    // The official technique: a pedal that keeps the fronts rolling near their peak, steering a
    // nudge or a quarter turn into the free left lane and straightening, and a locked brake eased
    // off (ICBC LTDS p. 116 and p. 123).
    const correct: DrillRunReport[] = [];
    for (const [brake, steer, easeTo] of [
      [0.26, 0.05, null],
      [0.28, 0.05, null],
      [0.3, 0.05, null],
      [0.26, NINETY_DEG, null],
      [0.28, NINETY_DEG, null],
      [1, 0.05, 0.25],
    ] as const) {
      const hold = steer === NINETY_DEG ? STEER_HOLD : Infinity;
      const r = await report(driver(brake, steer, easeTo, 0, hold));
      print(
        `correct ${brake}${easeTo === null ? '' : ` eased to ${easeTo}`}, steer ${steer.toFixed(2)}`,
        r,
      );
      correct.push(r);
    }
    // The classic mistake: the brake stamped down and held, with or without steering (W18: a
    // range of pedals and steering, the steering-free stamp and hold included).
    const locked: DrillRunReport[] = [];
    for (const [brake, steer] of [
      [0.6, 0],
      [0.6, 0.05],
      [1, 0],
      [1, 0.05],
      [1, NINETY_DEG],
    ] as const) {
      const r = await report(driver(brake, steer));
      print(`locked ${brake}, steer ${steer.toFixed(2)}`, r);
      locked.push(r);
    }
    // Runs that hit the cones: a light pedal that never uses the tires' grip, and no braking.
    const failed: DrillRunReport[] = [];
    for (const brake of [0, 0.15, 0.2, 0.24]) {
      const r = await report(driver(brake, 0));
      print(`light ${brake}, no steering`, r);
      failed.push(r);
    }

    for (const r of correct) {
      expect(r.result.outcome).toBe('completed');
      expect(check(r, 'releaseLockedBrakesToSteer')).toBeGreaterThan(0.9);
    }
    for (const r of correct.slice(0, 5)) {
      expect(check(r, 'progressiveBraking')).toBeGreaterThan(0.8);
      expect(keys(r)).not.toContain('checks.releaseLockedBrakesToSteer');
    }
    for (const r of locked) {
      // The car stops short of the cones: the outcome alone does not tell the two apart, the
      // technique does (W12).
      expect(r.result.outcome).toBe('completed');
      expect(r.score.techniqueChecks.every((c) => c.score < 0.1)).toBe(true);
      expect(keys(r)).toContain('checks.releaseLockedBrakesToSteer');
      expect(keys(r)).toContain('checks.progressiveBraking');
    }
    for (const r of failed) {
      expect(r.result.reason).toBe('collision');
      expect(r.result.outcome).toBe('failed');
      expect(keys(r)).toContain('components.failed');
      // A light pedal, or none, is not the technique: the cap applies.
      expect(r.score.failedTotalCap?.cap).toBe(ABS_OFF_SCORE_OPTIONS.failedTotalCap);
      expect(total(r)).toBeLessThanOrEqual(ABS_OFF_SCORE_OPTIONS.failedTotalCap as number);
    }
    const worstCorrect = Math.min(...correct.map(total));
    const bestLocked = Math.max(...locked.map(total));
    const bestFailed = Math.max(...failed.map(total));
    expect(worstCorrect).toBeGreaterThan(bestLocked + 10);
    expect(worstCorrect).toBeGreaterThan(bestFailed + 10);
    // A failed run stays under every completed locked stop.
    expect(bestFailed).toBeLessThan(Math.min(...locked.map(total)));
  }, 240_000);

  it('braking late, threshold braking or easing off ranks above a stamp and hold whatever the outcome', async () => {
    // The same late start for all (0.3 s and 0.5 s after the line, 4 m and 7 m at 50 km/h): the
    // threshold stop, or a locked brake eased off to just below the lock (ICBC LTDS p. 123), may
    // clip the cones where the locked stop, a little shorter on packed snow, does not. The
    // failed-run cap only applies to a run that braked lightly (owner-review R40), so the official
    // technique still ranks first (W12).
    const lightAbove = ABS_OFF_SCORE_OPTIONS.failedTotalCapLightBrakingAbove as number;
    for (const late of [0.3, 0.5]) {
      const correct: [string, RunReport][] = [];
      for (const [brake, steer, easeTo] of [
        [0.28, 0.05, null],
        [1, 0, 0.25],
        [1, 0.05, 0.25],
      ] as const) {
        const name = `late ${late} s, ${easeTo === null ? 'threshold' : 'locked, eased off to'} ${easeTo ?? brake}, steer ${steer.toFixed(2)}`;
        const r = await report(driver(brake, steer, easeTo, late));
        print(name, r);
        // Not light braking: the cap leaves its total alone, whatever the outcome.
        expect(lightBrakingShare(r), name).toBeLessThan(lightAbove);
        expect(r.score.failedTotalCap, name).toBeNull();
        correct.push([name, r]);
      }
      for (const steer of [0, 0.05]) {
        const stamped = await report(driver(1, steer, null, late));
        print(`late ${late} s, stamp and hold, steer ${steer.toFixed(2)}`, stamped);
        for (const [name, r] of correct) {
          expect(total(r), `${name} against stamp and hold, steer ${steer}`).toBeGreaterThan(
            total(stamped) + 10,
          );
        }
        // A stamp and hold is not light braking either: its own failed total stands, and stays
        // under its completed one.
        expect(stamped.score.failedTotalCap).toBeNull();
      }
    }
  }, 300_000);

  it('a pedal of 0.3 with a quarter turn of steering is past the threshold: the fronts lock', async () => {
    // Combined slip (spec 4.3): steering takes some of the fronts' grip, so a pedal that keeps
    // them rolling straight locks them with 90° of steering. The window that scores well is a
    // front friction use of 0.8 to about 0.95 (owner-review R40).
    const straight = await report(driver(0.3, 0.05));
    const turned = await report(driver(0.3, NINETY_DEG));
    print('threshold 0.3, steer 90°', turned);
    expect(turned.result.outcome).toBe('completed');
    expect(check(turned, 'progressiveBraking')).toBeLessThan(
      (check(straight, 'progressiveBraking') ?? 0) - 0.2,
    );
    expect(total(turned)).toBeLessThan(total(straight));
  }, 120_000);
});

describe('drill 3: threshold braking by pulsing a key is not a smoothness fault', () => {
  // On the keyboard the brake ramps to full in 0.5 s and the fronts lock past about 0.35, so a
  // keyboard driver brakes at the threshold by pulsing the key (ICBC LTDS p. 116: "Quickly release
  // the brake and press hard again"), from about the braking line until the car stops: here two
  // and a half pulses a second (0.25 s on, 0.15 s off), and two a second (0.2 s on, 0.3 s off),
  // the slowest stop of the two.
  const pulses = (fromMs: number, onMs: number, periodMs: number): KeyChange[] => {
    const keys: KeyChange[] = [];
    for (let t = fromMs; t < 15_000; t += periodMs) {
      keys.push({ atMs: t, action: 'brake', down: true });
      keys.push({ atMs: t + onMs, action: 'brake', down: false });
    }
    return keys;
  };

  for (const [fromMs, onMs, periodMs] of [
    [4500, 250, 400],
    [4000, 200, 500],
  ] as const) {
    it(`${onMs} ms on every ${periodMs} ms: the drill allows it, the default allowance would not`, async () => {
      const run = await runKeysThroughLoop({
        scenario: absOffDrillScenario(),
        seconds: 20,
        fps: 60,
        keys: pulses(fromMs, onMs, periodMs),
        delivery: 'events',
      });
      const record = replayRecordOf(run.messages);
      const drill = reportOf(record);
      const strict = reportOf(record, {
        ...DRILL,
        scoreOptions: {
          ...ABS_OFF_SCORE_OPTIONS,
          calibration: {
            ...ABS_OFF_SCORE_OPTIONS.calibration,
            pedalCycleAllowance: SCORING_CALIBRATION.pedalCycleAllowance,
          },
        },
      });
      print(`keyboard pulses ${onMs}/${periodMs} ms`, drill);
      expect(drill.result.outcome).toBe('completed');
      expect(component(drill, 'smoothness')).toBe(1);
      expect(component(strict, 'smoothness')).toBeLessThan(0.5);
      expect(keys(drill)).not.toContain('components.smoothness');
    }, 120_000);
  }
});
