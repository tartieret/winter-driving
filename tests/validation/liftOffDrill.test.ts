/**
 * Drill 6, lift-off in a curve, oversteer (issue #42; src/scenarios/drill6LiftOff.ts), driven
 * through the training area's Rapier world and run rules as the worker drives it
 * (./harness/scenarioDrive.ts), recorded as the worker records it (quantised input every step,
 * 60 Hz snapshots, run events), then judged from the encoded record alone as the app judges it
 * (`drillRunReport`, src/coach/drillReport.ts). Not a new validation target: these tests check
 * that the drill's rear skid comes from the physics and that the score teaches the official
 * technique.
 *
 * - **The physics produces the skid across driver inputs** (W18, issue #111): a test driver holds
 *   the start speed round the curve and, at the brake cue, lifts and brakes, holding the steering
 *   still (the fixed-steer convention of V8). Over a range of pedal levels, pedal ramps and
 *   reaction times to the cue, the coach finds a rear-wheel skid in every run. The braked response
 *   is not monotonic in the pedal (#111), so the test asserts the skid, not its size. Nothing in
 *   the drill acts on the car.
 * - **Correct technique** (ICBC Learn to Drive Smart p. 117: "Ease off the accelerator, and look
 *   and steer smoothly in the direction you want to go." "Don't brake"): a driver who, on feeling
 *   the slide, takes the foot off the brake and steers where they want to go scores clearly
 *   higher than the classic wrong technique, braking harder and holding the steering, at every
 *   pedal level of the cue.
 * - **Braking during the rear skid scores down** (issue #42, "Done when"): the same driver who
 *   steers where they want to go but keeps the brake on loses the brake check.
 *
 * TEST DRIVER, NEVER SHIPPED: the path follower (./harness/driver.ts) stands in for the person
 * who steers round the curve; the app never steers for the driver (Product Rule 2).
 */

import { beforeAll, describe, expect, it } from 'vitest';
import { drillRunReport } from '../../src/coach/drillReport';
import type { CoachEvent, SkidOnsetEvent } from '../../src/coach/events';
import { markerPromptText } from '../../src/coach/feedback';
import type { FeedbackLine } from '../../src/coach/feedback';
import { quantiseInput } from '../../src/coach/replay';
import { DRILL_FAILED_TOTAL_CAP, type ScoreBreakdown } from '../../src/coach/score';
import type { DriverInput, VehicleState } from '../../src/physics/types';
import { radiansToDegrees } from '../../src/physics/units';
import { VEHICLE_STEP } from '../../src/physics/vehicle';
import {
  LIFT_OFF_BRAKE_MARKER,
  LIFT_OFF_ID,
  LIFT_OFF_RECOVER_MARKER,
} from '../../src/scenarios/drill6LiftOff';
import { DRILLS, SINGLE_PART_ID, type DrillEntry } from '../../src/scenarios/drills';
import { buildRoadGeometry } from '../../src/scenarios/geometry';
import type { RunResult } from '../../src/scenarios/run';
import type { Marker } from '../../src/scenarios/types';
import { encodeInto, isSnapshotStep, ReplayRecorder } from '../../src/worker/recorder';
import { STATE_SLOT_COUNT } from '../../src/worker/stateCodec';
import { SEDAN } from '../../src/physics/vehicles/sedan';
import { driveScenario, pathDriver, RoadPath, type InputSource, type PathError } from './harness';
import { WRITE_REFERENCE_TRACES, writeReferenceTrace } from './harness/referenceTrace';
import { runRecordedDrill } from './harness/drillRun';

const drill = DRILLS.get(LIFT_OFF_ID) as DrillEntry;
const scenario = drill.scenario;
const geometry = buildRoadGeometry(scenario.roads[0] as (typeof scenario.roads)[number]);
const marker = (id: string) => scenario.markers.find((m) => m.id === id) as Marker;
const BRAKE_STATION = marker(LIFT_OFF_BRAKE_MARKER).station;

/** Tail-out body slip of the left-hand curve (the yaw rate is positive, β negative), rad. */
const tailOut = (s: Readonly<VehicleState>) => -s.bodySlipAngle;

