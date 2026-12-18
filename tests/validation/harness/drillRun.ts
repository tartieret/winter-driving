/**
 * A drill run of the model, recorded as the worker records it and judged as the app judges it:
 * the drill's scenario driven through its Rapier world and run rules (./scenarioDrive.ts), the
 * quantised input of every step, 60 Hz snapshots and run events in a replay record
 * (src/worker/recorder.ts), then the shared report of the registered drill from the encoded
 * record alone (`drillRunReport`, src/coach/drillReport.ts): run result, coach events, score and
 * feedback lines.
 *
 * TEST CODE, NEVER SHIPPED.
 */

import { drillRunReport, type ReportedDrill } from '../../../src/coach/drillReport';
import type { CoachEvent } from '../../../src/coach/events';
import type { FeedbackLine } from '../../../src/coach/feedback';
import { decodeReplay, quantiseInput, type ReplayRecord } from '../../../src/coach/replay';
import type { ScoreBreakdown } from '../../../src/coach/score';
import type { DriverInput, VehicleState } from '../../../src/physics/types';
import { VEHICLE_STEP } from '../../../src/physics/vehicle';
import type { RunResult } from '../../../src/scenarios/run';
import type { Scenario } from '../../../src/scenarios/types';
import { encodeInto, isSnapshotStep, ReplayRecorder } from '../../../src/worker/recorder';
import { STATE_SLOT_COUNT } from '../../../src/worker/stateCodec';
import type { InputSource } from './inputs';
import { driveScenario } from './scenarioDrive';

/** A recorded and judged drill run. */
export interface RecordedDrillRun {
  record: ReplayRecord;
  result: RunResult;
  score: ScoreBreakdown;
  events: CoachEvent[];
  feedback: FeedbackLine[];
  /** The state after every step. */
  states: VehicleState[];
}

/**
 * Drives `drill` with `input` until its run rules end the run (at the latest one second past its
 * time limit), records it as the worker does, and judges the record. Throws when the run rules did
 * not end the run.
 */
export async function runRecordedDrill(
  drill: ReportedDrill,
  input: InputSource,
): Promise<RecordedDrillRun> {
  const scenario = drill.scenario as Scenario;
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
    duration: (scenario.run.timeLimit ?? 60) + 1,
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
  const decoded = decodeReplay(buffer);
  if (!decoded.ok) throw new Error(decoded.error.message);
  const { result, score, events, feedback } = built.report;
  return { record: decoded.record, result, score, events, feedback, states };
}
