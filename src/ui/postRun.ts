/**
 * The post-run screen after a drill (issue #48; spec 8.2 to 8.5; owner-review R46): the outcome,
 * the score with its parts, the key events of the run with their times, the stops side by side
 * (drill 1: dry and packed snow, with the speed at braking), the coaching lines of the run, and
 * buttons to retry, go on to the next drill (issue #165, owner review R59; hidden after the last
 * drill), replay (the replay viewer, #49; disabled when the run left no replay) and go back to the
 * drill list. One of retry, next and drill list is the primary action (`postRunPrimary`),
 * highlighted and focused when the screen opens, so Enter (or A on a gamepad) presses it. Also the end-of-session message with its official links
 * (`buildEndOfSession`), which the drill list shows once the driver leaves a post-run screen.
 *
 * Two halves: `postRunView` turns a drill's result (src/coach/drillResult.ts) into plain text and
 * tables, pure and tested in Node; `buildPostRun` renders that view into the menu layer. The
 * screen shows only what the coach and the score computed: it adds no judgement of its own. The
 * coaching lines are `feedbackLines` (src/coach/feedback.ts), every one with its source in
 * `STRINGS.coach`; the event and outcome texts are plain statements (`STRINGS.postRun`).
 *
 * Free drive never gets this screen (it has no score, and its 10 minute recording cap is not a
 * failure, R32): the app shows it only for drills.
 */

import { stopComparison, type DrillResult } from '../coach/drillResult';
import type { CoachEvent, InputChange, ReactionEvent } from '../coach/events';
import type { FeedbackLine, FeedbackTone } from '../coach/feedback';
import { endOfSessionMessage } from '../coach/feedback';
import type { ScoreBreakdown } from '../coach/score';
import type { RunResult } from '../scenarios/run';
import { kmhToMetresPerSecond } from '../physics/units';
import { button, el, screen } from './menus';
import { STRINGS } from './strings';
import { speedInUnit, type SpeedUnit } from './units';

const S = STRINGS.postRun;

/** Events listed per part at most; the rest are counted ("and 3 more"). */
export const MAX_EVENTS_PER_PART = 12;

/** A plain table: a heading row, then rows of a label and one cell per column. */
export interface ViewTable {
  head: string[];
  rows: ViewRow[];
}

export interface ViewRow {
  label: string;
  cells: string[];
  /** A row under the one above it (a technique check under "Correct technique"). */
  sub?: boolean;
}

export interface ViewEvent {
  time: string;
  text: string;
}

export interface ViewEventGroup {
  /** The part's heading in a drill of several parts, else null. */
  heading: string | null;
  events: ViewEvent[];
  /** Events not listed (over `MAX_EVENTS_PER_PART`). */
  more: number;
  /** Nothing happened before the run's end: no coach event, nothing hit. */
  quiet: boolean;
}

/** A coaching line, with the parts it came from when it is a "To work on" line of several. */
export interface ViewCoachingLine extends FeedbackLine {
  /** The parts' names, in a drill of several parts; empty otherwise or for other tones. */
  parts: string[];
}

/** One bar of the stops compared (issue #167). */
export interface ViewComparisonRow {
  partId: string;
  label: string;
  /** The stopping distance, as text ("12 m"). */
  value: string;
  /** The speed where braking began, in the driver's unit ("from 44 km/h"), or null. */
  speed: string | null;
  /** The bar's length, as a share of the scale (0 to 1). */
  share: number;
  /** Where the tick of the distance the drill allows falls, as a share of the scale, or null. */
  referenceShare: number | null;
  /** The bar's accessible label. */
  ariaLabel: string;
}

/**
 * The stops of a drill of several parts compared (issue #167): one bar per part, drawn to one
 * scale from 0, the ratio of the last stop to the first, and what the ticks are.
 */
export interface ViewComparison {
  title: string;
  rows: ViewComparisonRow[];
  summary: string;
  /** Where the distances count from, against the sign on the road (owner-review R60). */
  measuredNote: string;
  /** The distances the drill allows, or null when no part has one. */
  referenceNote: string | null;
}

