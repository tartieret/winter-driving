/**
 * Drill 2, ABS emergency stop (issue #38; src/scenarios/drill2AbsStop.ts), driven through the
 * training area's Rapier world and run rules as the worker drives it (./harness/scenarioDrive.ts),
 * recorded as the worker records it (quantised input every step, 60 Hz snapshots, run events), then
 * judged from the encoded record alone as the app judges it (`drillRunReport`,
 * src/coach/drillReport.ts): the run result, the coach events and the score with the drill's
 * options from the drill registry. Not a validation target of spec 11: these tests
 * check that the drill teaches what the official technique asks and that the physics, not the
 * drill, produces what the driver feels.
 *
 * - **Correct technique** (ICBC Learn to Drive Smart p. 116: "Press down hard on the brake pedal,
 *   and hold it down until you come to a complete stop", "Do not pump the brakes", ABS "allows you
 *   to brake and steer at the same time"; Canada Safety Council: "DO NOT lift your foot from the
 *   brake or pump the pedal"): brake hard at the braking line, hold, steer into the left lane. The
 *   run completes and scores clearly higher than the classic wrong technique, pumping the pedal and
 *   not steering, and than pumping while steering the same way (issue #38: "detects pumping and
 *   scores it down").
 * - **The physics produces the stop** (W18; issue #111): across brake levels from firm to full and
 *   several steering amounts, ABS acts, the car stays steerable (its path bends toward the
 *   steering), and once ABS acts the grip, not the pedal, sets the stop length; nothing in the drill acts on the car.
 *   The full-brake straight stop, scaled from the speed at which braking began to 50 km/h by the
 *   square of the speeds, falls in V2's range (packed snow, ABS, 50 to 0 km/h in 27 to 33 m; Auto
 *   Bild 2024 winter tire test), the range the drill's reference is taken from.
 */

import { describe, expect, it } from 'vitest';
import { drillRunReport } from '../../src/coach/drillReport';
import type { CoachEvent } from '../../src/coach/events';
import type { FeedbackLine } from '../../src/coach/feedback';
import { decodeReplay, quantiseInput, type ReplayRecord } from '../../src/coach/replay';
import { DRILL_FAILED_TOTAL_CAP, type ScoreBreakdown } from '../../src/coach/score';
import type { DriverInput, Vec3, VehicleState } from '../../src/physics/types';
import { VEHICLE_STEP } from '../../src/physics/vehicle';
import { ABS_STOP_BRAKE_MARKER, ABS_STOP_ID } from '../../src/scenarios/drill2AbsStop';
import { DRILLS, SINGLE_PART_ID, type DrillEntry } from '../../src/scenarios/drills';
import { buildRoadGeometry, stationAt } from '../../src/scenarios/geometry';
import type { RunResult } from '../../src/scenarios/run';
import { LANE_OBSTACLE_DISTANCE, TRAINING_LANES } from '../../src/scenarios/trainingArea';
import type { Scenario } from '../../src/scenarios/types';
import { encodeInto, isSnapshotStep, ReplayRecorder } from '../../src/worker/recorder';
import { STATE_SLOT_COUNT } from '../../src/worker/stateCodec';
import { driveScenario, type InputSource, pathDriver, RoadPath } from './harness';
import { WRITE_REFERENCE_TRACES, writeReferenceTrace } from './harness/referenceTrace';

const drill = DRILLS.get(ABS_STOP_ID) as DrillEntry;
const scenario = drill.scenario;
const road = scenario.roads[0] as Scenario['roads'][number];
const geometry = buildRoadGeometry(road);
const brakeStation = (
  scenario.markers.find((m) => m.id === ABS_STOP_BRAKE_MARKER) as {
    station: number;
  }
).station;
const obstacleStation = brakeStation + LANE_OBSTACLE_DISTANCE;
/** Left lane of the lane-change lane, m (+ left): mirror of the right lane. */
const LANE_LEFT = -TRAINING_LANES.laneRight;

/** Station of a point on the loop, near `hint`. */
function stationOf(position: Readonly<Vec3>, hint?: number): number {
  return stationAt(geometry, position, hint).station;
}

/**
 * Reaction time of the scripted driver after the braking line, s: an alert driver who expects the
 * event (Green 2000, about 0.75 s; the scoring's `reactionFull`, owner-review R30).
 */
