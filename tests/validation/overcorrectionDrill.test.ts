/**
 * Drill 7, overcorrection (issue #43; src/scenarios/drill7Overcorrection.ts), driven through the
 * training area's Rapier world and run rules as the worker drives it (./harness/scenarioDrive.ts),
 * recorded as the worker records it (quantised input every step, 60 Hz snapshots, run events), then
 * judged from the encoded record alone as the app judges it (`drillRunReport`,
 * src/coach/drillReport.ts): the run result, the coach events and the score with the drill's
 * options from the drill registry. Not a validation target of spec 11: these tests check that
 * the physics, not the drill, makes the skids, and that the coach tells the two techniques apart.
 *
 * The scripted drivers (TEST CODE, NEVER SHIPPED; the app never steers for the driver, Product
 * Rule 2) read what a driver sees and feels: where the car is on the road, which way it points,
 * and the slide (body slip angle). Each changes lanes the same way, a sine of steering from the
 * right lane toward the left one, starting `SWERVE_BEFORE_CONES` before the cones, and lets go of
 * the plan once the rear starts to slide (`FEEL_SLIP`). Then:
 *
 * - **Correct technique** (Manitoba Public Insurance, skid control: look and steer where you want
 *   to go; "as the vehicle straightens out" straighten the front wheels "to prevent a skid in the
 *   opposite direction"; ICBC Learn to Drive Smart p. 117): the front wheels point along the
 *   car's path (counter-steer equal to the body slip angle), plus a gentle correction toward the
 *   left lane. As the slip goes, so does the counter-steer: the wheels straighten as the car does.
 * - **Overcorrection, the classic wrong technique:** a counter-steer `gain` times larger, and
 *   once the slide starts to ease, held at its largest for `hold` s instead of straightened; then
 *   the same correct driving as above.
 *
 * W18: a gentle lift does not step the tail out on packed snow with the sourced tire, so the
 * drill's first skid comes from its speed and the lane change (a range of steering amounts and
 * rates), and the second from the held counter-steer (a range of sizes and holds), both by the
 * model's tires; a gentle lane change makes no skid at all.
 */

import { describe, expect, it } from 'vitest';
import { drillRunReport } from '../../src/coach/drillReport';
import type { CoachEvent, SkidOnsetEvent } from '../../src/coach/events';
import type { FeedbackLine } from '../../src/coach/feedback';
import { quantiseInput } from '../../src/coach/replay';
import { DRILL_FAILED_TOTAL_CAP, type ScoreBreakdown } from '../../src/coach/score';
import { wrapAngle } from '../../src/physics/frames';
import type { DriverInput, VehicleState } from '../../src/physics/types';
import { degreesToRadians } from '../../src/physics/units';
import { VEHICLE_STEP } from '../../src/physics/vehicle';
import { SEDAN } from '../../src/physics/vehicles/sedan';
import {
  OVERCORRECTION_CUE_MARKER,
  OVERCORRECTION_FINISH_MARKER,
  OVERCORRECTION_ID,
} from '../../src/scenarios/drill7Overcorrection';
import { DRILLS, SINGLE_PART_ID, type DrillEntry } from '../../src/scenarios/drills';
import { buildRoadGeometry, sampleRoad, stationAt } from '../../src/scenarios/geometry';
import type { RunResult } from '../../src/scenarios/run';
import {
  LANE_OBSTACLE_DISTANCE,
  TRAINING_LANES,
  TRAINING_WIDTHS,
} from '../../src/scenarios/trainingArea';
import type { Scenario } from '../../src/scenarios/types';
import { encodeInto, isSnapshotStep, ReplayRecorder } from '../../src/worker/recorder';
import { STATE_SLOT_COUNT } from '../../src/worker/stateCodec';
import { driveScenario, steerForSteeringWheelDeg, type InputSource } from './harness';
import {
  steerRateLimited,
  WRITE_REFERENCE_TRACES,
  writeReferenceTrace,
} from './harness/referenceTrace';
import { runRecordedDrill } from './harness/drillRun';