/** What the post-run screen shows, as text. */
export interface PostRunView {
  title: string;
  outcome: 'completed' | 'failed';
  /** The outcome line, then a note when parts were not driven. */
  outcomeLines: string[];
  score: string;
  /** Notes under the score: how a drill of parts is scored, a cap that applied. */
  scoreNotes: string[];
  breakdown: ViewTable;
  /** The stops of a drill of several parts compared as bars, or null (`stopComparison`). */
  comparison: ViewComparison | null;
  /** The stops side by side, or null when no part had a stop. */
  stops: ViewTable | null;
  events: ViewEventGroup[];
  coaching: ViewCoachingLine[];
}

export interface PostRunInput {
  /** The drill's title (`STRINGS.drills.planned`). */
  drillTitle: string;
  /** The drill's part ids, in order (`DrillEntry.parts`). */
  partIds: readonly string[];
  result: DrillResult;
  speedUnit: SpeedUnit;
}

function partName(id: string): string {
  return STRINGS.drillRun.partName[id] ?? id;
}

/** The input changes of a reaction, in words ("eased off the brake, steered left"). */
export function describeInputs(changes: readonly InputChange[]): string {
  const words: string[] = [];
  for (const c of changes) {
    if (c.delta === 0) continue;
    if (c.channel === 'steer') words.push(c.delta > 0 ? S.inputs.steerLeft : S.inputs.steerRight);
    else if (c.channel === 'brake') words.push(c.delta > 0 ? S.inputs.brakeOn : S.inputs.brakeOff);
    else words.push(c.delta > 0 ? S.inputs.throttleOn : S.inputs.throttleOff);
  }
  return words.length > 0 ? words.join(', ') : S.inputs.none;
}

/**
 * Which reaction of its skid this is: the first; the first correct one after a wrong one; or the
 * first one in a reaction window that the slide opened again by growing after a correct reaction
 * (src/coach/events.ts, owner-review R44). `previous` is the skid's reaction reported before it.
 */
export function reactionKind(
  event: Readonly<ReactionEvent>,
  previous: Readonly<ReactionEvent> | null,
): 'first' | 'corrected' | 'again' {
  if (event.first) return 'first';
  // After a wrong reaction the coach reports only the first correct one; a reaction after a
  // correct one can only come from a reopened window.
  return previous !== null && !previous.correct && event.correct ? 'corrected' : 'again';
}

/**
 * The text of a coach event, or null for one the screen does not list. `previous` is, for a
 * reaction, the reaction of the same skid reported before it (`reactionKind`).
 */
export function eventText(
  event: CoachEvent,
  previous: Readonly<ReactionEvent> | null = null,
): string | null {
  switch (event.kind) {
    case 'skidOnset':
      return event.type === 'front' ? S.events.frontSkid : S.events.rearSkid;
    case 'reaction':
      return S.events.reaction(
        reactionKind(event, previous),
        event.reactionTime,
        describeInputs(event.changes),
        event.correct,
      );
    case 'recovery':
      return S.events.recovered(event.duration);
    case 'overcorrection':
      return S.events.overcorrection;
    case 'pumping':
      return S.events.pumping;
  }
}

/**
 * The key events of one run, in time order: the coach events, the obstacles hit and the run's
 * end. At most `MAX_EVENTS_PER_PART` are listed; the run's end always is.
 */
