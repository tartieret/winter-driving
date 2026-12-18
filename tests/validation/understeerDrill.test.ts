/**
 * Drill 5, too fast into a curve (issue #41; src/scenarios/drill5Understeer.ts), driven through
 * the training area's Rapier world and run rules as the worker drives it, recorded as the worker
 * records it and judged from the encoded record alone as the app judges it
 * (./harness/drillRun.ts, `drillRunReport`). Not a validation target of spec 11: these tests check
 * that the drill teaches what the official technique asks and that the physics, not the drill,
 * produces the skid.
 *
 * - **Correct technique** (Manitoba Public Insurance, skid control: "Take your foot off the
 *   accelerator or the brake", "Look and steer in the direction you would like to go"; concept,
 *   drill 5: do not add more steering): the scripted driver holds the start speed into the curve,
 *   feels the front slide, then lifts off and steers toward the road without winding on more lock;
 *   once the grip is back it drives on at 50 km/h. It completes the drill and scores clearly
 *   higher than the classic wrong technique, keeping the throttle and winding on more lock, and
 *   higher than lifting off but winding on more lock (issue #41: "adding lock during the skid
 *   scores down"). A driver who keeps the throttle does not hold the curve: a wheel reaches the
 *   snowbank, which fails the run (owner-review R42).
 * - **The skid comes from entry speed alone** (W18; issue #41): the same driver, holding the
 *   speed through the curve with the same steering law, gets no front skid from 55 to 65 km/h
 *   and a front skid, front axle first, from 70 to 80 km/h (V6: packed snow holds 0.30 to
 *   0.40 g, 62 to 71 km/h on the 100 m radius; V7: the front saturates first). The correct
 *   technique outscores the wrong one for reaction times from 0.3 to 1.2 s.
 * - **The drill only sets the scene:** with no input the car runs straight off at the curve; the
 *   drill never steers, brakes or slows the car (Product Rule 1).
 */

import { describe, expect, it } from 'vitest';
import { DRILL_FAILED_TOTAL_CAP } from '../../src/coach/score';
import type { DriverInput, VehicleState } from '../../src/physics/types';
import { DRILLS, SINGLE_PART_ID, type DrillEntry } from '../../src/scenarios/drills';
import {
  UNDERSTEER_CALIBRATION,
  UNDERSTEER_FINISH_MARKER,
  UNDERSTEER_ID,
} from '../../src/scenarios/drill5Understeer';
import { SEDAN } from '../../src/physics/vehicles/sedan';
import { buildRoadGeometry, sampleRoad, stationAt } from '../../src/scenarios/geometry';
import { TRAINING_STATIONS } from '../../src/scenarios/trainingArea';
import type { Scenario } from '../../src/scenarios/types';
import {
  type InputSource,
  pathDriver,
  RoadPath,
  runRecordedDrill,
  timeline,
  type RecordedDrillRun,
} from './harness';
import { WRITE_REFERENCE_TRACES, writeReferenceTrace } from './harness/referenceTrace';

const drill = DRILLS.get(UNDERSTEER_ID) as DrillEntry;
const scenario = drill.scenario;
const geometry = buildRoadGeometry(scenario.roads[0] as Scenario['roads'][number]);

/** Front axle friction use at which the scripted driver feels the front start to slide. */
const FEEL_FRICTION_USE = 0.95;
/**
 * Reaction time of the scripted driver after it feels the slide, s: an alert driver who expects
 * the event (Green 2000, about 0.75 s; the scoring's `reactionFull`, owner-review R30).
 */
const REACTION = 0.75;
/** Friction use under which both axles must stay, for `GRIP_BACK_TIME` s, for the grip to be back. */
const GRIP_BACK_FRICTION_USE = 0.85;
const GRIP_BACK_TIME = 0.5;
/** Speed the correct driver drives on at once the grip is back, m/s. */
const DRIVE_ON_SPEED = 50 / 3.6;

/** How the scripted driver reacts to the front slide. */
interface Reaction {
  /** Take the foot off the accelerator (and the brake). */
  lift: boolean;
  /** Add no lock: the steering never goes further left than where it was when the slide was felt. */
  noAddedLock: boolean;
  /** Reaction time from feeling the slide to lifting off, s. */
  delay: number;
}

