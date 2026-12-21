/**
 * The drill registry: the drills the app lists (drill select, #31) and runs (issue #35). The one
 * registry of the app: src/app/drills.ts only joins it with the planned drills to show "Coming
 * soon" for the drills not in yet.
 *
 * An entry is data: the drill's id, the key of its title in src/ui/strings.ts (spec 8.5: no
 * user-facing text here), its scenario and its success criteria, derived from the scenario's run
 * rules and scoring hooks so they can never disagree with what the worker enforces. Drills 1 to 7
 * add their entries to `DRILL_SOURCES` as their scenarios land (#36 to #43), with the scenario id
 * and title key that `PLANNED_DRILLS` (src/app/drills.ts, owner review R28) gives them, and the
 * drill's scoring options (`ScoreOptions`, src/coach/score.ts) when it needs more than the
 * defaults. A drill may have several parts, runs of its scenario from different start states
 * (`DrillPart`; drill 1: the same stop on dry, then on snow; owner review R38).
 *
 * `createDrillRegistry` checks every entry once, when the app loads: the scenario passes
 * `validateScenario`, is a drill, and can be completed.
 */

import { referenceTraceError } from '../coach/referenceTrace';
import { DRILL_FAILED_TOTAL_CAP, type ScoreOptions } from '../coach/score';
import type { ReferenceInputTrace } from '../coach/telemetry';
import type { DrillTitleKey } from '../ui/strings';
import { absOffDrillSource } from './absOffDrill';
import { FEEL_THE_GRIP } from './drill1FeelTheGrip';
import { absStopDrillSource } from './drill2AbsStop';
import { hillStartDrillSource } from './drill4HillStart';
import { understeerDrillSource } from './drill5Understeer';
import { liftOffDrillSource } from './drill6LiftOff';
import { overcorrectionDrillSource } from './drill7Overcorrection';
import { REFERENCE_TRACES } from './referenceTraces';
import type { EndCondition, Scenario, ScoringHooks, StartState, StationRange } from './types';
import { formatScenarioErrors, validateScenario } from './validate';

/** What passing a drill takes, read off its scenario (spec 6.1 and 8.4). */
export interface SuccessCriteria {
  /** End conditions that complete the run (at least one). */
  completeWhen: EndCondition[];
  /** End conditions that fail the run. */
  failWhen: EndCondition[];
  /**
   * Time limit, s, or null. Reaching it without a completing condition fails the run
   * (`OUTCOME_WITHOUT_CONDITION`, ./run.ts).
   */
  timeLimit: number | null;
  /** The drill's safe speed, m/s, over `safeSpeedZone` (prevention, spec 8.4). */
  safeSpeed: number;
  safeSpeedZone: StationRange;
  /** The technique checks the drill scores. */
  techniqueChecks: ScoringHooks['techniqueChecks'];
}

/**
 * One part of a drill: a run of the drill's scenario from its own start state. Most drills are one
 * part, from the scenario's start. A drill of several parts (drill 1: the same stop on dry, then on
 * snow) runs them in order, each a run of its own (a `reset` to the part's start), and goes on to
 * the next part only when a part completes. Nothing here acts on the car during a run: a part sets
 * where the car starts, as the scenario's start does (Product Rule 1).
 */
export interface DrillPart {
  /** Identifier, unique in the drill (also the key of the part's label in src/ui/strings.ts). */
  readonly id: string;
  /** Where, how fast and with which aids the part starts; it must pass as the scenario's start. */
  readonly start: Readonly<StartState>;
  /**
   * Reference stopping distance of the part, m (> 0), for the score's outcome
   * (`ScoreOptions.stoppingDistanceReference`, src/coach/score.ts), or undefined for none.
   */
  readonly stoppingDistanceReference?: number;
  /**
   * The part's reference input trace (spec 8.3; issue #51), drawn under the driver's inputs in the
   * replay's telemetry strip (src/ui/telemetry.ts), or undefined for none. A drill of one part
   * that has a trace lists its part (id `SINGLE_PART_ID`, the scenario's start) to carry it.
   */
  readonly referenceTrace?: ReferenceInputTrace;
  /**
   * Id of the visible marker the part brakes at (its stop line), or undefined for none. A drill
   * whose parts brake at lines of their own (drill 1: the dry lane's, then the snow lane's) shows
   * where an earlier part stopped on a later part's lane (issue #167; src/coach/stopMarks.ts).
   * Render only: nothing reads it back into the run (Product Rule 1).
   */
  readonly stopLine?: string;
}