const REACTION = 0.75;

/**
 * Pedals from the braking line on: `brake(t)` with t the time since the driver reacted, s (`delay`
 * after the car's centre crossed the braking line); no throttle; the drill's aids (fixed).
 */
function pedalsAtLine(brake: (t: number) => number, delay = REACTION): InputSource {
  let lineTime: number | null = null;
  let hint: number | undefined;
  return {
    reset() {
      lineTime = null;
      hint = undefined;
    },
    sample(state, out) {
      hint = stationOf(state.position, hint);
      if (lineTime === null && hint >= brakeStation) lineTime = state.time;
      out.steer = 0;
      out.throttle = 0;
      const t = lineTime === null ? -1 : state.time - lineTime - delay;
      out.brake = t < 0 ? 0 : brake(t);
      out.handbrake = false;
      Object.assign(out.aids, scenario.start.aids);
    },
  };
}

/** Press to `level` over `ramp` s, then hold. */
const hold =
  (level: number, ramp = 0.15) =>
  (t: number) =>
    Math.min(1, t / ramp) * level;

/** The classic wrong technique: full brake for 0.35 s, off for 0.25 s, again and again. */
const pump = (t: number) => (t % 0.6 < 0.35 ? 1 : 0);

/** Distance the car covers at the braking line during `REACTION`, m (about 46 km/h there). */
const REACTION_DISTANCE = 12.9 * REACTION;

/**
 * TEST DRIVER, NEVER SHIPPED: a closed-loop driver who steers from the right lane into the left one
 * over `length` m, from where it reacts to the braking line (the app never steers for the driver,
 * Product Rule 2).
 */
function steerAround(
  pedals: InputSource,
  length = 15,
  release?: (state: Readonly<VehicleState>) => boolean,
): InputSource {
  const offset = (station: number) => {
    const from = brakeStation + REACTION_DISTANCE;
    const u = Math.min(1, Math.max(0, (station - from) / length));
    const smooth = u * u * (3 - 2 * u);
    return TRAINING_LANES.laneRight + (LANE_LEFT - TRAINING_LANES.laneRight) * smooth;
  };
  return pathDriver({
    path: new RoadPath(geometry, offset),
    base: pedals,
    ...(release && { release }),
  });
}

interface DrillRun {
  record: ReplayRecord;
  result: RunResult;
  score: ScoreBreakdown;
  events: CoachEvent[];
  feedback: FeedbackLine[];
  states: VehicleState[];
}

/** Drives the drill with `input`, records it as the worker does, and judges the record. */
async function runDrill(input: InputSource): Promise<DrillRun> {
  const recorder = new ReplayRecorder({
    scenarioId: scenario.id,
    scenarioFormatVersion: scenario.formatVersion,
    physicsStep: VEHICLE_STEP,
    start: scenario.start,
  });
  const slots = new Float64Array(STATE_SLOT_COUNT);
  const states: VehicleState[] = [];
  let lastSnapshot = -1;
  const recorded: InputSource = {
    reset: () => input.reset(),
    sample(state, out: DriverInput) {
      if (state.step === 0 && lastSnapshot < 0) {
        recorder.recordSnapshot(encodeInto(state, slots));
        lastSnapshot = 0;
      }
      input.sample(state, out);
      const q = quantiseInput(out);
      Object.assign(out, q, { aids: { ...q.aids } });
      recorder.recordInput(q);
    },
  };
  const run = await driveScenario({
    scenario,
    input: recorded,
    duration: (scenario.run.timeLimit as number) + 1,
    onEvent: (event) => recorder.recordEvent({ ...event }),
    onStep: (state) => {
      states.push(structuredClone(state));
      if (isSnapshotStep(state.step)) {
        recorder.recordSnapshot(encodeInto(state, slots));
        lastSnapshot = state.step;
      }
    },
  });
  const end = run.vehicle.state;
  if (end.step !== lastSnapshot) recorder.recordSnapshot(encodeInto(end, slots));
  if (run.endReason === null) throw new Error('the run rules did not end the run');
  const buffer = recorder.finish(run.endReason, end.time);
  // Judged as the app judges it: the report of the registered drill from the encoded replay.
  const built = drillRunReport(drill, buffer);
  if (!built.ok) throw new Error(built.message);
  const decoded = decodeReplay(buffer);
  if (!decoded.ok) throw new Error(decoded.error.message);
  const { result, score, events, feedback } = built.report;
  return { record: decoded.record, result, score, events, feedback, states };
}

