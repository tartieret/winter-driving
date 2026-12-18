/**
 * A scenario run's end reasons, run events and result record (docs/spec.md, section 6.1; issue #35).
 *
 * The worker's run monitor (`src/worker/runRules.ts`) checks the scenario's run rules after every
 * physics step and reports what happened as run events, which the worker posts (`runEvent`) and
 * records in the replay (`src/coach/replay.ts`). When a rule ends the run, the worker posts
 * `runEnd` with one of `RUN_END_REASONS`, then the encoded replay. `runResult` builds the result from
 * that replay record and the scenario, so the post-run screen (#48) and the scoring (#46) read the
 * same record whether the run just ended or was loaded from storage.
 *
 * Product Rule 1: nothing here acts on the car. The run rules only watch the state the physics
 * produced.
 */

import type { ReplayEvent, ReplayRecord } from '../coach/replay';
import type { EndCondition, RunOutcome, Scenario, ScenarioObject } from './types';

/** Why a run ended (`RunEndMessage.reason`, `ReplayEnd.reason`). */
export const RUN_END_REASONS = [
  /** A `stopped` end condition. */
  'stopped',
  /** A `crossedLine` end condition. */
  'crossedLine',
  /** A `leftRoad` end condition. */
  'leftRoad',
  /** A `collision` end condition. */
  'collision',
  /** The run rules' time limit. */
  'timeLimit',
  /** The worker's recording cap (`MAX_RECORDED_STEPS`, src/worker/recorder.ts). */
  'recordLimit',
] as const satisfies readonly (EndCondition['kind'] | 'timeLimit' | 'recordLimit')[];
export type RunEndReason = (typeof RUN_END_REASONS)[number];

/**
 * Kinds of the run events the scenario runtime posts (`RunEventMessage.kind`). All but `runStart`
 * are recorded in the replay, in step order, before the run's end.
 */
export const RUN_EVENT = {
  /** The run started (posted on `start`, time 0; not recorded: the replay starts there). */
  runStart: 'runStart',
  /**
   * The car's centre of gravity crossed a marker in the direction of increasing station, within
   * the marker's offsets. Value: the marker's index in `Scenario.markers`.
   */
  markerCrossed: 'markerCrossed',
  /**
   * The car's body started touching an object (spec 6.3). Value: the object's index in
   * `Scenario.objects`.
   */
  collision: 'collision',
  /**
   * The end condition that ended the run, posted just before `runEnd`. Value: its index in
   * `Scenario.run.endConditions`. Absent when the time limit or the recording cap ended the run.
   */
  endCondition: 'endCondition',
} as const;

/**
 * Outcome of a run that no end condition ended. Reaching the time limit or the recording cap
 * without meeting a "completed" condition fails a drill (owner-review R29). Free drive has no
 * outcome to speak of and reports the same.
 */
export const OUTCOME_WITHOUT_CONDITION: RunOutcome = 'failed';

/** A marker crossing during the run. */
export interface MarkerCrossing {
  /** The marker's id. */
  marker: string;
  /** Simulation time, s. */
  time: number;
}

/** An object the car's body hit during the run. */
export interface ObjectHit {
  /** Index in `Scenario.objects`. */
  objectIndex: number;
  object: ScenarioObject['kind'];
  /** Simulation time, s. */
  time: number;
}

/**
 * The result of one run, for the scoring (#46) and the post-run screen (#48). Plain data, built
 * by `runResult` from the run's replay record.
 */
export interface RunResult {
  /** `Scenario.id` of the scenario that was run. */
  scenarioId: string;
  /** Why the run ended. */
  reason: RunEndReason;
  /** Completed or failed: the outcome of the end condition met (spec 8.4, outcome). */
  outcome: RunOutcome;
  /** The end condition that ended the run and its index, or null (time limit, recording cap). */
  endCondition: { index: number; condition: EndCondition } | null;
  /** Simulation time at the end, s (the run's duration: it starts at 0). */
  time: number;
  /** Physics step at the end. */
  step: number;
  /** Marker crossings, in order. */
  markersCrossed: MarkerCrossing[];
  /** Objects hit, in order. */
  objectsHit: ObjectHit[];
  /** Every event of the record, in order, including kinds the runtime does not post. */
  events: ReplayEvent[];
}

