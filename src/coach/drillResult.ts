/**
 * The result of a drill: each part's run result and score, and the drill's score (spec 8.4;
 * owner-review R38). A drill of one part scores as that run. A drill of several parts (drill 1:
 * the same stop on dry, then on snow) runs its parts in order, goes on only after a part
 * completes, and scores the mean of its parts, a part not run counting 0, so a drill abandoned
 * after a failed part never scores as if it had been passed.
 *
 * Pure: reads the drill's data and each part's replay record, as the scoring does, so a stored
 * replay gives the same result. The post-run screen (#48) reads it from the session
 * (`DriveSession.drillResult`, src/app/session.ts).
 */

import type { DrillEntry, DrillPart } from '../scenarios/drills';
import { runResult, type RunResult } from '../scenarios/run';
import type { RunOutcome } from '../scenarios/types';
import type { ReplayRecord } from './replay';
import { scoreRun, type ScoreBreakdown } from './score';

/** One part of a drill, run and scored. */
export interface DrillPartResult {
  /** `DrillPart.id`. */
  partId: string;
  result: RunResult;
  score: ScoreBreakdown;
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

/** Scores part `index` of a drill from its decoded replay record. */
export function scoreDrillPart(
  drill: DrillEntry,
  index: number,
  record: ReplayRecord,
): DrillPartBuild {
  const part = drill.parts[index];
  if (part === undefined) return { ok: false, message: `drill "${drill.id}" has no part ${index}` };
  const built = runResult(drill.scenario, record);
  if (!built.ok) return built;
  const reference = part.stoppingDistanceReference;
  const score = scoreRun(drill.scenario, record, built.result.outcome, {
    ...drill.scoreOptions,
    ...(reference === undefined ? {} : { stoppingDistanceReference: reference }),
  });
  if (score === null) return { ok: false, message: `drill "${drill.id}" has no scoring hooks` };
  return { ok: true, part: { partId: part.id, result: built.result, score } };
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
  if (last !== undefined && last.result.outcome !== 'completed') return null;
  return drill.parts[done.length] ?? null;
}

/** The drill's result from the parts run so far. */
export function drillResult(drill: DrillEntry, done: readonly DrillPartResult[]): DrillResult {
  const parts = done.slice(0, drill.parts.length);
  const finished = parts.length === drill.parts.length;
  const sum = parts.reduce((s, p) => s + p.score.total, 0);
  return {
    drillId: drill.id,
    parts: parts.map((p) => ({ ...p })),
    finished,
    outcome:
      finished && parts.every((p) => p.result.outcome === 'completed') ? 'completed' : 'failed',
    total: sum / drill.parts.length,
  };
}