function print(name: string, run: DrillRun): void {
  const s = run.score;
  const parts = s.components.map((c) => `${c.id} ${c.points.toFixed(1)}/${c.weight}`);
  const checks = s.techniqueChecks.map((c) => `${c.id} ${c.score.toFixed(2)}`);
  process.stdout.write(
    `drill 2, ${name}: ${s.total.toFixed(1)} (${run.result.outcome}, ${run.result.reason}, stop ${s.stoppingDistance?.toFixed(1)} m)\n  ${parts.join(', ')}\n  ${checks.join(', ')}\n`,
  );
}

const check = (run: DrillRun, id: string) =>
  run.score.techniqueChecks.find((c) => c.id === id)?.score;
const component = (run: DrillRun, id: string) =>
  run.score.components.find((c) => c.id === id)?.fraction;

/** Whether any wheel's ABS acted during the run. */
const absActed = (run: DrillRun) => run.states.some((s) => s.aids.abs.active);

describe('drill 2, ABS emergency stop, scored on recorded runs of the model', () => {
  it('correct technique (press hard, hold, steer around) completes and outscores pumping', async () => {
    const correct = await runDrill(steerAround(pedalsAtLine(hold(1))));
    const pumpStraight = await runDrill(pedalsAtLine(pump));
    const pumpAround = await runDrill(steerAround(pedalsAtLine(pump)));
    const holdStraight = await runDrill(pedalsAtLine(hold(1)));
    print('press and hold, steer around', correct);
    print('pump, no steering', pumpStraight);
    print('pump, steer around', pumpAround);
    print('press and hold, no steering', holdStraight);

    expect(correct.result.outcome).toBe('completed');
    expect(correct.result.reason).toBe('stopped');
    expect(correct.result.objectsHit).toEqual([]);
    expect(correct.result.markersCrossed.map((m) => m.marker)).toContain(ABS_STOP_BRAKE_MARKER);
    expect(absActed(correct)).toBe(true);
    expect(check(correct, 'pressAndHoldWithAbs')).toBeGreaterThan(0.95);
    expect(check(correct, 'noAbsPumping')).toBe(1);
    expect(check(correct, 'steerAroundObstacle')).toBe(1);
    // Holding the brake through the front skid ABS braking with steering brings is the technique:
    // full reaction-time marks, and no line asking to ease off.
    expect(component(correct, 'reactionTime')).toBe(1);
    expect(correct.feedback.map((l) => l.text).join(' ')).not.toMatch(/ease off/i);
    expect(correct.score.total).toBeGreaterThan(90);

    // Pumping is detected (spec 8.2) and scored down (issue #38), with or without steering.
    for (const pumped of [pumpStraight, pumpAround]) {
      expect(pumped.events.some((e) => e.kind === 'pumping')).toBe(true);
      expect(check(pumped, 'noAbsPumping')).toBe(0);
      expect(check(pumped, 'pressAndHoldWithAbs')).toBeLessThan(0.7);
    }
    // Clearly higher: by more than the whole outcome component, so technique, not survival, ranks.
    expect(correct.score.total - pumpStraight.score.total).toBeGreaterThan(25);
    expect(correct.score.total - pumpAround.score.total).toBeGreaterThan(15);
    // Holding without steering around loses the steering check only.
    expect(check(holdStraight, 'steerAroundObstacle')).toBe(0);
    expect(correct.score.total).toBeGreaterThan(holdStraight.score.total);
  }, 120_000);

  it('the physics produces the stop across brake levels and steering amounts (W18)', async () => {
    const stops: { brake: number; distance: number; speed: number }[] = [];
    for (const brake of [0.8, 0.9, 1]) {
      const run = await runDrill(pedalsAtLine(hold(brake)));
      expect(absActed(run), `ABS at brake ${brake}`).toBe(true);
      const distance = run.score.stoppingDistance;
      expect(distance, `stop at brake ${brake}`).not.toBeNull();
      stops.push({ brake, distance: distance as number, speed: run.score.stoppingStartSpeed ?? 0 });
    }
    // Once ABS holds the wheels near their peak slip, the grip sets the stop, not the pedal: from
    // firm to full brake the stops agree within 1 m (ABS cycles differ). The full-brake straight
    // stop, scaled from the speed at which braking began (the car coasts to the line, so under
    // 50 km/h) to 50 km/h by the square of the speeds, is within V2's 27 to 33 m: the drill's
    // stop is V2's stop, and the drill's reference (33 m at 50 km/h, scaled the same way) holds.
    const distances = stops.map((s) => s.distance);
    expect(Math.max(...distances) - Math.min(...distances)).toBeLessThan(1);
    const full = stops[2] as { distance: number; speed: number };
    const v2Speed = 50 / 3.6;
    expect(full.speed).toBeGreaterThan(0.85 * v2Speed);
    expect(full.speed).toBeLessThan(v2Speed);
    const at50 = full.distance * (v2Speed / full.speed) ** 2;
    process.stdout.write(
      `drill 2, full brake: ${full.distance.toFixed(1)} m from ${(full.speed * 3.6).toFixed(1)} km/h, ${at50.toFixed(1)} m at 50 km/h\n`,
    );
    expect(at50).toBeGreaterThanOrEqual(27);
    expect(at50).toBeLessThanOrEqual(33);

    // With ABS the car keeps steering while braking hard: the further the driver steers over, the
    // further left the car goes, from the same full brake (Canada Safety Council: ABS keeps
    // steering; spec 11, V5).
    const lateral: number[] = [];
    for (const length of [25, 15, 10]) {
      const run = await runDrill(steerAround(pedalsAtLine(hold(1)), length));
      expect(absActed(run)).toBe(true);
      const atObstacle = run.states.find((s) => stationOf(s.position) >= obstacleStation - 3);
      // Offset (+ left) at the cones, or where the car stopped if it stopped short of them.
      const s = atObstacle ?? (run.states[run.states.length - 1] as VehicleState);
      lateral.push(stationAt(geometry, s.position).offset);
    }
    expect(lateral[0] as number).toBeGreaterThan(TRAINING_LANES.laneRight + 1);
    expect(lateral[1] as number).toBeGreaterThanOrEqual((lateral[0] as number) - 0.05);
    expect(lateral[2] as number).toBeGreaterThanOrEqual((lateral[1] as number) - 0.05);
  }, 240_000);

  it('the drill sets geometry, start and rules only: no input, no stop', async () => {
    // With no pedal and no steering the car coasts on: the drill never brakes or steers for the
    // driver, and the cones end the run as a collision (Product Rule 1).
    const coast = await runDrill(pedalsAtLine(() => 0));
    expect(coast.result.outcome).toBe('failed');
    expect(coast.result.reason).toBe('collision');
    // Every failed run is capped (owner-review R51).
    expect(coast.score.total).toBeLessThanOrEqual(DRILL_FAILED_TOTAL_CAP);
    expect(absActed(coast)).toBe(false);
    expect(coast.states.every((s) => s.input.brake === 0 && s.input.steer === 0)).toBe(true);
  }, 120_000);
});

/**
 * The drill's reference input trace (issue #51), from the correct driver (press hard, hold, steer around): written to
 * src/scenarios/referenceTraces/ only with WRITE_REFERENCE_TRACES=1
 * (scripts/generate-reference-traces.sh); referenceTraces.test.ts drives it again and scores it.
 */
/** Speed below which the reference driver holds the steering wheel still, m/s. */
const REFERENCE_RELEASE_SPEED = 2;

describe.runIf(WRITE_REFERENCE_TRACES)('drill 2, reference trace', () => {
  it('writes the correct technique', async () => {
    // Below REFERENCE_RELEASE_SPEED the driver holds the wheel where it is: the path driver's
    // cross-track term, atan(k_e e / (v + 1)), grows as the car stops and would turn the wheel
    // over a full turn in the last metre, which no driver does and the strip would show as
    // technique (PR #144 review).
    const run = await runDrill(
      steerAround(pedalsAtLine(hold(1)), 15, (s) => s.speed < REFERENCE_RELEASE_SPEED),
    );
    expect(run.result.outcome).toBe('completed');
    writeReferenceTrace(drill.id, SINGLE_PART_ID, run.record);
  }, 120_000);
});