/** How the test driver brakes at the cue and what it does when it feels the slide. */
interface Style {
  /** Brake pedal at the cue, 0..1. */
  brake: number;
  /** Time the pedals take to go from their last values to the cue's, s. */
  ramp: number;
  /** Time from crossing the brake cue's line to the pedals moving, s. */
  cueDelay: number;
  /**
   * What the driver does `reaction` s after feeling the slide (tail out by `feelSlip`):
   * - `hold`: nothing, the brake and the steering stay where they are (for the skid tests);
   * - `correct`: off the brake and the throttle, look and steer where it wants to go (the path
   *   follower again), then, once the car is straight, a gentle throttle to the end of the curve;
   * - `brakeAndHold`: the classic mistake, the brake pressed hard and the steering held;
   * - `keepBrake`: steers where it wants to go as `correct` does, but keeps the brake on.
   */
  then: 'hold' | 'correct' | 'brakeAndHold' | 'keepBrake';
  /** Driver's reaction time to the slide, s. */
  reaction: number;
}

/** Tail-out body slip a driver feels as the rear sliding, rad (the coach's onset threshold). */
const FEEL_SLIP = (4 * Math.PI) / 180;
/** Tail-out body slip under which the car is straight again, rad (the coach's recovery). */
const STRAIGHT_SLIP = (2 * Math.PI) / 180;
/** Fastest the driver turns the wheel while catching the slide, normalised steer per s. */
const STEER_RATE = 1;
/** Speed the driver drives on at once the car is straight, m/s. */
const DRIVE_ON = 10;

/** The test driver (see `Style`). */
function driver(style: Style): InputSource {
  const aids = scenario.start.aids;
  const startSpeed = scenario.start.speed;
  let phase: 'approach' | 'braking' | 'reacting' | 'driving' = 'approach';
  let felt = Infinity;
  let pedalsFrom = { throttle: 0, brake: 0, at: 0 };
  let cueAt = Infinity;
  let heldSteer = 0;
  let steer = 0;
  let lastT = 0;
  const pathError: PathError = { offsetRight: 0, headingError: 0, curvature: 0 };
  const pedals: InputSource = {
    reset() {},
    sample(_s, out) {
      out.throttle = 0;
      out.brake = 0;
      out.handbrake = false;
      Object.assign(out.aids, aids);
    },
  };
  const path = new RoadPath(geometry, 0);
  const approach = pathDriver({ path, base: pedals, speed: () => startSpeed });
  return {
    reset() {
      approach.reset();
      phase = 'approach';
      felt = Infinity;
      cueAt = Infinity;
      lastT = 0;
    },
    sample(state, out: DriverInput) {
      const t = state.time;
      try {
        step(state, out, t);
      } finally {
        lastT = t;
      }
    },
  };
  function step(state: Readonly<VehicleState>, out: DriverInput, t: number): void {
    if (phase === 'approach') {
      approach.sample(state, out);
      if (cueAt === Infinity && path.station >= BRAKE_STATION) cueAt = t;
      if (t >= cueAt + style.cueDelay) {
        phase = 'braking';
        heldSteer = out.steer;
        steer = out.steer;
        pedalsFrom = { throttle: out.throttle, brake: out.brake, at: t };
      }
      return;
    }
    if (felt === Infinity && tailOut(state) >= FEEL_SLIP) felt = t;
    if (phase === 'braking') {
      const u = style.ramp > 0 ? Math.min(1, (t - pedalsFrom.at) / style.ramp) : 1;
      out.steer = heldSteer;
      out.throttle = pedalsFrom.throttle * (1 - u);
      out.brake = pedalsFrom.brake + (style.brake - pedalsFrom.brake) * u;
      out.handbrake = false;
      Object.assign(out.aids, aids);
      steer = heldSteer;
      if (style.then !== 'hold' && t >= felt + style.reaction) {
        phase = 'reacting';
        pedalsFrom = { throttle: out.throttle, brake: out.brake, at: t };
      }
      return;
    }
    if (style.then === 'brakeAndHold') {
      out.steer = heldSteer;
      out.throttle = 0;
      out.brake = Math.min(1, pedalsFrom.brake + (t - pedalsFrom.at) / 0.2);
      out.handbrake = false;
      Object.assign(out.aids, aids);
      return;
    }
    // Look and steer where you want to go: the nose back along the road (the car's heading,
    // not its course, against the road's), at the speed of a person's hands.
    const e = path.error(state.position, state.heading, pathError);
    const delta =
      Math.atan(SEDAN.wheelbase * e.curvature) +
      e.headingError +
      Math.atan((0.5 * e.offsetRight) / (state.speed + 1));
    const target = Math.max(-1, Math.min(1, delta / SEDAN.maxRoadWheelAngle));
    const dt = Math.max(0, t - lastT);
    steer += Math.max(-STEER_RATE * dt, Math.min(STEER_RATE * dt, target - steer));
    out.steer = steer;
    out.handbrake = false;
    Object.assign(out.aids, aids);
    // Off the brake and the throttle over 0.2 s, or (`keepBrake`) the brake held.
    const u = Math.min(1, (t - pedalsFrom.at) / 0.2);
    out.brake = style.then === 'keepBrake' ? pedalsFrom.brake : pedalsFrom.brake * (1 - u);
    out.throttle = 0;
    if (phase === 'reacting' && Math.abs(tailOut(state)) < STRAIGHT_SLIP) phase = 'driving';
    if (phase === 'driving' && style.then === 'correct') {
      out.throttle = Math.max(0, Math.min(0.3, 0.3 * (DRIVE_ON - state.velocity.x)));
    }
  }
}