export function runEvents(
  events: readonly CoachEvent[],
  result: Readonly<RunResult>,
): { events: ViewEvent[]; more: number; quiet: boolean } {
  const timed: { time: number; text: string }[] = [];
  // The last reaction reported in each skid, so the next one says which it is.
  const lastReaction = new Map<number, ReactionEvent>();
  for (const e of events) {
    const text = eventText(e, e.kind === 'reaction' ? (lastReaction.get(e.skid) ?? null) : null);
    if (e.kind === 'reaction') lastReaction.set(e.skid, e);
    if (text !== null) timed.push({ time: e.time, text });
  }
  for (const hit of result.objectsHit) timed.push({ time: hit.time, text: S.events.hit });
  // Stable: events at the same time keep the order above.
  timed.sort((a, b) => a.time - b.time);
  const shown = timed.slice(0, MAX_EVENTS_PER_PART - 1);
  shown.push({ time: result.time, text: S.events.end[result.outcome] });
  return {
    events: shown.map((t) => ({ time: S.time(t.time), text: t.text })),
    more: timed.length - (shown.length - 1),
    quiet: timed.length === 0,
  };
}

/**
 * The coaching lines of every part, each once, grouped by tone (what happened, what to work on,
 * what went right) in the order the parts gave them. "Nothing to correct" is dropped when a part
 * has something to correct. With `partNames` (one per entry of `parts`, in a drill of several
 * parts), each "To work on" line carries the names of the parts that gave it.
 */
export function mergeFeedback(
  parts: readonly (readonly FeedbackLine[])[],
  partNames: readonly string[] = [],
): ViewCoachingLine[] {
  const seen = new Map<string, ViewCoachingLine>();
  parts.forEach((lines, i) => {
    const name = partNames[i];
    for (const l of lines) {
      let merged = seen.get(l.key);
      if (merged === undefined) {
        merged = { ...l, parts: [] };
        seen.set(l.key, merged);
      }
      if (l.tone === 'fix' && name !== undefined && !merged.parts.includes(name)) {
        merged.parts.push(name);
      }
    }
  });
  let lines = [...seen.values()];
  if (lines.some((l) => l.tone === 'fix')) lines = lines.filter((l) => l.key !== 'allGood');
  const order: readonly FeedbackTone[] = ['info', 'fix', 'good'];
  return order.flatMap((tone) => lines.filter((l) => l.tone === tone));
}

function breakdownTable(input: PostRunInput): ViewTable {
  const { result, partIds } = input;
  const multi = partIds.length > 1;
  const scores = partIds.map((id) => result.parts.find((p) => p.partId === id)?.report.score);
  const head = [S.componentColumn, ...(multi ? partIds.map(partName) : [S.pointsColumn])];
  const ran = scores.filter((s): s is ScoreBreakdown => s !== undefined);
  const first = ran[0];
  const rows: ViewRow[] = [];
  if (first === undefined) return { head, rows };
  const cell = (s: ScoreBreakdown | undefined, f: (s: ScoreBreakdown) => string): string =>
    s === undefined ? S.notRun : f(s);
  for (const component of first.components) {
    rows.push({
      label: S.components[component.id],
      cells: scores.map((s) =>
        cell(s, (b) => {
          const c = b.components.find((x) => x.id === component.id);
          return c === undefined ? '' : S.points(c.points, c.weight);
        }),
      ),
    });
    if (component.id !== 'technique') continue;
    for (const check of first.techniqueChecks) {
      rows.push({
        label: S.checks[check.id],
        sub: true,
        cells: scores.map((s) =>
          cell(s, (b) => {
            const ch = b.techniqueChecks.find((x) => x.id === check.id);
            return ch === undefined ? '' : S.checkShare(ch.score);
          }),
        ),
      });
    }
  }
  if (multi) {
    rows.push({
      label: S.partTotal,
      cells: scores.map((s) => cell(s, (b) => S.points(b.total, 100))),
    });
  }
  return { head, rows };
}

