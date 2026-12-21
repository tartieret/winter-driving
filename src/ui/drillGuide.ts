/**
 * What a drill asks and how it is scored, in plain words (issue #163, owner-review R58): the
 * instruction bar at the bottom of the view as a drill part starts (`drillBrief`,
 * src/ui/drillPrompts.ts), and the score line of the drill list (`drillScoreSummary`,
 * src/ui/menus.ts).
 *
 * Both read the drill's registry entry (src/scenarios/drills.ts): the start state of each part
 * (speed, aids), the success criteria (safe speed, end conditions, time limit, technique checks)
 * and the scoring options (component and check weights, reference stopping distances, the
 * failed-run cap), with the defaults of src/coach/score.ts where the drill gives none. So the
 * score line always says what `scoreRun` does with that drill; only the words are from
 * src/ui/strings.ts. The technique wording comes from the cited coaching strings
 * (`STRINGS.coach.drills`); the rest is drill instructions and score labels.
 *
 * Pure: no DOM, nothing acts on the car (Product Rule 2).
 */

import { drillPrompt } from '../coach/feedback';
import { SCORE_WEIGHTS, type ScoreWeights } from '../coach/score';
import type { DrillEntry } from '../scenarios/drills';
import { STRINGS } from './strings';
import { speedInUnit, type SpeedUnit } from './units';

/** The instruction bar's text as a drill part starts. */
export interface DrillBrief {
  /** "Part 1 of 2: dry road" in a drill of several parts, else null. */
  part: string | null;
  /** The drill's goal, one sentence. */
  goal: string;
  /** What to do and when: aids switched off, the speed to hold, then the drill's steps. */
  text: string;
}

/** A speed, m/s, as the driver reads it: "50 km/h", "31 mph". */
export function speedText(speed: number, unit: SpeedUnit): string {
  return `${Math.round(speedInUnit(speed, unit))} ${STRINGS.settings.unitNames[unit]}`;
}

/** A part's name, by part id (the id itself when it has none). */
function partName(id: string): string {
  return STRINGS.drillGuide.partNames[id] ?? id;
}

/**
 * The instruction bar of part `partIndex` of `drill` (0: the first), or null when the drill has
 * no such part or no prompt.
 */
export function drillBrief(
  drill: DrillEntry,
  partIndex: number,
  unit: SpeedUnit,
): DrillBrief | null {
  const part = drill.parts[partIndex];
  const prompt = drillPrompt(drill.scenario.kind, drill.titleKey);
  const goal = STRINGS.drillGuide.goals[drill.titleKey];
  if (part === undefined || prompt === null || goal === undefined) return null;
  const aids = part.start.aids;
  const lines: string[] = [];
  const off = STRINGS.drillGuide.aidOff;
  if (!aids.abs) lines.push(off.abs);
  if (!aids.tcs) lines.push(off.tcs);
  if (!aids.esc) lines.push(off.esc);
  if (part.start.speed > 0) {
    const G = STRINGS.drillGuide;
    const keep = G.speedIsSetup.includes(drill.titleKey) ? G.keepSpeedSetup : G.keepSpeed;
    lines.push(keep(speedText(part.start.speed, unit)));
  }
  lines.push(prompt.steps);
  return {
    part:
      drill.parts.length > 1
        ? STRINGS.drillGuide.part(partIndex + 1, drill.parts.length, partName(part.id))
        : null,
    goal,
    text: lines.join(' '),
  };
}

/** The component weights `scoreRun` uses for the drill. */
export function drillWeights(drill: DrillEntry): Readonly<ScoreWeights> {
  return drill.scoreOptions.weights ?? SCORE_WEIGHTS;
}

/** The reference stopping distance each part is scored against, m, or none. */
function stopReferences(drill: DrillEntry): { part: string; metres: number }[] {
  const out: { part: string; metres: number }[] = [];
  for (const part of drill.parts) {
    const metres = part.stoppingDistanceReference ?? drill.scoreOptions.stoppingDistanceReference;
    if (metres !== undefined) out.push({ part: part.id, metres });
  }
  return out;
}