/** The id of the one part of a drill that lists no parts. */
export const SINGLE_PART_ID = 'run';

/** One drill as the app lists it. */
export interface DrillEntry {
  /** The drill's id: its scenario's id. */
  readonly id: string;
  /** Key of the drill's title in src/ui/strings.ts (`STRINGS.drills.planned`). */
  readonly titleKey: DrillTitleKey;
  /** The validated scenario the worker loads (`loadScenario`). */
  readonly scenario: Readonly<Scenario>;
  readonly successCriteria: Readonly<SuccessCriteria>;
  /**
   * The drill's parts, in order, at least one. The first part's start is the scenario's start, so
   * a restart of the loaded scenario restarts the drill.
   */
  readonly parts: readonly DrillPart[];
  /**
   * The drill's scoring options (`scoreRun`, src/coach/score.ts): its source's, with the failed
   * run cap every drill has (`DRILL_FAILED_TOTAL_CAP`, owner-review R51).
   */
  readonly scoreOptions: Readonly<ScoreOptions>;
}

/** A drill as written in the list: its scenario and the key of its title. */
export interface DrillSource {
  scenario: Scenario;
  /** Key of the drill's title in `STRINGS.drills.planned` (src/ui/strings.ts). */
  titleKey: DrillTitleKey;
  /**
   * The drill's parts, in order (see `DrillPart`). Omitted: one part, from the scenario's start.
   * Given: the scenario's start is replaced by the first part's.
   */
  parts?: readonly DrillPart[];
  /**
   * The drill's scoring options: check weights, a reference stopping distance, an obstacle zone
   * (`ScoreOptions`, src/coach/score.ts). The defaults when absent. A part's own reference
   * stopping distance (`DrillPart`) replaces the one given here for that part. The registry adds
   * the failed run cap (`DRILL_FAILED_TOTAL_CAP`, owner-review R51) unless the source gives one.
   */
  scoreOptions?: ScoreOptions;
}

/** The drills, in the order the drill select lists them. */
export interface DrillRegistry {
  /** Every drill, in order. */
  readonly drills: readonly DrillEntry[];
  /** The drill with this id, or undefined. */
  get(id: string): DrillEntry | undefined;
}

/** The success criteria of a drill scenario; throws for a scenario that is not a drill. */
export function successCriteria(scenario: Readonly<Scenario>): SuccessCriteria {
  const scoring = scenario.scoring;
  if (scenario.kind !== 'drill' || scoring === null) {
    throw new Error(`scenario "${scenario.id}" is not a drill`);
  }
  const conditions = scenario.run.endConditions;
  return {
    completeWhen: conditions.filter((c) => c.outcome === 'completed').map((c) => ({ ...c })),
    failWhen: conditions.filter((c) => c.outcome === 'failed').map((c) => ({ ...c })),
    timeLimit: scenario.run.timeLimit,
    safeSpeed: scoring.safeSpeed,
    safeSpeedZone: { ...scoring.safeSpeedZone },
    techniqueChecks: [...scoring.techniqueChecks],
  };
}

/**
 * Builds the registry; throws on a scenario that fails validation, is not a drill, cannot be
 * completed, or repeats an id.
 */
export function createDrillRegistry(sources: readonly DrillSource[]): DrillRegistry {
  const drills: DrillEntry[] = [];
  const byId = new Map<string, DrillEntry>();
  for (const source of sources) {
    const first = source.parts?.[0];
    const validation = validateScenario(
      first === undefined ? source.scenario : { ...source.scenario, start: first.start },
    );
    if (!validation.ok) {
      throw new Error(
        `drill "${String(source.scenario.id)}": ${formatScenarioErrors(validation.errors)}`,
      );
    }
    const scenario = validation.scenario;
    if (byId.has(scenario.id)) throw new Error(`drill "${scenario.id}" listed twice`);
    const criteria = successCriteria(scenario);
    if (criteria.completeWhen.length === 0) {
      // The validator requires it of a drill; checked again because a run without one can only
      // end with `OUTCOME_WITHOUT_CONDITION`, so the drill could never be passed.
      throw new Error(`drill "${scenario.id}" has no end condition that completes it`);
    }
    const entry: DrillEntry = Object.freeze({
      id: scenario.id,
      titleKey: source.titleKey,
      scenario,
      successCriteria: criteria,
      parts: drillParts(scenario, source.parts),
      scoreOptions: Object.freeze({
        failedTotalCap: DRILL_FAILED_TOTAL_CAP,
        ...source.scoreOptions,
      }),
    });
    drills.push(entry);
    byId.set(entry.id, entry);
  }
  return { drills, get: (id) => byId.get(id) };
}