function stopsTable(input: PostRunInput): ViewTable | null {
  const { result, partIds, speedUnit } = input;
  const scores = partIds.map((id) => result.parts.find((p) => p.partId === id)?.report.score);
  const ran = scores.filter((s): s is ScoreBreakdown => s !== undefined);
  if (!ran.some((s) => s.stoppingStartSpeed !== null)) return null;
  const unit = STRINGS.settings.unitNames[speedUnit];
  const row = (
    label: string,
    f: (s: ScoreBreakdown) => number | null,
    show: (v: number) => string,
  ): ViewRow => ({
    label,
    cells: scores.map((s) => {
      if (s === undefined) return S.notRun;
      const v = f(s);
      return v === null ? S.noStop : show(v);
    }),
  });
  const rows = [
    row(
      S.speedAtBraking,
      (s) => s.stoppingStartSpeed,
      (v) => S.speed(speedInUnit(v, speedUnit), unit),
    ),
    row(S.stoppingDistance, (s) => s.stoppingDistance, S.metres),
  ];
  if (ran.some((s) => s.stoppingReference !== null)) {
    rows.push(row(S.referenceDistance, (s) => s.stoppingReference, S.metres));
  }
  const head = ['', ...(partIds.length > 1 ? partIds.map(partName) : [S.thisRun])];
  return { head, rows };
}

/** A part's name in a sentence ("dry road", "packed snow"). */
function partPhrase(id: string): string {
  return STRINGS.drillGuide.partNames[id] ?? partName(id);
}

/** Scale of the compared stops' bars, m: the longest distance or reference, up to 5 m. */
export const COMPARISON_SCALE_STEP = 5;

/**
 * Speeds at braking further apart than this, km/h, and the headline compares the stops at the
 * same speed (`StopComparison.sameSpeedRatio`, owner-review R60); closer, it gives the raw ratio.
 */
export const COMPARISON_SAME_SPEED_KMH = 2;

/**
 * The stops of a finished drill of several parts as bars to one scale, with the ratio of the last
 * to the first and the distances the drill allows (issue #167), or null (`stopComparison`).
 */
export function comparisonView(result: DrillResult, speedUnit: SpeedUnit): ViewComparison | null {
  const comparison = stopComparison(result);
  if (comparison === null) return null;
  const { stops } = comparison;
  const unit = STRINGS.settings.unitNames[speedUnit];
  const speedText = (v: number | null): string | null =>
    v === null ? null : S.speed(speedInUnit(v, speedUnit), unit);
  const longest = Math.max(...stops.map((s) => Math.max(s.metres, s.reference ?? 0)));
  const scale = Math.ceil(longest / COMPARISON_SCALE_STEP) * COMPARISON_SCALE_STEP;
  const C = S.compare;
  const rows = stops.map((s) => {
    const label = C.label[s.partId] ?? partName(s.partId);
    const speed = speedText(s.startSpeed);
    return {
      partId: s.partId,
      label,
      value: S.metres(s.metres),
      speed: speed === null ? null : C.fromSpeed(speed),
      share: s.metres / scale,
      referenceShare: s.reference === null ? null : s.reference / scale,
      ariaLabel: C.bar(label, s.metres, speed),
    };
  });
  const first = stops[0];
  const last = stops[stops.length - 1];
  const references = stops.filter((s) => s.reference !== null);
  const lastName = partPhrase(last?.partId ?? '');
  const firstName = partPhrase(first?.partId ?? '');
  const firstSpeed = first?.startSpeed ?? null;
  const lastSpeed = last?.startSpeed ?? null;
  const speedsApart =
    comparison.sameSpeedRatio !== null &&
    firstSpeed !== null &&
    lastSpeed !== null &&
    Math.abs(firstSpeed - lastSpeed) > kmhToMetresPerSecond(COMPARISON_SAME_SPEED_KMH);
  return {
    title: C.title,
    rows,
    summary:
      speedsApart && comparison.sameSpeedRatio !== null
        ? C.sameSpeedRatio(
            lastName,
            firstName,
            comparison.sameSpeedRatio,
            speedText(firstSpeed) ?? '',
            speedText(lastSpeed) ?? '',
          )
        : C.ratio(lastName, firstName, comparison.ratio),
    measuredNote: C.measuredFrom,
    referenceNote:
      references.length === 0
        ? null
        : C.references(
            references.map((s) => ({ name: partPhrase(s.partId), metres: s.reference as number })),
          ),
  };
}

