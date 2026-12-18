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
 * defaults.
 *
 * `createDrillRegistry` checks every entry once, when the app loads: the scenario passes
 * `validateScenario`, is a drill, and can be completed.
 */

import type { ScoreOptions } from '../coach/score';
import type { DrillTitleKey } from '../ui/strings';
import { absStopDrillSource } from './drill2AbsStop';
import { understeerDrillSource } from './drill5Understeer';
import type { EndCondition, Scenario, ScoringHooks, StationRange } from './types';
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

/** One drill as the app lists it. */
export interface DrillEntry {
  /** The drill's id: its scenario's id. */
  readonly id: string;
  /** Key of the drill's title in src/ui/strings.ts (`STRINGS.drills.planned`). */
  readonly titleKey: DrillTitleKey;
  /** The validated scenario the worker loads (`loadScenario`). */
  readonly scenario: Readonly<Scenario>;
  readonly successCriteria: Readonly<SuccessCriteria>;
  /** The drill's scoring options (`scoreRun`, src/coach/score.ts); empty for the defaults. */
  readonly scoreOptions: Readonly<ScoreOptions>;
}

/** A drill as written in the list: its scenario and the key of its title. */
export interface DrillSource {
  scenario: Scenario;
  /** Key of the drill's title in `STRINGS.drills.planned` (src/ui/strings.ts). */
  titleKey: DrillTitleKey;
  /**
   * The drill's scoring options: check weights, a reference stopping distance, an obstacle zone
   * (`ScoreOptions`, src/coach/score.ts). The defaults when absent.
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
    const validation = validateScenario(source.scenario);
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
      scoreOptions: source.scoreOptions ?? {},
    });
    drills.push(entry);
    byId.set(entry.id, entry);
  }
  return { drills, get: (id) => byId.get(id) };
}

/** The drills of the MVP, in order. Drills 1 to 7 add themselves here (#36 to #43). */
export const DRILL_SOURCES: readonly DrillSource[] = [
  absStopDrillSource(),
  understeerDrillSource(),
];

/** The app's drill registry. */
export const DRILLS: DrillRegistry = createDrillRegistry(DRILL_SOURCES);
