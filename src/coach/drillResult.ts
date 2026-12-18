/**
 * The result of a drill of several parts (drill 1: the same stop on dry, then on snow; owner-review
 * R38): one shared run report per part (`drillRunReport`, ./drillReport.ts) and the drill's score.
 * The parts run in order, the drill goes on only after a part completes, and it scores the mean of
 * its parts, a part not run counting 0, so a drill abandoned after a failed part never scores as if
 * it had been passed. A drill of one part scores as its one run.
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
  /** 0..100: the mean of the parts' totals over all the drill's parts (a part not run is 0). */
  total: number;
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
  const sum = parts.reduce((s, p) => s + p.report.score.total, 0);
  return {
    drillId: drill.id,
    parts: parts.map((p) => ({ ...p })),
    finished,
    outcome:
      finished && parts.every((p) => p.report.result.outcome === 'completed')
        ? 'completed'
        : 'failed',
    total: sum / drill.parts.length,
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