/** The post-run screen of a finished drill, as text (see the module doc). */
export function postRunView(input: PostRunInput): PostRunView {
  const { result, partIds } = input;
  const multi = partIds.length > 1;
  const last = result.parts[result.parts.length - 1];
  const outcomeLines: string[] = [
    result.outcome === 'completed'
      ? S.outcome.completed
      : // A failed drill ends on its failed part (`nextDrillPart`): the last one run.
        S.outcome.failed[last?.report.result.reason ?? 'timeLimit'],
  ];
  if (!result.finished && multi) {
    outcomeLines.push(S.outcome.partsNotRun(result.parts.length, partIds.length));
  }
  const scoreNotes: string[] = [];
  if (multi) scoreNotes.push(S.meanOfParts);
  // Every drill caps a failed run's total (owner-review R51). When the cap held the drill's total,
  // one note gives what the whole drill would have scored; otherwise each capped part says so.
  if (result.failedTotalCap) {
    scoreNotes.push(S.capped(result.failedTotalCap.cap, result.failedTotalCap.uncappedTotal));
  } else {
    for (const part of result.parts) {
      const cap = part.report.score.failedTotalCap;
      if (cap) scoreNotes.push(S.capped(cap.cap, cap.uncappedTotal));
    }
  }
  const events = result.parts.map((part) => ({
    heading: multi ? S.eventsPart(partName(part.partId)) : null,
    ...runEvents(part.report.events, part.report.result),
  }));
  return {
    title: S.title(input.drillTitle),
    outcome: result.outcome,
    outcomeLines,
    score: S.score(result.total),
    scoreNotes,
    breakdown: breakdownTable(input),
    comparison: comparisonView(result, input.speedUnit),
    stops: stopsTable(input),
    events,
    coaching: mergeFeedback(
      result.parts.map((p) => p.report.feedback),
      multi ? result.parts.map((p) => partName(p.partId)) : [],
    ),
  };
}

// ---------------------------------------------------------------------------------------------
// DOM

/** The post-run screen's main action, focused and highlighted when it opens (owner review R59). */
export type PostRunAction = 'retry' | 'next' | 'drillList';

/**
 * Which action the post-run screen offers first (issue #165, owner review R59): after a failed
 * run, Retry (the lesson is not learnt yet); after a completed run, the next drill in the list,
 * or the drill list after the last drill, where the end-of-session message waits.
 */
export function postRunPrimary(outcome: 'completed' | 'failed', hasNext: boolean): PostRunAction {
  if (outcome === 'failed') return 'retry';
  return hasNext ? 'next' : 'drillList';
}

export interface PostRunScreen {
  root: HTMLElement;
  retry: HTMLButtonElement;
  /** The next drill in the list; hidden after the last drill (`setNavigation`). */
  next: HTMLButtonElement;
  /** Disabled when the run left no replay to show (#49): `setReplayAvailable`. */
  replay: HTMLButtonElement;
  drillList: HTMLButtonElement;
  show: (view: PostRunView) => void;
  setReplayAvailable: (available: boolean) => void;
  /**
   * The next drill's title (null after the last drill) and the primary action, highlighted;
   * call before `show`. `primaryButton` gives its button, for the focus.
   */
  setNavigation: (nextTitle: string | null, primary: PostRunAction) => void;
  primaryButton: () => HTMLButtonElement;
}

function renderTable(table: ViewTable, className: string): HTMLTableElement {
  const t = el('table', `post-run-table ${className}`);
  const head = el('tr');
  table.head.forEach((h, i) => {
    const th = el('th', undefined, h);
    th.scope = 'col';
    if (i > 0) th.className = 'post-run-num';
    head.append(th);
  });
  const thead = el('thead');
  thead.append(head);
  const tbody = el('tbody');
  for (const row of table.rows) {
    const tr = el('tr', row.sub ? 'post-run-sub' : undefined);
    const th = el('th', undefined, row.label);
    th.scope = 'row';
    tr.append(th);
    for (const c of row.cells) tr.append(el('td', 'post-run-num', c));
    tbody.append(tr);
  }
  t.append(thead, tbody);
  return t;
}