const CORRECT: Reaction = { lift: true, noAddedLock: true, delay: REACTION };
/** The classic mistake: keep the throttle, steer harder toward the curve. */
const WRONG: Reaction = { lift: false, noAddedLock: false, delay: REACTION };
/** Lifts off, but steers harder toward the curve. */
const LIFT_ADD_LOCK: Reaction = { lift: true, noAddedLock: false, delay: REACTION };
/** Keeps the throttle, adds no lock. */
const KEEP_THROTTLE: Reaction = { lift: false, noAddedLock: true, delay: REACTION };
/** Never reacts: holds the speed and follows the road through the curve. */
const NO_REACTION: Reaction = { lift: false, noAddedLock: false, delay: Infinity };

/**
 * TEST DRIVER, NEVER SHIPPED: a closed-loop driver who follows the centreline at `speed` (the app
 * never steers for the driver, Product Rule 2), and reacts to the front slide it feels (front axle
 * friction use, as a driver feels the steering go light) as `reaction` says. A driver that lifted
 * off drives on gently at `DRIVE_ON_SPEED` once both axles have grip again.
 */
function driver(reaction: Reaction, speed = scenario.start.speed): InputSource {
  const path = new RoadPath(geometry, 0);
  const follower = pathDriver({
    path,
    base: timeline([], scenario.start.aids),
    speed: () => speed,
  });
  let feltAt: number | null = null;
  let lockLimit: number | null = null;
  let gripSince: number | null = null;
  let drivingOn = false;
  return {
    reset() {
      follower.reset();
      feltAt = null;
      lockLimit = null;
      gripSince = null;
      drivingOn = false;
    },
    sample(state: Readonly<VehicleState>, out: DriverInput) {
      follower.sample(state, out);
      if (drivingOn) {
        out.throttle = Math.min(0.4, Math.max(0, 0.3 * (DRIVE_ON_SPEED - state.velocity.x)));
        out.brake = 0;
        return;
      }
      const inCurve = path.station > TRAINING_STATIONS.curve1Start;
      if (feltAt === null && inCurve && state.frontFrictionUse >= FEEL_FRICTION_USE) {
        feltAt = state.time;
      }
      if (feltAt === null) return;
      // A driver who adds no lock holds the wheel from the moment the front goes light; the
      // reaction time is the time to take the foot off.
      lockLimit ??= out.steer;
      if (reaction.noAddedLock) out.steer = Math.min(out.steer, lockLimit);
      if (!reaction.lift || state.time < feltAt + reaction.delay) return;
      out.throttle = 0;
      out.brake = 0;
      const grip =
        state.frontFrictionUse < GRIP_BACK_FRICTION_USE &&
        state.rearFrictionUse < GRIP_BACK_FRICTION_USE;
      gripSince = grip ? (gripSince ?? state.time) : null;
      if (gripSince !== null && state.time - gripSince >= GRIP_BACK_TIME) drivingOn = true;
    },
  };
}

/** The drill with another start speed, m/s (the same driver, geometry and rules). */
function atSpeed(speed: number): DrillEntry {
  const changed = structuredClone(scenario) as Scenario;
  changed.start.speed = speed;
  return { ...drill, scenario: changed };
}

/** Plan offsets of the wheel centres from the centre of gravity (x forward, y left), m. */
const WHEELS = (() => {
  const a = SEDAN.wheelbase * (1 - SEDAN.frontLoadShare);
  const b = SEDAN.wheelbase * SEDAN.frontLoadShare;
  return [
    { x: a, y: SEDAN.trackFront / 2 },
    { x: a, y: -SEDAN.trackFront / 2 },
    { x: -b, y: SEDAN.trackRear / 2 },
    { x: -b, y: -SEDAN.trackRear / 2 },
  ];
})();

/**
 * Furthest any wheel centre went past the paved edge during the run, m (negative: it stayed on the
 * paving), measured as the run rules measure it (src/worker/runRules.ts), but with the road
 * located at each wheel.
 */
function wheelPastEdge(run: RecordedDrillRun): number {
  let worst = -Infinity;
  let hint = scenario.start.station;
  for (const state of run.states) {
    const sin = Math.sin(state.heading);
    const cos = Math.cos(state.heading);
    for (const w of WHEELS) {
      const point = {
        x: state.position.x - sin * w.x - cos * w.y,
        z: state.position.z - cos * w.x + sin * w.y,
      };
      const at = stationAt(geometry, point, hint, 10);
      const past = Math.abs(at.offset) - sampleRoad(geometry, at.station).width / 2;
      if (past > worst) worst = past;
    }
    hint = stationAt(geometry, state.position, hint, 10).station;
  }
  return worst;
}