const drill = DRILLS.get(OVERCORRECTION_ID) as DrillEntry;
const scenario = drill.scenario;
const road = scenario.roads[0] as Scenario['roads'][number];
const geometry = buildRoadGeometry(road);
const cueStation = (scenario.markers.find((m) => m.id === OVERCORRECTION_CUE_MARKER) as Marker)
  .station;
const conesStation = cueStation + LANE_OBSTACLE_DISTANCE;
/** Left lane of the lane-change lane, m (+ left): mirror of the right lane. */
const LANE_LEFT = -TRAINING_LANES.laneRight;

type Marker = Scenario['markers'][number];

/** Where the scripted lane change starts, m before the cones (about 2.3 s at 70 km/h). */
const SWERVE_BEFORE_CONES = 45;
/** Body slip angle at which the scripted driver feels the rear slide and lets go of its plan. */
const FEEL_SLIP = degreesToRadians(3);
/** Gains of the correction toward the left lane once the plan is dropped (look where to go). */
const HEADING_GAIN = 0.3;
const LATERAL_GAIN = 0.2;

/** A lane change: a full sine of steering, `amplitudeDeg` of steering wheel, over `period` s. */
interface LaneChange {
  amplitudeDeg: number;
  period: number;
}

/** How the driver counter-steers once the rear slides. */
type Catch = 'straighten' | { gain: number; hold: number };

/**
 * TEST DRIVER, NEVER SHIPPED: changes lanes with `swerve`, then counter-steers with `catching`
 * (see the module doc). No pedal: the drill's aids, fixed.
 */
function laneChangeDriver(swerve: LaneChange, catching: Catch): InputSource {
  let hint: number | undefined;
  let swerveStart: number | null = null;
  let felt = false;
  let phase: 'catch' | 'hold' | 'done' = 'catch';
  let peak = 0;
  let holdUntil = 0;
  return {
    reset() {
      hint = undefined;
      swerveStart = null;
      felt = false;
      phase = 'catch';
      peak = 0;
      holdUntil = 0;
    },
    sample(state, out) {
      const location = stationAt(geometry, state.position, hint);
      hint = location.station;
      if (swerveStart === null && hint >= conesStation - SWERVE_BEFORE_CONES) {
        swerveStart = state.time;
      }
      const beta = state.bodySlipAngle;
      let steer = 0;
      if (swerveStart !== null) {
        const t = state.time - swerveStart;
        if (!felt && Math.abs(beta) > FEEL_SLIP) felt = true;
        // Look and steer where you want to go: along the road, back toward the left lane.
        const sample = sampleRoad(geometry, location.station);
        const toLane =
          HEADING_GAIN * wrapAngle(sample.heading - state.heading - beta) +
          Math.atan((LATERAL_GAIN * (LANE_LEFT - location.offset)) / (state.speed + 1));
        const plan =
          !felt && t < swerve.period
            ? steerForSteeringWheelDeg(swerve.amplitudeDeg) *
              Math.sin((2 * Math.PI * t) / swerve.period)
            : toLane / SEDAN.maxRoadWheelAngle;
        // The counter-steer: the front wheels along the car's path (road-wheel angle = body slip).
        let counter = beta / SEDAN.maxRoadWheelAngle;
        if (catching !== 'straighten' && felt) {
          if (phase === 'catch') {
            counter *= catching.gain;
            if (Math.abs(counter) > Math.abs(peak)) peak = counter;
            else if (Math.abs(counter) < 0.7 * Math.abs(peak)) {
              phase = 'hold';
              holdUntil = state.time + catching.hold;
            }
          }
          if (phase === 'hold') {
            if (state.time < holdUntil) counter = peak;
            else phase = 'done';
          }
        }
        steer = plan + counter;
      }
      out.steer = Math.max(-1, Math.min(1, steer));
      out.throttle = 0;
      out.brake = 0;
      out.handbrake = false;
      Object.assign(out.aids, scenario.start.aids);
    },
  };
}