/** Draws the stops compared as bars into `root`, or hides it when there is nothing to compare. */
function renderComparison(root: HTMLElement, view: ViewComparison | null): void {
  root.hidden = view === null;
  if (view === null) {
    root.replaceChildren();
    return;
  }
  const rows = el('div', 'post-run-compare-rows');
  for (const row of view.rows) {
    const label = el('span', 'post-run-compare-label', row.label);
    if (row.speed !== null) label.append(el('small', 'post-run-compare-speed', row.speed));
    const track = el('span', 'post-run-compare-track');
    track.setAttribute('role', 'img');
    track.setAttribute('aria-label', row.ariaLabel);
    const bar = el('span', `post-run-compare-bar part-${row.partId}`);
    bar.style.width = `${(row.share * 100).toFixed(1)}%`;
    track.append(bar);
    if (row.referenceShare !== null) {
      const tick = el('span', 'post-run-compare-tick');
      tick.style.left = `${(row.referenceShare * 100).toFixed(1)}%`;
      track.append(tick);
    }
    const value = el('span', 'post-run-compare-value', row.value);
    value.dataset['part'] = row.partId;
    rows.append(label, track, value);
  }
  const children: HTMLElement[] = [
    el('h3', undefined, view.title),
    rows,
    el('p', 'post-run-compare-summary', view.summary),
  ];
  if (view.referenceNote !== null)
    children.push(el('p', 'menu-notes post-run-compare-note', view.referenceNote));
  children.push(el('p', 'menu-notes post-run-compare-note', view.measuredNote));
  root.replaceChildren(...children);
}

