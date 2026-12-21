/**
 * The result of a drill of several parts (drill 1: the same stop on dry, then on snow; owner-review
 * R38): one shared run report per part (`drillRunReport`, ./drillReport.ts) and the drill's score.
 * The parts run in order, the drill goes on only after a part completes, and it scores the mean of
 * its parts, a part not run counting 0, so a drill abandoned after a failed part never scores as if
 * it had been passed. A failed drill scores at most the drill's `failedTotalCap`, as a failed run
 * does (owner-review R51). A drill of one part scores as its one run.
 *
 * A thin wrapper: each part is reported exactly as a one-part drill's run is, with the drill's
 * scoring options and the part's own reference stopping distance (`DrillPart`). Pure: reads the
 * drill's data and each part's replay record, so a stored replay gives the same result. The
 * post-run screen (#48) reads it from the session (`DriveSession.drillResult`, src/app/session.ts).
 */

import type { DrillEntry, DrillPart } from '../scenarios/drills';
import type { RunOutcome } from '../scenarios/types';
import { STRINGS } from '../ui/strings';
import { drillRunReport, type DrillRunReport } from './drillReport';
import type { ReplayRecord } from './replay';

/** One part of a drill, run and reported. */
export interface DrillPartResult {
  /** `DrillPart.id`. */
  partId: string;
  report: DrillRunReport;
}

/** A drill run: its parts so far and its score. */
export interface DrillResult {
  drillId: string;
  /** The parts run, in order (a prefix of the drill's parts). */
  parts: DrillPartResult[];
  /** Every part was run. */
  finished: boolean;
  /** Completed when every part was run and completed, else failed. */
  outcome: RunOutcome;
  /**
   * 0..100: the mean of the parts' totals over all the drill's parts (a part not run is 0), capped
   * at the drill's `failedTotalCap` when the drill failed (owner-review R51).
   */
  total: number;
  /**
   * Set when the drill failed and its cap lowered the mean: the cap and what the drill would have
   * scored without any cap (the mean of the parts' uncapped totals). Null otherwise.
   */
  failedTotalCap: { cap: number; uncappedTotal: number } | null;
}

export type DrillPartBuild = { ok: true; part: DrillPartResult } | { ok: false; message: string };

/** Reports part `index` of a drill from its replay (encoded, as the worker posts it, or decoded). */
export function reportDrillPart(
  drill: DrillEntry,
  index: number,
  replay: ArrayBuffer | ReplayRecord,
): DrillPartBuild {
  const part = drill.parts[index];
  if (part === undefined) return { ok: false, message: `drill "${drill.id}" has no part ${index}` };
  const reference = part.stoppingDistanceReference;
  const built = drillRunReport(
    {
      scenario: drill.scenario,
      scoreOptions:
        reference === undefined
          ? drill.scoreOptions
          : { ...drill.scoreOptions, stoppingDistanceReference: reference },
    },
    replay,
  );
  if (!built.ok) return built;
  return { ok: true, part: { partId: part.id, report: built.report } };
}

/**
 * The part to run after `done` (the parts run so far, in order), or null when the drill is over:
 * every part was run, or the last one failed.
 */
export function nextDrillPart(
  drill: DrillEntry,
  done: readonly DrillPartResult[],
): DrillPart | null {
  const last = done[done.length - 1];
  if (last !== undefined && last.report.result.outcome !== 'completed') return null;
  return drill.parts[done.length] ?? null;
}

/** The drill's result from the parts run so far. */
export function drillResult(drill: DrillEntry, done: readonly DrillPartResult[]): DrillResult {
  const parts = done.slice(0, drill.parts.length);
  const finished = parts.length === drill.parts.length;
  const outcome: RunOutcome =
    finished && parts.every((p) => p.report.result.outcome === 'completed')
      ? 'completed'
      : 'failed';
  const mean = parts.reduce((s, p) => s + p.report.score.total, 0) / drill.parts.length;
  // A part's cap alone does not hold the drill to it: a completed dry part at 95 and a failed snow
  // part capped at 60 average 77.5. A failed drill is held to the same cap as a failed run.
  const cap = drill.scoreOptions.failedTotalCap;
  const capped = outcome === 'failed' && cap !== undefined && mean > cap;
  return {
    drillId: drill.id,
    parts: parts.map((p) => ({ ...p })),
    finished,
    outcome,
    total: capped ? cap : mean,
    failedTotalCap: capped
      ? {
          cap,
          uncappedTotal:
            parts.reduce(
              (s, p) => s + (p.report.score.failedTotalCap?.uncappedTotal ?? p.report.score.total),
              0,
            ) / drill.parts.length,
        }
      : null,
  };
}

/**
 * The stopping distances of a finished drill of several parts, side by side ("Stopping distance:
 * dry 12 m, packed snow 27 m."), or null when it has one part or a part has no stop.
 */
export function stoppingDistancesLine(result: DrillResult): string | null {
  if (!result.finished || result.parts.length < 2) return null;
  const stops: { name: string; metres: number }[] = [];
  for (const part of result.parts) {
    const metres = part.report.score.stoppingDistance;
    if (metres === null) return null;
    stops.push({ name: STRINGS.drillRun.partName[part.partId] ?? part.partId, metres });
  }
  return STRINGS.drillRun.stoppingDistances(stops);
}

/** One stop of a drill of several parts, for the side-by-side comparison (issue #167). */
export interface ComparedStop {
  /** `DrillPart.id`. */
  partId: string;
  /** Stopping distance from where braking began to the stop, m (`ScoreBreakdown.stoppingDistance`). */
  metres: number;
  /** The distance the drill allows for the part, m, or null (`ScoreBreakdown.stoppingReference`). */
  reference: number | null;
  /** Speed where braking began, m/s, or null (`ScoreBreakdown.stoppingStartSpeed`). */
  startSpeed: number | null;
}

/** The stops of a finished drill of several parts, side by side, and how they compare. */
export interface StopComparison {
  /** In the drill's part order. */
  stops: ComparedStop[];
  /** The last stop's distance over the first's (drill 1: packed snow over dry). */
  ratio: number;
  /**
   * The same ratio with the last stop brought to the first stop's speed at braking, or null when
   * a speed is missing: the last distance times (first speed / last speed) squared, over the first
   * distance. Braking distance grows with the square of the speed at a steady deceleration, so this
   * compares the surfaces rather than how fast the driver arrived (owner-review R60).
   */
  sameSpeedRatio: number | null;
}

/**
 * The stops of a finished drill of several parts (drill 1: dry, then packed snow), with the ratio
 * of the last to the first, or null when the drill has one part, was not finished, or a part has
 * no stop. The distances are the score's: from where braking began to the stop.
 */
export function stopComparison(result: DrillResult): StopComparison | null {
  if (!result.finished || result.parts.length < 2) return null;
  const stops: ComparedStop[] = [];
  for (const part of result.parts) {
    const metres = part.report.score.stoppingDistance;
    if (metres === null || !(metres > 0)) return null;
    stops.push({
      partId: part.partId,
      metres,
      reference: part.report.score.stoppingReference ?? null,
      startSpeed: part.report.score.stoppingStartSpeed ?? null,
    });
  }
  const first = stops[0] as ComparedStop;
  const last = stops[stops.length - 1] as ComparedStop;
  const sameSpeedRatio =
    first.startSpeed !== null && last.startSpeed !== null && last.startSpeed > 0
      ? (last.metres * (first.startSpeed / last.startSpeed) ** 2) / first.metres
      : null;
  return { stops, ratio: last.metres / first.metres, sameSpeedRatio };
}