interface DrillRun {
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
  const built = drillRunReport(drill, buffer);
  if (!built.ok) throw new Error(built.message);
  const { result, score, events, feedback } = built.report;
  return { result, score, events, feedback, states };
}

const onsets = (run: DrillRun) =>
  run.events.filter((e): e is SkidOnsetEvent => e.kind === 'skidOnset');
const overcorrections = (run: DrillRun) => run.events.filter((e) => e.kind === 'overcorrection');
const check = (run: DrillRun, id: string) =>
  run.score.techniqueChecks.find((c) => c.id === id)?.score;
const component = (run: DrillRun, id: string) =>
  run.score.components.find((c) => c.id === id)?.fraction;
const deg = (rad: number) => (rad * 180) / Math.PI;
/** Largest |offset| of the centre of gravity from the centreline, m. */
const widest = (run: DrillRun) => {
  let hint: number | undefined;
  let most = 0;
  for (const s of run.states) {
    const location = stationAt(geometry, s.position, hint);
    hint = location.station;
    most = Math.max(most, Math.abs(location.offset));
  }
  return most;
};

function describeRun(name: string, run: DrillRun): string {
  const s = run.score;
  const skids = onsets(run)
    .map((e) => `${e.type}${e.direction > 0 ? 'L' : 'R'}@${e.time.toFixed(2)}`)
    .join(' ');
  const peak = Math.max(...run.states.map((x) => Math.abs(x.bodySlipAngle)));
  return `drill 7, ${name}: ${s.total.toFixed(1)} (${run.result.outcome}, ${run.result.reason}), peak slip ${deg(peak).toFixed(1)}°, skids ${skids || 'none'}, overcorrections ${overcorrections(run).length}`;
}

/** The lane changes the physics is tried with: brisk enough to clear the cones at 70 km/h. */
const SWERVES: readonly LaneChange[] = [
  { amplitudeDeg: 80, period: 2.3 },
  { amplitudeDeg: 80, period: 3 },
  { amplitudeDeg: 95, period: 2.3 },
  { amplitudeDeg: 95, period: 3 },
];

/** Counter-steers that are too large or held too long. */
const OVERCORRECTIONS = [
  { gain: 1.5, hold: 0.6 },
  { gain: 2, hold: 0.4 },
  { gain: 2, hold: 0.8 },
] as const;