/** Builds the post-run screen (hidden; the app shell shows it). */
export function buildPostRun(): PostRunScreen {
  const heading = el('h2');
  const root = screen('postRun', heading);
  root.classList.add('post-run');
  const outcome = el('div', 'post-run-outcome');
  const score = el('p', 'post-run-score');
  score.dataset['testid'] = 'post-run-score';
  const scoreNotes = el('div', 'menu-notes');
  const comparison = el('section', 'post-run-compare');
  comparison.dataset['testid'] = 'post-run-compare';
  const nav = el('nav', 'menu-nav post-run-nav');
  const retry = button(S.retry, 'menu-button');
  const next = button(S.next, 'menu-button');
  const replay = button(S.replay, 'menu-button');
  const replayNote = el('span', 'menu-notes post-run-replay-note', S.replaySoon);
  replayNote.id = 'post-run-replay-note';
  const drillList = button(S.drillList, 'menu-button menu-back-inline');
  nav.append(retry, next, replay, drillList, replayNote);
  const keys = el('p', 'menu-notes post-run-keys');
  const body = el('div', 'post-run-body');
  root.append(outcome, score, scoreNotes, comparison, nav, keys, body);

  const actions: Record<PostRunAction, HTMLButtonElement> = { retry, next, drillList };
  let primary: PostRunAction = 'retry';
  const showKeys = (): void => {
    keys.replaceChildren(
      el('span', undefined, S.keys(!next.hidden, !replay.disabled)),
      el('br'),
      el('span', undefined, S.padKeys),
    );
  };
  const setReplayAvailable = (available: boolean): void => {
    replay.disabled = !available;
    replayNote.hidden = available;
    if (available) replay.removeAttribute('aria-describedby');
    else replay.setAttribute('aria-describedby', replayNote.id);
    showKeys();
  };
  setReplayAvailable(false);
  const setNavigation = (nextTitle: string | null, action: PostRunAction): void => {
    next.hidden = nextTitle === null;
    // The next drill's name shows on the button, so the driver knows where it goes.
    next.textContent = nextTitle === null ? S.next : S.nextTitle(nextTitle);
    primary = nextTitle === null && action === 'next' ? 'drillList' : action;
    for (const [id, b] of Object.entries(actions)) {
      if (id === primary) b.dataset['primary'] = 'true';
      else delete b.dataset['primary'];
    }
    showKeys();
  };
  setNavigation(null, 'retry');

  const show = (view: PostRunView): void => {
    heading.textContent = view.title;
    root.dataset['outcome'] = view.outcome;
    outcome.replaceChildren(
      ...view.outcomeLines.map((line, i) => el('p', i === 0 ? 'post-run-result' : undefined, line)),
    );
    score.textContent = view.score;
    scoreNotes.replaceChildren(...view.scoreNotes.map((n) => el('p', undefined, n)));
    renderComparison(comparison, view.comparison);

    const coaching = el('section', 'post-run-section post-run-coaching');
    coaching.append(el('h3', undefined, S.coachingTitle));
    const list = el('ul', 'post-run-lines');
    for (const line of view.coaching) {
      const li = el('li', `post-run-line tone-${line.tone}`);
      li.dataset['key'] = line.key;
      const tone = S.tones[line.tone];
      li.append(
        el('strong', 'post-run-tone', line.parts.length > 0 ? S.toneParts(tone, line.parts) : tone),
        el('span', undefined, line.text),
      );
      list.append(li);
    }
    coaching.append(list);

    const events = el('section', 'post-run-section post-run-events');
    events.append(el('h3', undefined, S.eventsTitle));
    for (const group of view.events) {
      if (group.heading !== null) events.append(el('h4', undefined, group.heading));
      if (group.quiet) events.append(el('p', 'menu-notes post-run-quiet', S.noEvents));
      const ol = el('ol', 'post-run-event-list');
      for (const e of group.events) {
        const li = el('li', 'post-run-event');
        li.append(el('span', 'post-run-time', e.time), el('span', undefined, e.text));
        ol.append(li);
      }
      events.append(ol);
      if (group.more > 0) events.append(el('p', 'menu-notes', S.moreEvents(group.more)));
    }

    const scoreSection = el('section', 'post-run-section post-run-breakdown');
    scoreSection.append(el('h3', undefined, S.scoreTitle));
    const table = renderTable(view.breakdown, 'post-run-score-table');
    const caption = el('caption', 'visually-hidden', S.scoreCaption);
    table.prepend(caption);
    scoreSection.append(table);

    const sections: HTMLElement[] = [coaching, events, scoreSection];
    if (view.stops !== null) {
      const stops = el('section', 'post-run-section post-run-stops');
      stops.append(el('h3', undefined, S.stopsTitle), renderTable(view.stops, 'post-run-stops'));
      sections.splice(1, 0, stops);
    }
    body.replaceChildren(...sections);
  };

  return {
    root,
    retry,
    next,
    replay,
    drillList,
    show,
    setReplayAvailable,
    setNavigation,
    primaryButton: () => actions[primary],
  };
}

/**
 * The end-of-session message (`endOfSessionMessage`, src/coach/feedback.ts; concept, risks): what
 * the simulator is not, and the official pages to read, opening in a new tab.
 */
export function buildEndOfSession(): HTMLElement {
  const message = endOfSessionMessage();
  const root = el('aside', 'end-of-session');
  const heading = el('h3', undefined, message.title);
  heading.id = 'end-of-session-title';
  root.setAttribute('aria-labelledby', heading.id);
  root.append(heading, ...message.lines.map((line) => el('p', undefined, line)));
  const links = el('ul', 'end-of-session-links');
  for (const link of [
    { label: message.icbcLabel, href: message.icbcUrl },
    { label: message.driveBcLabel, href: message.driveBcUrl },
  ]) {
    const item = el('li');
    const a = el('a', undefined, link.label);
    a.href = link.href;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.append(el('span', 'visually-hidden', ` ${STRINGS.about.newTab}`));
    item.append(a);
    links.append(item);
  }
  root.append(links);
  return root;
}
