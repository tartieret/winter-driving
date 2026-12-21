/**
 * The coaching text of a drill and of a finished run (spec 8.1 and 8.5; owner-review R34): the
 * drill prompts, off in free drive, and the post-run feedback lines picked from the run's coach
 * events (src/coach/events.ts) and score breakdown (src/coach/score.ts). The post-run screen (#48)
 * only renders what `feedbackLines` returns.
 *
 * Pure: reads its arguments and `STRINGS.coach` (src/ui/strings.ts), where every message cites its
 * source.
 *
 * ## Which lines, in which order
 *
 * 1. **What happened** (`info`): one line per kind of skid the coach found, in the order found. In
 *    a drill that scores `pressAndHoldWithAbs` (drill 2) the front skid line is
 *    `frontSkidAbsStop`, which repeats press and hold instead of naming braking while steering.
 * 2. **What to work on** (`fix`), most points lost first:
 *    - each technique check of the drill that lost at least `minLostPoints` of the run's 100: its
 *      instruction (`STRINGS.coach.checks`, or `checksWithAbs` in a run with ABS on). Worded as what to do, so it reads right when the
 *      driver never did the action the drill teaches (the check then scores 0);
 *    - overcorrection, pumping: from the events, unless a check already says the same
 *      (`straightenAsCarRecovers`, `noAbsPumping`); shown even without a score (free drive);
 *    - prevention (only when the car reached the safe-speed zone), reaction time (not in a drill
 *      that scores `pressAndHoldWithAbs`: its line asks to ease off) and smoothness, when they
 *      lost `minLostPoints`;
 *    - outcome: a failed run, or, for a completed run, a stop longer than the drill's reference.
 * 3. **What went right** (`good`): a recovery, when no overcorrection followed one.
 * 4. When nothing is to fix: `allGood`.
 */

import type { ScenarioKind, TechniqueCheckId } from '../scenarios/types';
import { STRINGS, type DrillTitleKey } from '../ui/strings';
import type { CoachEvent } from './events';
import type { ScoreBreakdown, ScoreComponentId } from './score';

type CoachStrings = typeof STRINGS.coach;

/** A message key, as its path under `STRINGS.coach`. */
export type FeedbackKey =
  | `events.${keyof CoachStrings['events'] & string}`
  | `checks.${TechniqueCheckId}`
  | `checksWithAbs.${keyof CoachStrings['checksWithAbs'] & string}`
  | `components.${keyof CoachStrings['components'] & string}`
  | 'allGood';

/** `info`: what happened; `fix`: what to work on; `good`: what went right. */
export type FeedbackTone = 'info' | 'fix' | 'good';

export interface FeedbackLine {
  key: FeedbackKey;
  tone: FeedbackTone;
  text: string;
}

export interface FeedbackOptions {
  /**
   * Points of the run's 100 a check or component must lose for its line to show (calibration,
   * owner-review R34), so a near-perfect part does not crowd out the lesson.
   */
  minLostPoints?: number;
  /**
   * ABS was on for the run (the drill's start aids, which a drill fixes). A check with an ABS
   * wording (`STRINGS.coach.checksWithAbs`) then gets it in place of `checks`: drill 1 scores
   * `progressiveBraking` with ABS on, where the technique is press and hold, not the threshold
   * braking of drill 3. Default false.
   */
  abs?: boolean;
}

/** Default of `FeedbackOptions.minLostPoints` (owner-review R34). */
export const MIN_LOST_POINTS = 0.5;

export interface DrillPrompt {
  /** The technique the drill teaches, in the drill list (src/ui/menus.ts). */
  brief: string;
  /** What to do and when, in the instruction bar as the drill starts (issue #163). */
  steps: string;
  /** Short prompt shown at the drill's action point while it runs (spec 8.1). */
  cue: string;
}

/**
 * The prompt of a drill (spec 8.1: "Drill prompts ..., off in free drive"): null in free drive and
 * for a drill without a title key.
 */
export function drillPrompt(
  kind: ScenarioKind,
  titleKey: DrillTitleKey | null,
): DrillPrompt | null {
  if (kind !== 'drill' || titleKey === null) return null;
  const { brief, steps, cue } = STRINGS.coach.drills[titleKey];
  return { brief, steps, cue };
}

/**
 * The text of a marker's drill prompt (`Marker.prompt`, src/scenarios/types.ts), shown while the
 * drill runs when the car crosses the marker: a drill's key (`STRINGS.coach.drills`) gives its
 * `cue` (drill 2: `absStop`); `<drill key>-<field>` gives another string of that drill's prompt
 * (drill 6: `liftOff-brakeCue`, its brake cue before its cue). Null for a key with no text.
 */
export function markerPromptText(key: string): string | null {
  const [drill, field = 'cue', extra] = key.split('-');
  if (extra !== undefined || drill === undefined || !Object.hasOwn(STRINGS.coach.drills, drill)) {
    return null;
  }
  const prompt = STRINGS.coach.drills[drill as DrillTitleKey] as Readonly<Record<string, string>>;
  if (field === 'brief' || field === 'steps' || !Object.hasOwn(prompt, field)) return null;
  return prompt[field] ?? null;
}