interface DrillRun {
  result: RunResult;
  events: CoachEvent[];
  score: ScoreBreakdown;
  feedback: FeedbackLine[];
  /** Largest tail-out body slip after the brake cue, degrees. */
  maxTailOut: number;
  /** Speed at the brake cue, km/h. */
  cueSpeedKmh: number;
}

/** Drives the drill with `input`, records it as the worker does, and judges the record. */
async function runDrill(input: InputSource, duration?: number): Promise<DrillRun> {
  const recorder = new ReplayRecorder({
    scenarioId: scenario.id,
    scenarioFormatVersion: scenario.formatVersion,
    physicsStep: VEHICLE_STEP,
    start: scenario.start,
  });
  const slots = new Float64Array(STATE_SLOT_COUNT);
  let lastSnapshot = -1;
  let maxTailOut = 0;
  let cueSpeed = NaN;
  let pastCue = false;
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
    duration: duration ?? (scenario.run.timeLimit as number) + 1,
    onEvent: (event) => {
      recorder.recordEvent({ ...event });
      if (
        event.kind === 'markerCrossed' &&
        scenario.markers[event.value ?? -1]?.id === LIFT_OFF_BRAKE_MARKER
      ) {
        pastCue = true;
      }
    },
    onStep: (state) => {
      if (pastCue && Number.isNaN(cueSpeed)) cueSpeed = state.speed;
      if (pastCue) maxTailOut = Math.max(maxTailOut, tailOut(state));
      if (isSnapshotStep(state.step)) {
        recorder.recordSnapshot(encodeInto(state, slots));
        lastSnapshot = state.step;
      }
    },
  });
  const end = run.vehicle.state;
  if (end.step !== lastSnapshot) recorder.recordSnapshot(encodeInto(end, slots));
  const reason = run.endReason ?? 'timeLimit';
  const built = drillRunReport(drill, recorder.finish(reason, end.time));
  if (!built.ok) throw new Error(built.message);
  return {
    ...built.report,
    maxTailOut: radiansToDegrees(maxTailOut),
    cueSpeedKmh: cueSpeed * 3.6,
  };
}

const onsets = (run: DrillRun) =>
  run.events.filter((e): e is SkidOnsetEvent => e.kind === 'skidOnset');
const firstSkid = (run: DrillRun) => onsets(run)[0]?.type ?? 'none';
const check = (run: DrillRun, id: string) =>
  run.score.techniqueChecks.find((c) => c.id === id)?.score ?? NaN;

function describeRun(label: string, run: DrillRun): string {
  const skids = onsets(run)
    .map((e) => `${e.type} at ${e.time.toFixed(2)} s`)
    .join(', ');
  const checks = run.score.techniqueChecks.map((c) => `${c.id} ${c.score.toFixed(2)}`).join(', ');
  return (
    `${label}: ${run.result.outcome} (${run.result.reason}), score ` +
    `${run.score.total.toFixed(1)}, at the cue ${run.cueSpeedKmh.toFixed(1)} km/h, tail out ` +
    `${run.maxTailOut.toFixed(1)}°, skids [${skids}], checks [${checks}]`
  );
}