function print(name: string, run: RecordedDrillRun): void {
  const s = run.score;
  const parts = s.components.map((c) => `${c.id} ${c.points.toFixed(1)}/${c.weight}`);
  const checks = s.techniqueChecks.map((c) => `${c.id} ${c.score.toFixed(2)}`);
  const wide = Math.max(...run.states.map((x) => -stationAt(geometry, x.position).offset));
  process.stdout.write(
    `drill 5, ${name}: ${s.total.toFixed(1)} (${run.result.outcome}, ${run.result.reason}, ${s.skids.length} skid(s), up to ${wide.toFixed(1)} m wide of the centreline, a wheel ${wheelPastEdge(run).toFixed(2)} m past the edge)\n  ${parts.join(', ')}\n  ${checks.join(', ')}\n`,
  );
}

const check = (run: RecordedDrillRun, id: string) =>
  run.score.techniqueChecks.find((c) => c.id === id)?.score;
const skidOnsets = (run: RecordedDrillRun) => run.events.filter((e) => e.kind === 'skidOnset');
/** First step index at which an axle's friction use reached `use`, or -1. */
const saturates = (run: RecordedDrillRun, axle: 'front' | 'rear', use = 0.99) =>
  run.states.findIndex((s) => (axle === 'front' ? s.frontFrictionUse : s.rearFrictionUse) >= use);