/** The end-of-session message: points to ICBC guidance and DriveBC (concept, risks). */
export function endOfSessionMessage(): CoachStrings['endOfSession'] {
  return STRINGS.coach.endOfSession;
}

function textOf(key: FeedbackKey): string {
  if (key === 'allGood') return STRINGS.coach.allGood;
  const [group, name] = key.split('.') as [string, string];
  const table = STRINGS.coach[
    group as 'events' | 'checks' | 'checksWithAbs' | 'components'
  ] as Readonly<Record<string, string>>;
  const text = table[name];
  if (text === undefined) throw new RangeError(`No coaching text for ${key}`);
  return text;
}

/** The feedback key of a check: its ABS wording when the run had ABS on and it has one. */
function checkKey(id: TechniqueCheckId, abs: boolean): FeedbackKey {
  return abs && id in STRINGS.coach.checksWithAbs
    ? `checksWithAbs.${id as keyof CoachStrings['checksWithAbs']}`
    : `checks.${id}`;
}

interface Candidate {
  key: FeedbackKey;
  lost: number;
}

/**
 * The feedback lines of a finished run, from its coach events and, for a scored drill, its score
 * breakdown (null in free drive). See the module doc for the rules.
 */
export function feedbackLines(
  events: readonly CoachEvent[],
  breakdown: Readonly<ScoreBreakdown> | null,
  options: FeedbackOptions = {},
): FeedbackLine[] {
  const minLost = options.minLostPoints ?? MIN_LOST_POINTS;
  const lines: FeedbackLine[] = [];
  const add = (key: FeedbackKey, tone: FeedbackTone) => {
    if (!lines.some((l) => l.key === key)) lines.push({ key, tone, text: textOf(key) });
  };

  // In a drill that teaches press and hold with ABS (drill 2), braking hard while steering is the
  // technique: its front skid gets a line that does not blame it.
  const absStopDrill =
    breakdown?.techniqueChecks.some((ch) => ch.id === 'pressAndHoldWithAbs') ?? false;
  const frontSkidKey: FeedbackKey = absStopDrill ? 'events.frontSkidAbsStop' : 'events.frontSkid';
  for (const e of events) {
    if (e.kind === 'skidOnset') add(e.type === 'front' ? frontSkidKey : 'events.rearSkid', 'info');
  }

  const fixes: Candidate[] = [];
  const component = (id: ScoreComponentId) => breakdown?.components.find((c) => c.id === id);
  const lostOf = (id: ScoreComponentId) => {
    const c = component(id);
    return c === undefined ? 0 : c.weight - c.points;
  };

  if (breakdown !== null) {
    const technique = component('technique');
    const checkWeight = breakdown.techniqueChecks.reduce((sum, ch) => sum + ch.weight, 0);
    if (technique !== undefined && checkWeight > 0) {
      for (const ch of breakdown.techniqueChecks) {
        const lost = ((1 - ch.score) * ch.weight * technique.weight) / checkWeight;
        if (lost >= minLost) fixes.push({ key: checkKey(ch.id, options.abs ?? false), lost });
      }
    }
  }
  const hasFix = (key: FeedbackKey) => fixes.some((f) => f.key === key);

  if (
    events.some((e) => e.kind === 'overcorrection') &&
    !hasFix('checks.straightenAsCarRecovers')
  ) {
    fixes.push({ key: 'events.overcorrection', lost: lostOf('overcorrection') });
  }
  if (events.some((e) => e.kind === 'pumping') && !hasFix('checks.noAbsPumping')) {
    fixes.push({ key: 'events.pumping', lost: 0 });
  }

  if (breakdown !== null) {
    if (breakdown.zoneSpeed !== null && lostOf('prevention') >= minLost) {
      fixes.push({ key: 'components.prevention', lost: lostOf('prevention') });
    }
    // The reaction-time line asks to ease off; in a press-and-hold drill the technique is to keep
    // pressing, so it is not given there (score.ts does not judge those skids' reaction either).
    const lineIds = absStopDrill
      ? (['smoothness'] as const)
      : (['reactionTime', 'smoothness'] as const);
    for (const id of lineIds) {
      if (lostOf(id) >= minLost) fixes.push({ key: `components.${id}`, lost: lostOf(id) });
    }
    if (breakdown.outcome === 'failed') {
      fixes.push({ key: 'components.failed', lost: lostOf('outcome') });
    } else if (breakdown.stoppingDistance !== null && lostOf('outcome') >= minLost) {
      fixes.push({ key: 'components.stoppingDistance', lost: lostOf('outcome') });
    }
  }

  // Stable sort: equal losses keep the order above (checks, events, components).
  fixes.sort((a, b) => b.lost - a.lost);
  for (const f of fixes) add(f.key, 'fix');

  const overcorrected = events.some((e) => e.kind === 'overcorrection');
  if (!overcorrected && events.some((e) => e.kind === 'recovery')) add('events.recovered', 'good');
  if (fixes.length === 0) add('allGood', 'good');
  return lines;
}