/** "a, b and c" (or "a, b or c"). */
function listText(items: readonly string[], conjunction: string = STRINGS.drillGuide.and): string {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} ${conjunction} ${items.at(-1) as string}`;
}

/** A check's name inside a sentence: the post-run label, starting in lower case. */
function checkName(label: string): string {
  return label.charAt(0).toLowerCase() + label.slice(1);
}

/** The drill's score line: a heading, then one short line per part of the score. */
export interface DrillScoreSummary {
  title: string;
  lines: string[];
}

/**
 * What the drill's score rewards, from its scoring (see the file header): each component with its
 * points, the technique checks and how they weigh, the safe speed and where it applies, the
 * reference stopping distances, how parts combine and the failed-run cap. One line each.
 */
export function drillScoreSummary(drill: DrillEntry, unit: SpeedUnit): DrillScoreSummary {
  const S = STRINGS.drillGuide.score;
  const weights = drillWeights(drill);
  const sentences: string[] = [];
  // A check with an ABS wording gets it when every part runs with ABS on (drill 1).
  const absOn = drill.parts.every((p) => p.start.aids.abs);
  if (weights.technique > 0) {
    const checks = drill.successCriteria.techniqueChecks.map((id) => {
      const label = checkName(STRINGS.postRun.checks[id]);
      const how = absOn ? S.withAbs[id] : undefined;
      const name = how === undefined ? label : `${label} (${how})`;
      const weight = drill.scoreOptions.techniqueWeights?.[id] ?? 1;
      return weight === 1 ? name : S.weighted(name, weight);
    });
    sentences.push(S.technique(weights.technique, listText(checks)));
  }
  if (weights.prevention > 0) {
    const zone = STRINGS.drillGuide.zones[drill.titleKey] ?? '';
    sentences.push(
      S.prevention(weights.prevention, speedText(drill.successCriteria.safeSpeed, unit), zone),
    );
  }
  const skid = weights.reactionTime + weights.smoothness + weights.overcorrection;
  if (skid > 0) sentences.push(S.skidControl(skid));
  if (weights.outcome > 0) {
    const stops = stopReferences(drill);
    const referenceSpeed = drill.scoreOptions.stoppingDistanceReferenceSpeed;
    if (stops.length === 0) {
      sentences.push(S.outcome(weights.outcome));
    } else {
      const texts = stops.map((s) =>
        referenceSpeed !== undefined
          ? S.stopFrom(s.metres, speedText(referenceSpeed, unit))
          : drill.parts.length > 1
            ? S.stopOnPart(s.metres, partName(s.part))
            : S.stopFrom(s.metres, speedText(drill.parts[0]?.start.speed ?? 0, unit)),
      );
      sentences.push(S.outcomeStop(weights.outcome, listText([...new Set(texts)])));
    }
  }
  if (drill.parts.length > 1) sentences.push(S.meanOfParts);
  const cap = drill.scoreOptions.failedTotalCap;
  if (cap !== undefined)
    sentences.push(S.capped(listText(failReasons(drill), STRINGS.drillGuide.or), cap));
  return { title: S.title, lines: sentences };
}

/** The ways a run of the drill fails, in the order of its end conditions, then the time limit. */
export function failReasons(drill: DrillEntry): string[] {
  const reasons = new Set<string>();
  for (const condition of drill.successCriteria.failWhen) {
    const reason = STRINGS.drillGuide.score.failReasons[condition.kind];
    if (reason !== undefined) reasons.add(reason);
  }
  if (drill.successCriteria.timeLimit !== null) {
    reasons.add(STRINGS.drillGuide.score.failReasons['timeLimit'] as string);
  }
  return [...reasons];
}

/** An available drill's lines in the drill list (`DrillInfo`, src/ui/menus.ts). */
export function drillInfo(
  drill: DrillEntry,
  unit: SpeedUnit,
): { goal: string; steps: string; score: DrillScoreSummary; technique: string } | null {
  const brief = drillBrief(drill, 0, unit);
  const prompt = drillPrompt(drill.scenario.kind, drill.titleKey);
  if (brief === null || prompt === null) return null;
  return {
    goal: brief.goal,
    steps: brief.text,
    score: drillScoreSummary(drill, unit),
    technique: prompt.brief,
  };
}