export type RunResultError = { ok: false; message: string };
export type RunResultBuild = { ok: true; result: RunResult } | RunResultError;

function isRunEndReason(reason: string): reason is RunEndReason {
  return (RUN_END_REASONS as readonly string[]).includes(reason);
}

/** The value of an index event, or null when it is not a valid index below `length`. */
function indexValue(event: ReplayEvent, length: number): number | null {
  const v = event.value;
  return v !== undefined && Number.isInteger(v) && v >= 0 && v < length ? v : null;
}

/**
 * The result of a run from its replay record (decoded with `decodeReplay`) and the scenario it ran.
 * Fails when the record does not belong to the scenario or does not hold what the runtime records
 * (an unknown end reason, an end condition that does not match the reason, an event index out of
 * range): a record from storage is untrusted.
 *
 * The events name markers, objects and end conditions by index, so `scenario` must be the data the
 * run used: the replay header carries the scenario's id, not a version of its content. A stored
 * replay of a drill whose data changed since would be read against the new data (owner-review R29).
 */
export function runResult(scenario: Readonly<Scenario>, record: ReplayRecord): RunResultBuild {
  const fail = (message: string): RunResultError => ({ ok: false, message });
  if (record.header.scenarioId !== scenario.id) {
    return fail(`record of scenario "${record.header.scenarioId}", not "${scenario.id}"`);
  }
  const reason = record.end.reason;
  if (!isRunEndReason(reason)) return fail(`unknown end reason "${reason}"`);

  const markersCrossed: MarkerCrossing[] = [];
  const objectsHit: ObjectHit[] = [];
  let endCondition: RunResult['endCondition'] = null;
  for (const event of record.events) {
    switch (event.kind) {
      case RUN_EVENT.markerCrossed: {
        const i = indexValue(event, scenario.markers.length);
        if (i === null) return fail(`markerCrossed with no marker ${String(event.value)}`);
        markersCrossed.push({
          marker: (scenario.markers[i] as { id: string }).id,
          time: event.time,
        });
        break;
      }
      case RUN_EVENT.collision: {
        const i = indexValue(event, scenario.objects.length);
        if (i === null) return fail(`collision with no object ${String(event.value)}`);
        objectsHit.push({
          objectIndex: i,
          object: (scenario.objects[i] as ScenarioObject).kind,
          time: event.time,
        });
        break;
      }
      case RUN_EVENT.endCondition: {
        const i = indexValue(event, scenario.run.endConditions.length);
        if (i === null || endCondition !== null) {
          return fail(`endCondition ${String(event.value)} is not one end condition`);
        }
        endCondition = { index: i, condition: scenario.run.endConditions[i] as EndCondition };
        break;
      }
    }
  }
  const byCondition = reason !== 'timeLimit' && reason !== 'recordLimit';
  if (byCondition !== (endCondition !== null)) {
    return fail(`end reason "${reason}" without its end condition event`);
  }
  if (endCondition !== null && endCondition.condition.kind !== reason) {
    return fail(
      `end reason "${reason}" but condition ${endCondition.index} is "${endCondition.condition.kind}"`,
    );
  }
  return {
    ok: true,
    result: {
      scenarioId: scenario.id,
      reason,
      outcome: endCondition?.condition.outcome ?? OUTCOME_WITHOUT_CONDITION,
      endCondition,
      time: record.end.time,
      step: record.end.step,
      markersCrossed,
      objectsHit,
      events: record.events.map((e) => ({ ...e })),
    },
  };
}
