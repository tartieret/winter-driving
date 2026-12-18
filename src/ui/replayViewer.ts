/**
 * The replay viewer (docs/spec.md, section 8.3; W6; issue #49, owner-review R47): plays a drill
 * run's recorded snapshots on the road behind the post-run screen, with play and pause, a scrubber,
 * slow motion (0.25x, 0.5x, 1x), the chase and top-down cameras, and the telemetry strip
 * (./telemetry.ts) with the run's event markers and, when the drill has one, its reference input
 * trace. A drill of several parts (drill 1: dry, then packed snow) has a button per part.
 *
 * Nothing is re-simulated (W6): the frame shown is the recorded snapshot at the replay time, or the
 * blend of the two around it (src/render/replayPlayback.ts).
 *
 * The viewer owns no 3D view. Whoever shows it (the driving session, src/app/session.ts, or the
 * `?replay` development view) calls `tick(dtS)` once per animation frame and draws the frame it
 * returns with its camera. `tick` also moves the strip's playhead and counts the frame rate, shown
 * on the root as `data-fps` (mean over the last `FPS_WINDOW` frames) for the Playwright check that
 * scrubbing stays smooth (tests/e2e/replay.spec.ts).
 *
 * Keys (`handleKey`): Space plays or pauses, the arrows move 1 s (0.1 s with Shift) and keep
 * stepping while held, C switches the camera, Esc goes back (`onExit`).
 */

import type { ReferenceInputTrace, TelemetryMarker } from '../coach/telemetry';
import type { VehicleState } from '../physics/types';
import {
  objectsHitBy,
  REPLAY_SPEEDS,
  ReplayPlayback,
  type ReplayCollision,
  type ReplaySpeed,
} from '../render/replayPlayback';
import { button, el } from './menus';
import { STRINGS } from './strings';
import { TelemetryStrip } from './telemetry';
import type { SpeedUnit } from './units';

const S = STRINGS.replay;

/** The cameras a replay offers (spec 8.3): chase and top-down. */
export const REPLAY_CAMERAS = ['chase', 'topDown'] as const;
export type ReplayCamera = (typeof REPLAY_CAMERAS)[number];

/** The camera a replay starts with. */
export const DEFAULT_REPLAY_CAMERA: ReplayCamera = 'chase';
/** The speed a replay starts playing at: real time first, as the driver saw it. */
export const DEFAULT_REPLAY_SPEED: ReplaySpeed = 1;

/** Arrow key steps, s. */
export const SEEK_STEP_S = 1;
export const SEEK_FINE_STEP_S = 0.1;

/** Keys that act again on each key repeat while held. */
const REPEATING_KEYS: ReadonlySet<string> = new Set(['ArrowLeft', 'ArrowRight']);

/** Frames the `data-fps` figure averages over. */
export const FPS_WINDOW = 60;

/** One part of a drill's run, ready to replay. */
export interface ReplayPart {
  /** `DrillPart.id`. */
  id: string;
  /** The part's name for its button (`STRINGS.drillRun.partName`). */
  label: string;
  /** The recorded snapshots, in time order (`ReplayRecord.snapshots`). */
  snapshots: readonly VehicleState[];
  /** Coach events and objects hit, as markers (`telemetryMarkers`). */
  markers: readonly TelemetryMarker[];
  /** Cones hit, hidden in the replay from their hit on. */
  collisions: readonly ReplayCollision[];
  /** The drill's reference input trace for the part, if it has one (#51). */
  reference?: ReferenceInputTrace | null;
}

export interface ReplaySource {
  /** The drill's title. */
  title: string;
  /** At least one, each with at least one snapshot. */
  parts: readonly ReplayPart[];
}

/** What the 3D view draws this frame. */
export interface ReplayFrame {
  state: VehicleState;
  camera: ReplayCamera;
  /** The replay jumped since the last frame (scrub, part change): a lagging camera should snap. */
  jumped: boolean;
  /** The cones hit by now (object indices). */
  hidden: readonly number[];
  /** Height of the viewer's panel over the bottom of the view, CSS px (`frameAbovePanel`). */
  coveredPx: number;
}

export class ReplayViewer {
  readonly root: HTMLElement;
  readonly exit: HTMLButtonElement;
  /** Called by the Exit button and Esc. */
  onExit: () => void = () => undefined;

  private readonly heading: HTMLHeadingElement;
  private readonly partNav: HTMLElement;
  private readonly playButton: HTMLButtonElement;
  private readonly scrub: HTMLInputElement;
  private readonly timeText: HTMLElement;
  private readonly speedButtons = new Map<ReplaySpeed, HTMLButtonElement>();
  private readonly cameraButtons = new Map<ReplayCamera, HTMLButtonElement>();
  private readonly strip = new TelemetryStrip();
  private source: ReplaySource | null = null;
  private partIndex = 0;
  private playback: ReplayPlayback | null = null;
  private cameraValue: ReplayCamera = DEFAULT_REPLAY_CAMERA;
  private seenJumps = -1;
  private shownTime = Number.NaN;
  private shownPlaying: boolean | null = null;
  private readonly intervals: number[] = [];
  private lastTickMs: number | null = null;
  /** The panel's height, CSS px, kept by a resize observer (no layout read per frame). */
  private panelHeight = 0;

