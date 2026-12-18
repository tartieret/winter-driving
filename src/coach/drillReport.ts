/**
 * The report of a finished drill run, for the post-run screen (#48): the run result (outcome, end
 * reason, markers and objects; src/scenarios/run.ts), the coach events (./events.ts), the score
 * with the drill's own options (./score.ts) and the feedback lines (./feedback.ts), all built from
 * the replay record the worker posts at the end of the run. A stored replay gives the same report.
 *
 * Pure: reads the record and the drill's data only.
 */

import type { RunResult } from '../scenarios/run';
import { runResult } from '../scenarios/run';
import type { Scenario } from '../scenarios/types';
import type { CoachEvent } from './events';
import { detectEvents } from './events';
import { feedbackLines, type FeedbackLine } from './feedback';
import { decodeReplay, type ReplayRecord } from './replay';
import { scoreRun, type ScoreBreakdown, type ScoreOptions } from './score';

/** What a drill run leaves for the post-run screen. */
export interface DrillRunReport {
  result: RunResult;
  events: CoachEvent[];
  score: ScoreBreakdown;
  feedback: FeedbackLine[];
}

export type DrillRunReportBuild =
  { ok: true; report: DrillRunReport } | { ok: false; message: string };

/** A drill as the report needs it: its scenario and scoring options (`DrillEntry`). */
export interface ReportedDrill {
  scenario: Readonly<Scenario>;
  scoreOptions: Readonly<ScoreOptions>;
}

/**
 * The report of a run of `drill` from its replay (the encoded record the worker posts, or a
 * decoded one). Fails on a record that does not decode or does not belong to the drill.
 */
export function drillRunReport(
  drill: ReportedDrill,
  replay: ArrayBuffer | ReplayRecord,
): DrillRunReportBuild {
  let record: ReplayRecord;
  if (replay instanceof ArrayBuffer) {
    const decoded = decodeReplay(replay);
    if (!decoded.ok) return { ok: false, message: decoded.error.message };
    record = decoded.record;
  } else {
    record = replay;
  }
  const built = runResult(drill.scenario, record);
  if (!built.ok) return built;
  const options = drill.scoreOptions;
  const events = detectEvents(record, options.coach);
  // The scenario is only read; `scoreRun` takes it mutable for its callers' convenience.
  const score = scoreRun(drill.scenario as Scenario, record, built.result.outcome, {
    ...options,
    events,
  });
  if (score === null) return { ok: false, message: `"${drill.scenario.id}" is not a drill` };
  return {
    ok: true,
    report: { result: built.result, events, score, feedback: feedbackLines(events, score) },
  };
}