/**
 * The checked parts of a drill: each part's start passes as the scenario's start, ids are unique,
 * and a reference stopping distance is positive. No parts listed: one part from the scenario's
 * start.
 */
function drillParts(scenario: Scenario, parts: readonly DrillPart[] | undefined): DrillPart[] {
  if (parts === undefined) {
    return [Object.freeze({ id: SINGLE_PART_ID, start: scenario.start })];
  }
  if (parts.length === 0) throw new Error(`drill "${scenario.id}" lists no parts`);
  const ids = new Set<string>();
  return parts.map((part) => {
    if (ids.has(part.id)) throw new Error(`drill "${scenario.id}": part "${part.id}" listed twice`);
    ids.add(part.id);
    const reference = part.stoppingDistanceReference;
    if (reference !== undefined && !(reference > 0 && Number.isFinite(reference))) {
      throw new Error(`drill "${scenario.id}": part "${part.id}" stopping reference ${reference}`);
    }
    const checked = validateScenario({ ...scenario, start: part.start });
    if (!checked.ok) {
      throw new Error(
        `drill "${scenario.id}", part "${part.id}": ${formatScenarioErrors(checked.errors)}`,
      );
    }
    const start = checked.scenario.start;
    if (part.stopLine !== undefined && !scenario.markers.some((m) => m.id === part.stopLine)) {
      throw new Error(`drill "${scenario.id}": part "${part.id}" stop line "${part.stopLine}"`);
    }
    if (part.referenceTrace !== undefined) {
      const error = referenceTraceError(part.referenceTrace);
      if (error !== null) {
        throw new Error(`drill "${scenario.id}": part "${part.id}" reference trace: ${error}`);
      }
    }
    return Object.freeze({
      id: part.id,
      start,
      ...(reference === undefined ? {} : { stoppingDistanceReference: reference }),
      ...(part.referenceTrace === undefined ? {} : { referenceTrace: part.referenceTrace }),
      ...(part.stopLine === undefined ? {} : { stopLine: part.stopLine }),
    });
  });
}

/**
 * `source` with the reference input traces of its parts (`traces`, by part id). A drill that lists
 * no parts gets its one part (`SINGLE_PART_ID`, from the scenario's start) to carry its trace.
 * Throws on a trace for a part the drill does not have.
 */
export function withReferenceTraces(
  source: DrillSource,
  traces: Readonly<Record<string, ReferenceInputTrace>> | undefined,
): DrillSource {
  if (traces === undefined) return source;
  const parts = source.parts ?? [{ id: SINGLE_PART_ID, start: source.scenario.start }];
  for (const id of Object.keys(traces)) {
    if (!parts.some((p) => p.id === id)) {
      throw new Error(`drill "${source.scenario.id}": reference trace for no part "${id}"`);
    }
  }
  return {
    ...source,
    parts: parts.map((part) => {
      const trace = traces[part.id];
      return trace === undefined ? part : { ...part, referenceTrace: trace };
    }),
  };
}

/**
 * The drills of the MVP, in order. Drills 1 to 7 add themselves here (#36 to #43), each with its
 * reference input traces (./referenceTraces.ts; issue #51).
 */
export const DRILL_SOURCES: readonly DrillSource[] = [
  FEEL_THE_GRIP,
  absStopDrillSource(),
  absOffDrillSource(),
  hillStartDrillSource(),
  understeerDrillSource(),
  liftOffDrillSource(),
  overcorrectionDrillSource(),
].map((source) => withReferenceTraces(source, REFERENCE_TRACES[source.scenario.id]));

/** The app's drill registry. */
export const DRILLS: DrillRegistry = createDrillRegistry(DRILL_SOURCES);
