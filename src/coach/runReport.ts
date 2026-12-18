/**
 * Everything the post-run screen (#48) shows about a finished drill run, from its replay record:
 * the run result (src/scenarios/run.ts), the coach events (./events.ts), the score (./score.ts)
 * and the feedback lines (./feedback.ts). Pure: a stored replay gives the same report as the run
 * that just ended.
 */

import { runResult, type RunResult, type RunResultError } from '../scenarios/run';
import type { Scenario } from '../scenarios/types';
import { detectEvents, type CoachEvent } from './events';
import { feedbackLines, type FeedbackLine } from './feedback';
import type { ReplayRecord } from './replay';
import { scoreRun, type ScoreBreakdown, type ScoreOptions } from './score';

export interface RunReport {
  result: RunResult;
  events: CoachEvent[];
  /** Null for a scenario without scoring hooks (free drive). */
  score: ScoreBreakdown | null;
  feedback: FeedbackLine[];
}

export type RunReportBuild = { ok: true; report: RunReport } | RunResultError;

/**
 * The report of one run of `scenario`, scored with the drill's own options (weights, check
 * weights, calibration). Fails when the record does not belong to the scenario (`runResult`).
 */
export function runReport(
  scenario: Scenario,
  record: ReplayRecord,
  options: Readonly<ScoreOptions> = {},
): RunReportBuild {
  const built = runResult(scenario, record);
  if (!built.ok) return built;
  const events = detectEvents(record, options.coach);
  const score = scoreRun(scenario, record, built.result.outcome, { ...options, events });
  return {
    ok: true,
    report: { result: built.result, events, score, feedback: feedbackLines(events, score) },
  };
}
