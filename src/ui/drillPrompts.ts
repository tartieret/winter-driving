/**
 * Drill prompts on the road (docs/spec.md, section 8.1: "Drill prompts ..., off in free drive";
 * owner review R34, R43): one line of text over the view, for every drill.
 *
 * - When a drill run starts, the drill's brief (`drillPrompt`, src/coach/feedback.ts) shows, so the
 *   driver reads what the drill asks before its first cue. It stays until a marker's prompt takes
 *   its place, or for `PROMPT_HOLD.brief` s of simulation time.
 * - When the car crosses a marker that carries a prompt (`Marker.prompt`, text by
 *   `markerPromptText`), from the run events the worker posts (`markerCrossed`), that prompt shows
 *   in place of the line before: one prompt at a time, so drill 6's "brake now" and "do not brake"
 *   cues come one after the other, never together (R34 review). It stays until the next one, or
 *   for `PROMPT_HOLD.cue` s.
 *
 * Hold times count simulation time (the run event times and the snapshot time), so a paused run
 * keeps its prompt, and the frame rate changes nothing. Text comes from the merged coach strings
 * (src/ui/strings.ts, W10); this module adds no wording. It reads run events and snapshots only and
 * never acts on the car (Product Rule 2).
 *
 * `DrillPromptModel` holds what shows (pure, tested in Vitest); `DrillPrompts` writes it to one
 * element.
 */

import { drillPrompt, markerPromptText } from '../coach/feedback';
import { RUN_EVENT } from '../scenarios/run';
import type { Scenario } from '../scenarios/types';
import type { DrillTitleKey } from './strings';

/** How long a prompt stays when nothing replaces it, s of simulation time (owner review R43). */
export const PROMPT_HOLD = {
  /** The drill's brief at the start of a run: long enough to read its few sentences. */
  brief: 12,
  /** A marker's cue: a few seconds, about the length of the manoeuvre it asks for. */
  cue: 6,
} as const;

/** What the prompt line shows. */
export interface PromptLine {
  kind: 'brief' | 'cue';
  text: string;
}

/** What the prompt line shows, from the run's start, events and time (no DOM). */
export class DrillPromptModel {
  private markerTexts: readonly (string | null)[] = [];
  private line: PromptLine | null = null;
  private until = 0;

  /** The line shown now, or null. */
  get current(): PromptLine | null {
    return this.line;
  }

  /**
   * A run of `scenario` starts. Shows the brief of the drill `titleKey` when `brief` is set (the
   * start of a drill, not a later part of it); free drive shows nothing.
   */
  startRun(scenario: Scenario, titleKey: DrillTitleKey | null, brief: boolean): void {
    const drill = scenario.kind === 'drill';
    this.markerTexts = scenario.markers.map((m) =>
      drill && m.prompt !== null ? markerPromptText(m.prompt) : null,
    );
    this.line = null;
    const prompt = brief ? drillPrompt(scenario.kind, titleKey) : null;
    if (prompt !== null) this.show({ kind: 'brief', text: prompt.brief }, 0, PROMPT_HOLD.brief);
  }

  /** A run event of the current run (`RunEventMessage`): a marker with a prompt shows it. */
  runEvent(kind: string, time: number, value: number | undefined): void {
    if (kind !== RUN_EVENT.markerCrossed || value === undefined) return;
    const text = this.markerTexts[value] ?? null;
    if (text !== null) this.show({ kind: 'cue', text }, time, PROMPT_HOLD.cue);
  }

  /** The run's simulation time now, s: a line past its hold time goes. */
  update(time: number): void {
    if (this.line !== null && time >= this.until) this.line = null;
  }

  /** Nothing shows (the run ended, or none runs). */
  clear(): void {
    this.line = null;
  }

  private show(line: PromptLine, time: number, hold: number): void {
    this.line = line;
    this.until = time + hold;
  }
}

/** The prompt line over the view: shows `DrillPromptModel.current` while on the road. */
export class DrillPrompts {
  readonly root: HTMLElement;
  readonly model = new DrillPromptModel();
  private onRoad = false;
  private shown: PromptLine | null = null;

  constructor() {
    this.root = document.createElement('p');
    this.root.className = 'drill-prompt';
    this.root.dataset['testid'] = 'drill-prompt';
    this.root.setAttribute('role', 'status');
    this.root.setAttribute('aria-live', 'polite');
    this.root.hidden = true;
  }

  /** See `DrillPromptModel.startRun`. */
  startRun(scenario: Scenario, titleKey: DrillTitleKey | null, brief: boolean): void {
    this.model.startRun(scenario, titleKey, brief);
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
      this.root.textContent = line?.text ?? '';
      this.root.dataset['kind'] = line?.kind ?? '';
    }
    this.root.hidden = !(this.onRoad && line !== null);
  }
}