  constructor() {
    this.root = el('section', 'replay-viewer');
    this.root.dataset['testid'] = 'replay-viewer';
    this.root.hidden = true;
    this.heading = el('h2', 'replay-title');
    this.heading.id = 'replay-title';
    this.root.setAttribute('aria-labelledby', this.heading.id);

    const top = el('div', 'replay-bar');
    this.partNav = el('div', 'replay-group');
    this.partNav.setAttribute('role', 'group');
    this.partNav.setAttribute('aria-label', S.partsLabel);
    const speeds = el('div', 'replay-group');
    speeds.setAttribute('role', 'group');
    speeds.setAttribute('aria-label', S.speedLabel);
    for (const speed of REPLAY_SPEEDS) {
      const b = button(S.speed(speed), 'replay-toggle');
      b.title = S.speedTitle(speed);
      b.dataset['speed'] = String(speed);
      b.addEventListener('click', () => this.setSpeed(speed));
      this.speedButtons.set(speed, b);
      speeds.append(b);
    }
    const cameras = el('div', 'replay-group');
    cameras.setAttribute('role', 'group');
    cameras.setAttribute('aria-label', S.cameraLabel);
    for (const camera of REPLAY_CAMERAS) {
      const b = button(STRINGS.cameras[camera], 'replay-toggle');
      b.dataset['camera'] = camera;
      b.addEventListener('click', () => this.setCamera(camera));
      this.cameraButtons.set(camera, b);
      cameras.append(b);
    }
    this.exit = button(S.exit, 'menu-button replay-exit');
    this.exit.addEventListener('click', () => this.onExit());
    top.append(this.heading, this.partNav, speeds, cameras, this.exit);

    const transport = el('div', 'replay-transport');
    this.playButton = button(S.play, 'menu-button replay-play');
    this.playButton.addEventListener('click', () => {
      this.playback?.toggle();
      this.showControls();
    });
    this.scrub = el('input', 'replay-scrub');
    this.scrub.type = 'range';
    this.scrub.min = '0';
    this.scrub.step = 'any';
    this.scrub.setAttribute('aria-label', S.scrubLabel);
    this.scrub.addEventListener('input', () => this.seek(Number(this.scrub.value)));
    this.timeText = el('span', 'replay-time');
    this.timeText.dataset['testid'] = 'replay-time';
    transport.append(this.playButton, this.scrub, this.timeText);

    this.strip.onSeek = (t) => this.seek(t);
    const keys = el('p', 'replay-keys', S.keys);
    this.root.append(top, transport, this.strip.root, keys);
    window.addEventListener('resize', () => {
      if (!this.root.hidden) this.strip.resize();
    });
    if (typeof ResizeObserver !== 'undefined') {
      new ResizeObserver(() => {
        this.panelHeight = this.root.offsetHeight;
      }).observe(this.root);
    }
  }

  get camera(): ReplayCamera {
    return this.cameraValue;
  }

  /** The playback of the part shown, or null when closed. */
  get player(): ReplayPlayback | null {
    return this.playback;
  }

  setSpeedUnit(unit: SpeedUnit): void {
    this.strip.setSpeedUnit(unit);
  }

  /** Opens a run's replay at its first part, playing from the start at `DEFAULT_REPLAY_SPEED`. */
  open(source: ReplaySource): void {
    if (source.parts.length === 0) throw new RangeError('A replay needs a part');
    this.source = source;
    this.heading.textContent = S.title(source.title);
    this.partNav.replaceChildren(
      ...source.parts.map((part, i) => {
        const b = button(part.label, 'replay-toggle');
        b.dataset['part'] = part.id;
        b.addEventListener('click', () => this.showPart(i));
        return b;
      }),
    );
    this.partNav.hidden = source.parts.length < 2;
    this.cameraValue = DEFAULT_REPLAY_CAMERA;
    this.root.hidden = false;
    this.intervals.length = 0;
    this.lastTickMs = null;
    delete this.root.dataset['fps'];
    this.showPart(0);
    this.panelHeight = this.root.offsetHeight;
    this.playback?.setSpeed(DEFAULT_REPLAY_SPEED);
    this.playback?.play();
    this.showControls();
    this.playButton.focus();
  }

  close(): void {
    this.root.hidden = true;
    this.playback?.pause();
    this.playback = null;
    this.source = null;
  }

  get isOpen(): boolean {
    return this.playback !== null;
  }