/**
 * The range of driver inputs at the cue: pedal levels from light to full (#111: the response is
 * not monotonic in between), pedal ramps of a quick and a slow foot, and reaction times to the cue.
 */
const CUE_BRAKES = [0.3, 0.4, 0.5, 0.6, 0.7, 0.85, 1];
const CUE_RAMPS = [0.25, 0.5];
const CUE_DELAYS = [0.3, 0.6];

describe('drill 6, lift-off in a curve: the physics produces the rear skid (W18)', () => {
  it('the coach finds a rear-wheel skid over a range of pedal levels, ramps and reaction times', async () => {
    const rows: string[] = [];
    const missed: string[] = [];
    for (const brake of CUE_BRAKES) {
      for (const ramp of CUE_RAMPS) {
        for (const cueDelay of CUE_DELAYS) {
          const style: Style = { brake, ramp, cueDelay, then: 'hold', reaction: 0 };
          const run = await runDrill(driver(style), 15);
          const label = `brake ${brake} over ${ramp} s, ${cueDelay} s after the cue`;
          rows.push(describeRun(label, run));
          // A rear-wheel skid first: the coach's front skid that turns into a rear one stays a
          // front skid (src/coach/events.ts), and would not teach this drill's technique.
          if (firstSkid(run) !== 'rear') missed.push(label);
        }
      }
    }
    process.stdout.write(`drill 6, braking at the cue, steering held:\n  ${rows.join('\n  ')}\n`);
    expect(missed).toEqual([]);
  }, 300_000);
});

describe('drill 6, lift-off in a curve: the snowbank does not carry the car round (issue #133)', () => {
  /**
   * TEST DRIVER, NEVER SHIPPED: follows the centreline at a held speed and never brakes ("keep
   * the throttle and crank the wheel"). Above what the curve holds on packed snow, the car runs
   * wide; the rigid bank would push it back onto the road and carry it round, so the drill fails
   * the run as soon as one wheel reaches the bank.
   */
  function heldSpeedFollower(speedKmh: number): InputSource {
    const aids = scenario.start.aids;
    const pedals: InputSource = {
      reset() {},
      sample(_s, out) {
        out.throttle = 0;
        out.brake = 0;
        out.handbrake = false;
        Object.assign(out.aids, aids);
      },
    };
    const speed = speedKmh / 3.6;
    return pathDriver({ path: new RoadPath(geometry, 0), base: pedals, speed: () => speed });
  }

  for (const speedKmh of [70, 75]) {
    it(`a driver who holds ${speedKmh} km/h round the curve without braking does not complete`, async () => {
      const run = await runDrill(heldSpeedFollower(speedKmh));
      process.stdout.write(`drill 6, ${describeRun(`held ${speedKmh} km/h, no brake`, run)}\n`);
      expect(run.result.outcome).toBe('failed');
      expect(run.result.reason).toBe('leftRoad');
      // Every failed run is capped (owner-review R51).
      expect(run.score.total).toBeLessThanOrEqual(DRILL_FAILED_TOTAL_CAP);
    }, 120_000);
  }
});

