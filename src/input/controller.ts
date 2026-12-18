/**
 * The input layer's entry point for the main thread's frame loop (docs/spec.md, sections 2 and 7).
 * Once per animation frame the app calls `sample(nowMs, speed)` and posts the returned `message`
 * to the physics worker; the HUD reads `display`.
 *
 * The only vehicle value the input layer takes is the speed, for the keyboard steering range
 * (Product Rule 2): it is passed in, never read from the physics.
 */

import type { AidSwitches, DriverInput } from '../physics/types';
import type { InputMessage } from '../worker/protocol';
import { PROTOCOL_VERSION } from '../worker/protocol';
import type { InputBindings } from './bindings';
import type { GetGamepads } from './gamepad';
import { readGamepad } from './gamepad';
import type { GamepadFrame, InputDisplay, InputState, KeyboardFrame, MouseFrame } from './mapping';
import { INITIAL_INPUT_STATE, stepInput, withPadBaseline } from './mapping';
import type { InputTuning } from './tuning';

/** Settings the input passes through unchanged. Drills set the aids (spec 4.5). */
export interface InputSettings {
  aids: AidSwitches;
}

export interface InputSample {
  input: DriverInput;
  display: InputDisplay;
  /** The `input` message for the worker, stamped with the sampling time. */
  message: InputMessage;
}

export interface InputControllerDeps {
  /** Keyboard state for this frame (a `KeyboardTracker`'s `frame`). */
  keyboard: () => KeyboardFrame;
  /** `navigator.getGamepads`, or a stand-in. */
  getGamepads: GetGamepads;
  /**
   * The mouse pointer for this frame (a `MouseTracker`'s `frame`), null while mouse steering is
   * off. Absent: no mouse steering.
   */
  mouse?: () => MouseFrame | null;
  /**
   * Whether the page is visible and focused (`browserPageActive`). While it is not, the gamepad is
   * held at neutral: browsers differ (some freeze the last values), and the car must not keep
   * steering or accelerating on a pad the driver cannot see the effect of. Defaults to
   * `browserPageActive`; tests pass a stand-in.
   */
  pageActive?: () => boolean;
  bindings: InputBindings;
  tuning: InputTuning;
  settings: InputSettings;
}

const NEUTRAL_PAD: GamepadFrame = { steerAxis: 0, throttle: 0, brake: 0 };

/** Whether the page is visible and has the focus, or always true without a document. */
export function browserPageActive(): boolean {
  if (typeof document === 'undefined') return true;
  return document.visibilityState === 'visible' && document.hasFocus();
}

/** Builds the worker's `input` message (protocol contract, `src/worker/protocol.ts`). */
export function makeInputMessage(input: DriverInput, sampledAtMs: number): InputMessage {
  return { v: PROTOCOL_VERSION, type: 'input', input, sampledAtMs };
}

export class InputController {
  private state: InputState = INITIAL_INPUT_STATE;
  private lastMs: number | null = null;
  private wasActive = true;

  constructor(private readonly deps: InputControllerDeps) {}

  /** Replaces the bindings (remapping, #27). */
  setBindings(bindings: InputBindings): void {
    this.deps.bindings = bindings;
  }

  /** Replaces the aid switches and other pass-through settings (drills). */
  setSettings(settings: InputSettings): void {
    this.deps.settings = settings;
  }

  /** Centres the steering and releases the pedals (new run, reset). */
  reset(): void {
    this.state = INITIAL_INPUT_STATE;
    this.lastMs = null;
    this.wasActive = true;
  }

  /**
   * Samples the devices once. `nowMs` is the frame time on the main thread's `performance.now()`
   * clock (the `requestAnimationFrame` timestamp); `speed` is the car's speed, m/s.
   */
  sample(nowMs: number, speed: number): InputSample {
    const dt = this.lastMs === null ? 0 : (nowMs - this.lastMs) / 1000;
    this.lastMs = nowMs;
    const pad = readGamepad(this.deps.getGamepads, this.deps.bindings.gamepad);
    const active = (this.deps.pageActive ?? browserPageActive)();
    const gamepad = pad && !active ? NEUTRAL_PAD : pad;
    // While unfocused, and on the first frame back, the pad's current values become the baseline:
    // the forced neutral, then a trigger resting pressed, never count as a move.
    const before =
      !active || !this.wasActive
        ? withPadBaseline(this.state, gamepad, this.deps.tuning)
        : this.state;
    this.wasActive = active;
    // While unfocused the mouse does not steer either (the keyboard takes over and the steering
    // returns to centre); back in focus, the pointer's position becomes its baseline as it is.
    const mouse = active ? (this.deps.mouse?.() ?? null) : null;
    const frame = { keyboard: this.deps.keyboard(), gamepad, mouse };
    const { state, display } = stepInput(before, frame, speed, dt, this.deps.tuning);
    this.state = state;
    const a = this.deps.settings.aids;
    const input: DriverInput = {
      ...state.smoothed,
      handbrake: false, // no MVP input binds it
      aids: { abs: a.abs, tcs: a.tcs, esc: a.esc },
    };
    return { input, display, message: makeInputMessage(input, nowMs) };
  }
}