describe('drill 7, overcorrection, scored on recorded runs of the model', () => {
  it('correct technique (straighten as the car straightens) completes and outscores overcorrecting', async () => {
    const swerve = SWERVES[0] as LaneChange;
    const correct = await runDrill(laneChangeDriver(swerve, 'straighten'));
    const wrong = await runDrill(laneChangeDriver(swerve, { gain: 2, hold: 0.8 }));
    process.stdout.write(`${describeRun('straighten', correct)}\n`);
    process.stdout.write(`${describeRun('overcorrect', wrong)}\n`);

    expect(correct.result.outcome).toBe('completed');
    expect(correct.result.reason).toBe('crossedLine');
    expect(correct.result.objectsHit).toEqual([]);
    expect(correct.result.markersCrossed.map((m) => m.marker)).toEqual(
      expect.arrayContaining([OVERCORRECTION_CUE_MARKER, OVERCORRECTION_FINISH_MARKER]),
    );
    // In the left lane, on the paving.
    expect(widest(correct)).toBeLessThan(TRAINING_WIDTHS.lane / 2 - 1);
    // A rear skid the driver caught: recovered, no second skid, every check in full.
    expect(onsets(correct).some((e) => e.type === 'rear')).toBe(true);
    expect(overcorrections(correct)).toEqual([]);
    expect(correct.events.some((e) => e.kind === 'recovery')).toBe(true);
    expect(check(correct, 'straightenAsCarRecovers')).toBe(1);
    expect(check(correct, 'steerTowardIntendedPath')).toBe(1);
    expect(component(correct, 'overcorrection')).toBe(1);
    expect(correct.score.total).toBeGreaterThan(85);

    // The held counter-steer swings the tail the other way: detected and scored down.
    expect(overcorrections(wrong).length).toBeGreaterThan(0);
    expect(check(wrong, 'straightenAsCarRecovers')).toBeLessThan(0.5);
    expect(component(wrong, 'overcorrection')).toBeLessThan(1);
    expect(wrong.feedback.map((l) => l.key)).toContain('checks.straightenAsCarRecovers');
    // Clearly higher: by more than the whole outcome component.
    expect(correct.score.total - wrong.score.total).toBeGreaterThan(20);
  }, 120_000);

  it('the physics makes the rear slide and the fishtail across lane changes and counter-steers (W18)', async () => {
    const lines: string[] = [];
    for (const swerve of SWERVES) {
      const name = `${swerve.amplitudeDeg}° over ${swerve.period} s`;
      const correct = await runDrill(laneChangeDriver(swerve, 'straighten'));
      lines.push(describeRun(`${name}, straighten`, correct));
      // The lane change slides the rear (the first skid), the correct catch ends it without a
      // second one, and the run completes in the left lane.
      const first = onsets(correct)[0];
      expect(first?.type, name).toBe('rear');
      expect(overcorrections(correct), name).toEqual([]);
      expect(correct.result.outcome, name).toBe('completed');
      for (const over of OVERCORRECTIONS) {
        const wrong = await runDrill(laneChangeDriver(swerve, over));
        const label = `${name}, counter-steer x${over.gain} held ${over.hold} s`;
        lines.push(describeRun(label, wrong));
        // The same first rear skid, then a skid the other way: the coach's overcorrection.
        expect(onsets(wrong)[0]?.type, label).toBe('rear');
        expect(onsets(wrong)[0]?.direction, label).toBe(first?.direction);
        const second = overcorrections(wrong)[0];
        expect(second, label).toBeDefined();
        const swing = onsets(wrong).find((e) => e.skid === second?.skid);
        expect(swing?.direction, label).toBe(-(first?.direction ?? 0));
        expect(wrong.score.total, label).toBeLessThan(correct.score.total - 10);
        // It hits the cones (56 to 77 before the cap): every failed run is capped (R51).
        expect(wrong.result.outcome, label).toBe('failed');
        expect(wrong.score.total, label).toBeLessThanOrEqual(DRILL_FAILED_TOTAL_CAP);
      }
    }
    process.stdout.write(`${lines.join('\n')}\n`);
  }, 600_000);

  it('the drill sets speed, place and aids only: a gentle lane change makes no skid', async () => {
    // The same drill and the same correct driver with a gentler lane change: the tires keep up,
    // nothing slides, and the run completes with every skid mark in full (prevention, R30). The
    // drill never steers or brakes for the driver (Product Rule 1).
    const gentle = await runDrill(laneChangeDriver({ amplitudeDeg: 55, period: 3 }, 'straighten'));
    process.stdout.write(`${describeRun('gentle lane change', gentle)}\n`);
    expect(onsets(gentle)).toEqual([]);
    expect(gentle.result.outcome).toBe('completed');
    expect(gentle.states.every((s) => s.input.brake === 0 && s.input.throttle === 0)).toBe(true);
  }, 120_000);
});

/**
 * The drill's reference input trace (issue #51), from the correct driver (the first lane change, straightened as the car straightens): written to
 * src/scenarios/referenceTraces/ only with WRITE_REFERENCE_TRACES=1
 * (scripts/generate-reference-traces.sh); referenceTraces.test.ts drives it again and scores it.
 */
describe.runIf(WRITE_REFERENCE_TRACES)('drill 7, reference trace', () => {
  it('writes the correct technique', async () => {
    // Steering rate limited as a person's hands are (REFERENCE_STEER_RATE): the scripted driver
    // switches from its planned sine to path-following in one step when the car starts to slide.
    const run = await runRecordedDrill(
      drill,
      steerRateLimited(laneChangeDriver(SWERVES[0] as LaneChange, 'straighten')),
    );
    expect(run.result.outcome).toBe('completed');
    writeReferenceTrace(drill.id, SINGLE_PART_ID, run.record);
  }, 120_000);
});