describe('drill 5, too fast into a curve, scored on recorded runs of the model', () => {
  it('correct technique (lift off, add no lock) completes and outscores adding lock', async () => {
    const correct = await runRecordedDrill(drill, driver(CORRECT));
    const wrong = await runRecordedDrill(drill, driver(WRONG));
    const liftAddLock = await runRecordedDrill(drill, driver(LIFT_ADD_LOCK));
    const keepThrottle = await runRecordedDrill(drill, driver(KEEP_THROTTLE));
    print('lift off, no added lock', correct);
    print('keep the throttle, add lock', wrong);
    print('lift off, add lock', liftAddLock);
    print('keep the throttle, no added lock', keepThrottle);

    // Every run meets the front slide the drill is about, to the left (the curve's side).
    for (const run of [correct, wrong, liftAddLock, keepThrottle]) {
      const first = skidOnsets(run)[0];
      expect(first?.kind === 'skidOnset' && [first.type, first.direction]).toEqual(['front', 1]);
    }

    expect(correct.result.outcome).toBe('completed');
    expect(correct.result.reason).toBe('crossedLine');
    expect(correct.result.markersCrossed.map((m) => m.marker)).toContain(UNDERSTEER_FINISH_MARKER);
    expect(check(correct, 'easeOffInSkid')).toBe(1);
    expect(check(correct, 'noAddedLockInUndersteer')).toBe(1);
    expect(skidOnsets(correct).filter((e) => e.kind === 'skidOnset' && e.type === 'rear')).toEqual(
      [],
    );
    expect(correct.score.total).toBeGreaterThan(90);

    // Keeping the throttle, with or without added lock, does not hold the curve: a wheel reaches
    // the snowbank and the run fails there (the rigid bank would otherwise push the car back onto
    // the road, issue #133). Lifting off keeps every wheel off the bank.
    for (const run of [wrong, keepThrottle]) {
      expect(run.result.outcome).toBe('failed');
      expect(run.result.reason).toBe('leftRoad');
      // Every failed run is capped (owner-review R51).
      expect(run.score.total).toBeLessThanOrEqual(DRILL_FAILED_TOTAL_CAP);
    }
    for (const run of [correct, liftAddLock]) {
      expect(run.result.outcome).toBe('completed');
      expect(wheelPastEdge(run)).toBeLessThan(UNDERSTEER_CALIBRATION.bankMargin);
    }

    // The classic mistake loses both checks and the reaction time, by more than the whole outcome
    // component: technique, not survival, ranks the runs.
    expect(check(wrong, 'noAddedLockInUndersteer')).toBeLessThan(1);
    expect(check(wrong, 'easeOffInSkid')).toBeLessThan(1);
    expect(correct.score.total - wrong.score.total).toBeGreaterThan(25);
    // Adding lock during the skid scores down even after lifting off (issue #41).
    expect(check(liftAddLock, 'easeOffInSkid')).toBe(1);
    expect(check(liftAddLock, 'noAddedLockInUndersteer')).toBeLessThan(1);
    expect(liftAddLock.feedback.map((l) => l.key)).toContain('checks.noAddedLockInUndersteer');
    expect(correct.score.total - liftAddLock.score.total).toBeGreaterThan(5);
    // Keeping the throttle loses the ease-off check.
    expect(check(keepThrottle, 'easeOffInSkid')).toBeLessThan(1);
    expect(correct.score.total - keepThrottle.score.total).toBeGreaterThan(5);
  }, 120_000);

  it('the skid comes from the entry speed alone, front axle first (W18; V6, V7)', async () => {
    // Same driver, same steering law, holding its speed through the curve: only the speed changes.
    for (const kmh of [55, 60, 65]) {
      const run = await runRecordedDrill(atSpeed(kmh / 3.6), driver(NO_REACTION, kmh / 3.6));
      expect(skidOnsets(run), `${kmh} km/h`).toEqual([]);
      expect(saturates(run, 'front', 0.95), `${kmh} km/h`).toBe(-1);
      expect(run.result.outcome).toBe('completed');
      expect(wheelPastEdge(run), `${kmh} km/h`).toBeLessThan(UNDERSTEER_CALIBRATION.bankMargin);
    }
    for (const kmh of [70, 72, 75, 80]) {
      const run = await runRecordedDrill(atSpeed(kmh / 3.6), driver(NO_REACTION, kmh / 3.6));
      const first = skidOnsets(run)[0];
      expect(first?.kind === 'skidOnset' && first.type, `${kmh} km/h`).toBe('front');
      const front = saturates(run, 'front');
      const rear = saturates(run, 'rear');
      expect(front, `${kmh} km/h`).toBeGreaterThan(0);
      if (rear >= 0) expect(front).toBeLessThan(rear);
    }
  }, 240_000);

  it('the correct technique outscores adding lock for any reaction time (W18)', async () => {
    for (const delay of [0.3, 1.2]) {
      const correct = await runRecordedDrill(drill, driver({ ...CORRECT, delay }));
      const wrong = await runRecordedDrill(drill, driver({ ...WRONG, delay }));
      print(`lift off, no added lock, ${delay} s`, correct);
      print(`keep the throttle, add lock, ${delay} s`, wrong);
      expect(skidOnsets(correct).length).toBeGreaterThan(0);
      expect(correct.result.outcome).toBe('completed');
      expect(wheelPastEdge(correct)).toBeLessThan(UNDERSTEER_CALIBRATION.bankMargin);
      expect(wrong.result.outcome).toBe('failed');
      expect(check(correct, 'noAddedLockInUndersteer')).toBe(1);
      expect(check(correct, 'easeOffInSkid')).toBe(1);
      expect(correct.score.total - wrong.score.total).toBeGreaterThan(20);
    }
  }, 240_000);

  it('the drill sets the scene only: with no input the car goes straight off at the curve', async () => {
    const coast = await runRecordedDrill(drill, timeline([], scenario.start.aids));
    expect(coast.result.outcome).toBe('failed');
    expect(coast.result.reason).toBe('leftRoad');
    // No skid scores the skid components in full (spec 8.4): about 95 before the failed-run cap,
    // which lowers it (owner-review R51).
    expect(coast.score.total).toBe(DRILL_FAILED_TOTAL_CAP);
    expect(coast.score.failedTotalCap?.uncappedTotal).toBeGreaterThan(90);
    // The driver asked for no turn, so the coach finds no skid; nothing steered or braked the car.
    expect(skidOnsets(coast)).toEqual([]);
    expect(coast.states.every((s) => s.input.steer === 0 && s.input.brake === 0)).toBe(true);
    const station = stationAt(geometry, (coast.states.at(-1) as VehicleState).position).station;
    expect(station).toBeGreaterThan(TRAINING_STATIONS.curve1Start);
    expect(station).toBeLessThan(TRAINING_STATIONS.curve1ArcEnd);
  }, 120_000);
});

/**
 * The drill's reference input trace (issue #51), from the correct driver (lift off, add no lock): written to
 * src/scenarios/referenceTraces/ only with WRITE_REFERENCE_TRACES=1
 * (scripts/generate-reference-traces.sh); referenceTraces.test.ts drives it again and scores it.
 */
describe.runIf(WRITE_REFERENCE_TRACES)('drill 5, reference trace', () => {
  it('writes the correct technique', async () => {
    const run = await runRecordedDrill(drill, driver(CORRECT));
    expect(run.result.outcome).toBe('completed');
    writeReferenceTrace(drill.id, SINGLE_PART_ID, run.record);
  }, 120_000);
});
