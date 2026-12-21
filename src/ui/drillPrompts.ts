/**
 * The drill instruction bar (docs/spec.md, section 8.1: "Drill prompts ..., off in free drive";
 * owner review R34, R43, R58): a bar at the bottom of the view, like subtitles, for every drill
 * (issue #163: over the hood and dashboard, clear of the road ahead and the top HUD).
 *
 * - When a drill part starts, its brief shows (`drillBrief`, src/ui/drillGuide.ts): which part it
 *   is in a drill of several parts ("Part 1 of 2: dry road"), the drill's goal in one sentence,
 *   then what to do and when. It stays until a marker's cue takes its place, or for
 *   `PROMPT_HOLD.brief` s of simulation time.
 * - When the car crosses a marker that carries a prompt (`Marker.prompt`, text by
 *   `markerPromptText`), from the run events the worker posts (`markerCrossed`), that cue shows
 *   in place of the line before, short and large ("Brake now: press hard and hold."), under the
 *   part's name: one cue at a time, so drill 6's "brake now" and "do not brake" cues come one
 *   after the other, never together (R34 review). It stays until the next one, or for
 *   `PROMPT_HOLD.cue` s.
 *
 * - While the drill waits at its start for the driver (the ready hold, issue #165, owner review
 *   R59: the car at its start pose, the clock stopped), a last line says which key starts it
 *   (`setReady`). The brief stays all that time, since the simulation time stands at 0.
 *
 * Hold times count simulation time (the run event times and the snapshot time), so a paused run
 * keeps its prompt, and the frame rate changes nothing. Text comes from the coach strings and the
 * drill guide (src/ui/strings.ts, W10); this module adds no wording. It reads run events and
 * snapshots only and never acts on the car (Product Rule 2).
 *
 * `DrillPromptModel` holds what shows (pure, tested in Vitest); `DrillPrompts` writes it to one
 * element.
 */

import { markerPromptText } from '../coach/feedback';
import { RUN_EVENT } from '../scenarios/run';
import type { Scenario } from '../scenarios/types';
import type { DrillBrief } from './drillGuide';
import { STRINGS } from './strings';

/** How long a prompt stays when nothing replaces it, s of simulation time (owner review R43). */
export const PROMPT_HOLD = {
  /** The part's brief at its start: long enough to read its few sentences. */
  brief: 12,
  /** A marker's cue: a few seconds, about the length of the manoeuvre it asks for. */
  cue: 6,
} as const;

/** What the instruction bar shows. */
export interface PromptLine {
  kind: 'brief' | 'cue';
  /** The part of a drill of several parts ("Part 1 of 2: dry road"), else null. */
  part: string | null;
  /** The drill's goal (the brief only), else null. */
  goal: string | null;
  /** The brief's instructions, or the cue. */
  text: string;
}

/** What the prompt line shows, from the run's start, events and time (no DOM). */
export class DrillPromptModel {
  private markerTexts: readonly (string | null)[] = [];
  private part: string | null = null;
  private line: PromptLine | null = null;
  private until = 0;
  private waiting = false;

  /** The line shown now, or null. */
  get current(): PromptLine | null {
    return this.line;
  }

  /** The run waits for the driver's start key (the ready hold): the start line shows. */
  get ready(): boolean {
    return this.waiting;
  }

  /** The ready hold begins (true) or ends (false). */
  setReady(ready: boolean): void {
    this.waiting = ready;
  }

  /**
   * A run of `scenario` starts: shows `brief` (the drill part's, `drillBrief`), or nothing in free
   * drive (`brief` null). A free-drive scenario shows no cue either.
   */
  startRun(scenario: Scenario, brief: DrillBrief | null): void {
    const drill = scenario.kind === 'drill';
    this.markerTexts = scenario.markers.map((m) =>
      drill && m.prompt !== null ? markerPromptText(m.prompt) : null,
    );
    this.line = null;
    this.part = drill ? (brief?.part ?? null) : null;
    if (drill && brief !== null) {
      this.show(
        { kind: 'brief', part: this.part, goal: brief.goal, text: brief.text },
        0,
        PROMPT_HOLD.brief,
      );
    }
  }