describe('drill 6, lift-off in a curve: the score teaches the technique (ICBC p. 117)', () => {
  type Runs = { brake: number; good: DrillRun; bad: DrillRun; keep: DrillRun }[];
  let runs: Runs = [];
  beforeAll(async () => {
    const out: Runs = [];
    for (const brake of [0.3, 0.5, 0.7, 1]) {
      const base = { brake, ramp: 0.25, cueDelay: 0.6, reaction: 0.6 };
      out.push({
        brake,
        good: await runDrill(driver({ ...base, then: 'correct' })),
        bad: await runDrill(driver({ ...base, then: 'brakeAndHold' })),
        keep: await runDrill(driver({ ...base, then: 'keepBrake' })),
      });
    }
    const rows = out.flatMap(({ brake, good, bad, keep }) => [
      describeRun(`brake ${brake}, ease off, steer where you want to go`, good),
      describeRun(`brake ${brake}, brake harder, hold the wheel`, bad),
      describeRun(`brake ${brake}, steer where you want to go, keep the brake`, keep),
    ]);
    process.stdout.write(`drill 6 scores:\n  ${rows.join('\n  ')}\n`);
    runs = out;
  }, 300_000);

  it('easing off and steering where you want to go scores clearly higher than braking harder and holding the wheel', async () => {
    for (const { good, bad } of runs) {
      expect(firstSkid(good)).toBe('rear');
      expect(firstSkid(bad)).toBe('rear');
      expect(good.result.outcome).toBe('completed');
      expect(good.score.total).toBeGreaterThan(90);
      expect(good.score.total - bad.score.total).toBeGreaterThan(25);
      // The car spins and stops: failed, capped (owner-review R51).
      if (bad.result.outcome === 'failed') {
        expect(bad.score.total).toBeLessThanOrEqual(DRILL_FAILED_TOTAL_CAP);
      }
      for (const id of ['easeOffInSkid', 'brakeReleasedInRearSkid', 'steerTowardIntendedPath']) {
        expect(check(good, id)).toBe(1);
      }
      expect(check(bad, 'brakeReleasedInRearSkid')).toBe(0);
      expect(check(bad, 'steerTowardIntendedPath')).toBe(0);
      // A brake already at full cannot be pressed harder: held, it earns the partial credit.
      expect(check(bad, 'easeOffInSkid')).toBeLessThanOrEqual(0.5);
      expect(good.feedback.map((l) => l.key)).toContain('events.rearSkid');
      expect(bad.feedback.map((l) => l.key)).toContain('checks.brakeReleasedInRearSkid');
    }
  }, 300_000);

  it('braking during the rear skid scores down (issue #42)', async () => {
    for (const { good, keep } of runs) {
      expect(firstSkid(keep)).toBe('rear');
      expect(check(keep, 'brakeReleasedInRearSkid')).toBe(0);
      expect(check(keep, 'steerTowardIntendedPath')).toBe(1);
      expect(keep.score.total).toBeLessThan(good.score.total - 15);
      // Braking on until the car spins and stops fails, capped (up to 76 before R51).
      if (keep.result.outcome === 'failed') {
        expect(keep.score.total).toBeLessThanOrEqual(DRILL_FAILED_TOTAL_CAP);
      }
    }
  }, 300_000);

  it('the correct technique scores well over a range of reaction times to the slide', async () => {
    const rows: string[] = [];
    for (const reaction of [0.3, 0.9, 1.2]) {
      const style: Style = { brake: 0.5, ramp: 0.25, cueDelay: 0.6, reaction, then: 'correct' };
      const run = await runDrill(driver(style));
      rows.push(describeRun(`reaction ${reaction} s`, run));
      expect(firstSkid(run)).toBe('rear');
      expect(check(run, 'brakeReleasedInRearSkid')).toBe(1);
      expect(run.score.total).toBeGreaterThan(85);
    }
    process.stdout.write(`drill 6, correct technique:\n  ${rows.join('\n  ')}\n`);
  }, 300_000);

  it('shows the brake cue, then the drill cue, at two lines', () => {
    const brake = marker(LIFT_OFF_BRAKE_MARKER);
    const recover = marker(LIFT_OFF_RECOVER_MARKER);
    expect(markerPromptText(brake.prompt as string)).toMatch(/brake now/i);
    expect(markerPromptText(recover.prompt as string)).toMatch(/do not brake/i);
    expect(recover.station).toBeGreaterThan(brake.station);
  });
});

/**
 * The drill's reference input trace (issue #51), from the correct driver (brake 0.5 at the cue, then off the brake and steer where you want to go): written to
 * src/scenarios/referenceTraces/ only with WRITE_REFERENCE_TRACES=1
 * (scripts/generate-reference-traces.sh); referenceTraces.test.ts drives it again and scores it.
 */
describe.runIf(WRITE_REFERENCE_TRACES)('drill 6, reference trace', () => {
  it('writes the correct technique', async () => {
    const style: Style = { brake: 0.5, ramp: 0.25, cueDelay: 0.6, reaction: 0.6, then: 'correct' };
    const run = await runRecordedDrill(drill, driver(style));
    expect(run.result.outcome).toBe('completed');
    writeReferenceTrace(drill.id, SINGLE_PART_ID, run.record);
  }, 120_000);
});