  private showPart(index: number): void {
    const part = this.source?.parts[index];
    if (part === undefined) return;
    const previous = this.playback;
    this.partIndex = index;
    this.playback = new ReplayPlayback(part.snapshots);
    if (previous) {
      this.playback.setSpeed(previous.speed);
      if (previous.playing) this.playback.play();
    }
    // A new part is a jump for the camera.
    this.seenJumps = -1;
    this.scrub.max = String(this.playback.endTime);
    this.scrub.min = String(this.playback.startTime);
    this.strip.show({
      snapshots: part.snapshots,
      markers: part.markers,
      reference: part.reference ?? null,
    });
    for (const [i, b] of [...this.partNav.children].entries()) {
      (b as HTMLElement).setAttribute('aria-pressed', String(i === index));
    }
    this.root.dataset['part'] = part.id;
    this.shownTime = Number.NaN;
    this.showControls();
  }

  setSpeed(speed: ReplaySpeed): void {
    this.playback?.setSpeed(speed);
    this.showControls();
  }

  setCamera(camera: ReplayCamera): void {
    this.cameraValue = camera;
    this.seenJumps = -1;
    this.showControls();
  }

  seek(time: number): void {
    this.playback?.seek(time);
    this.showTime();
  }

  /** Keys while the viewer shows; returns whether the key was used. */
  handleKey(event: KeyboardEvent): boolean {
    const p = this.playback;
    if (p === null) return false;
    // A held arrow steps again with each key repeat; a held Space, C or Esc acts once.
    if (event.repeat && !REPEATING_KEYS.has(event.code)) return true;
    // The focused control keeps its own keys (Space on a button, arrows on the scrubber).
    const target = event.target;
    const onControl =
      target instanceof HTMLElement && target !== document.body && this.root.contains(target);
    switch (event.code) {
      case 'Space':
        if (onControl && target instanceof HTMLButtonElement) return false;
        p.toggle();
        break;
      case 'ArrowLeft':
      case 'ArrowRight': {
        if (onControl && target === this.scrub) return false;
        const step = event.shiftKey ? SEEK_FINE_STEP_S : SEEK_STEP_S;
        p.pause();
        this.seek(p.time + (event.code === 'ArrowLeft' ? -step : step));
        break;
      }
      case 'KeyC':
        this.setCamera(this.cameraValue === 'chase' ? 'topDown' : 'chase');
        break;
      case 'Escape':
        this.onExit();
        break;
      default:
        return false;
    }
    this.showControls();
    return true;
  }

  /**
   * Advances the replay by `dtS` of wall time, moves the playhead and returns the frame to draw,
   * or null when closed. Call once per animation frame.
   */
  tick(dtS: number, nowMs: number = performance.now()): ReplayFrame | null {
    const p = this.playback;
    const part = this.source?.parts[this.partIndex];
    if (p === null || part === undefined) return null;
    this.countFrame(nowMs);
    p.advance(dtS);
    const jumped = p.jumps !== this.seenJumps;
    this.seenJumps = p.jumps;
    this.strip.setPlayhead(p.time);
    this.showTime();
    return {
      state: p.frame(),
      camera: this.cameraValue,
      jumped,
      hidden: objectsHitBy(part.collisions, p.time),
      coveredPx: this.panelHeight,
    };
  }

  private countFrame(nowMs: number): void {
    if (this.lastTickMs !== null) {
      this.intervals.push(nowMs - this.lastTickMs);
      if (this.intervals.length > FPS_WINDOW) this.intervals.shift();
      const mean = this.intervals.reduce((a, b) => a + b, 0) / this.intervals.length;
      if (mean > 0) this.root.dataset['fps'] = (1000 / mean).toFixed(1);
    }
    this.lastTickMs = nowMs;
  }

  /** The time readout and the scrubber, when the time moved by a hundredth of a second. */
  private showTime(): void {
    const p = this.playback;
    if (p === null) return;
    const t = Math.round(p.time * 100) / 100;
    if (t !== this.shownTime) {
      this.shownTime = t;
      const text = S.time(p.time - p.startTime, p.duration);
      this.timeText.textContent = text;
      this.scrub.value = String(p.time);
      this.scrub.setAttribute('aria-valuetext', text);
    }
    if (p.playing !== this.shownPlaying) this.showControls();
  }

  private showControls(): void {
    const p = this.playback;
    if (p === null) return;
    this.shownPlaying = p.playing;
    this.playButton.textContent = p.playing ? S.pause : S.play;
    this.root.dataset['playing'] = String(p.playing);
    this.root.dataset['camera'] = this.cameraValue;
    this.root.dataset['speed'] = String(p.speed);
    for (const [speed, b] of this.speedButtons)
      b.setAttribute('aria-pressed', String(speed === p.speed));
    for (const [camera, b] of this.cameraButtons)
      b.setAttribute('aria-pressed', String(camera === this.cameraValue));
  }
}