  /** A run event of the current run (`RunEventMessage`): a marker with a prompt shows it. */
  runEvent(kind: string, time: number, value: number | undefined): void {
    if (kind !== RUN_EVENT.markerCrossed || value === undefined) return;
    const text = this.markerTexts[value] ?? null;
    if (text !== null) {
      this.show({ kind: 'cue', part: this.part, goal: null, text }, time, PROMPT_HOLD.cue);
    }
  }

  /** The run's simulation time now, s: a line past its hold time goes. */
  update(time: number): void {
    if (this.line !== null && time >= this.until) this.line = null;
  }

  /** Nothing shows (the run ended, or none runs). */
  clear(): void {
    this.line = null;
    this.waiting = false;
  }

  private show(line: PromptLine, time: number, hold: number): void {
    this.line = line;
    this.until = time + hold;
  }
}

/** The instruction bar over the view: shows `DrillPromptModel.current` while on the road. */
export class DrillPrompts {
  readonly root: HTMLElement;
  readonly model = new DrillPromptModel();
  private readonly partEl: HTMLElement;
  private readonly goalEl: HTMLElement;
  private readonly textEl: HTMLElement;
  private readonly startEl: HTMLElement;
  private onRoad = false;
  private shown: PromptLine | null = null;

  constructor() {
    this.root = document.createElement('div');
    this.root.className = 'drill-prompt';
    this.root.dataset['testid'] = 'drill-prompt';
    this.root.setAttribute('role', 'status');
    this.root.setAttribute('aria-live', 'polite');
    this.root.hidden = true;
    this.partEl = barLine('drill-prompt-part');
    this.goalEl = barLine('drill-prompt-goal');
    this.textEl = barLine('drill-prompt-text');
    this.textEl.hidden = false;
    this.startEl = barLine('drill-prompt-start');
    this.startEl.textContent = STRINGS.drillRun.pressToStart;
    this.root.append(this.partEl, this.goalEl, this.textEl, this.startEl);
  }

  /** See `DrillPromptModel.setReady`. */
  setReady(ready: boolean): void {
    this.model.setReady(ready);
    this.render();
  }

  /** See `DrillPromptModel.startRun`. */
  startRun(scenario: Scenario, brief: DrillBrief | null): void {
    this.model.startRun(scenario, brief);
    this.render();
  }

  /** See `DrillPromptModel.runEvent`. */
  runEvent(kind: string, time: number, value: number | undefined): void {
    this.model.runEvent(kind, time, value);
    this.render();
  }

  /** See `DrillPromptModel.update`; call every frame with the snapshot time shown. */
  update(time: number): void {
    this.model.update(time);
    this.render();
  }

  clear(): void {
    this.model.clear();
    this.render();
  }

  /** The prompt shows only on the road, never over a menu. */
  setOnRoad(onRoad: boolean): void {
    this.onRoad = onRoad;
    this.render();
  }

  private render(): void {
    const line = this.model.current;
    if (line !== this.shown) {
      this.shown = line;
      this.partEl.textContent = line?.part ?? '';
      this.partEl.hidden = (line?.part ?? null) === null;
      this.goalEl.textContent = line?.goal ?? '';
      this.goalEl.hidden = (line?.goal ?? null) === null;
      this.textEl.textContent = line?.text ?? '';
      this.root.dataset['kind'] = line?.kind ?? '';
    }
    this.startEl.hidden = !this.model.ready;
    this.textEl.hidden = line === null;
    this.root.dataset['ready'] = String(this.model.ready);
    this.root.hidden = !(this.onRoad && (line !== null || this.model.ready));
  }
}

/** One line of the bar. */
function barLine(className: string): HTMLElement {
  const p = document.createElement('p');
  p.className = className;
  p.hidden = true;
  return p;
}
