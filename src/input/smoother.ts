/**
 * The input smoothing, stepped at the physics step (docs/spec.md, sections 2 and 7; Product
 * Rules 2 and 4; owner review R45).
 *
 * The main thread posts the raw device state (`DeviceFrame`: the bound keys held, the gamepad and
 * the mouse) with its sampling time (`./sampler.ts`); the physics worker holds the latest due
 * frame and calls `step` once per 1 ms physics step with the simulated speed. The keyboard ramps,
 * the gamepad and mouse rate limits and the speed-sensitive keyboard steering range then advance
 * on simulation time, never on the display's frame time, so the same key presses give the same
 * inputs at any frame rate.
 *
 * Pure: no DOM, no clock. The only vehicle value it takes is the speed, as a number, for the
 * keyboard steering range (Product Rule 2). Everything it computes is shown on the HUD: the
 * smoothed input is in every snapshot (the state's `input`), the raw request in the snapshot's
 * `input` display.
 */

import type {
  GamepadFrame,
  InputDisplay,
  InputState,
  KeyboardFrame,
  MouseFrame,
  SmoothedInput,
} from './mapping';
import { INITIAL_INPUT_STATE, stepInput, withPadBaseline } from './mapping';
import type { InputTuning } from './tuning';

/** The raw device state, as the main thread last sampled it. */
export interface DeviceFrame {
  /** The bound driving actions held. */
  keyboard: KeyboardFrame;
  /** The gamepad's bound axes, null without a supported pad. */
  gamepad: GamepadFrame | null;
  /** The mouse pointer, null while mouse steering is off or no pointer was seen. */
  mouse: MouseFrame | null;
  /**
   * Whether the page is visible and focused. While it is not, the gamepad is held at neutral (some
   * browsers freeze its last values) and the mouse does not steer.
   */
  pageActive: boolean;
}

export const NO_KEYS: KeyboardFrame = {
  steerLeft: false,
  steerRight: false,
  throttle: false,
  brake: false,
  halfPedal: false,
};

/** No key held, no pad, no pointer, page active. */
export const NEUTRAL_DEVICE_FRAME: DeviceFrame = {
  keyboard: NO_KEYS,
  gamepad: null,
  mouse: null,
  pageActive: true,
};

const NEUTRAL_PAD: GamepadFrame = { steerAxis: 0, throttle: 0, brake: 0 };

export class InputSmoother {
  private state: InputState = INITIAL_INPUT_STATE;
  private wasActive = true;

  constructor(private readonly tuning: InputTuning) {}

  /** Centres the steering and releases the pedals (new run, resume). */
  reset(): void {
    this.state = INITIAL_INPUT_STATE;
    this.wasActive = true;
  }

  /**
   * Advances the smoothing by `dt`, s, with the device state `frame` and the car's speed `speed`,
   * m/s (for the keyboard steering range only).
   */
  step(
    frame: DeviceFrame,
    speed: number,
    dt: number,
  ): { smoothed: SmoothedInput; display: InputDisplay } {
    const active = frame.pageActive;
    const gamepad = frame.gamepad && !active ? NEUTRAL_PAD : frame.gamepad;
    // While unfocused, and on the first step back, the pad's current values become the baseline:
    // the forced neutral, then a trigger resting pressed, never count as a move.
    const before =
      !active || !this.wasActive ? withPadBaseline(this.state, gamepad, this.tuning) : this.state;
    this.wasActive = active;
    // While unfocused the mouse does not steer either (the keyboard takes over and the steering
    // returns to centre); back in focus, the pointer's position becomes its baseline as it is.
    const mouse = active ? frame.mouse : null;
    const { state, display } = stepInput(
      before,
      { keyboard: frame.keyboard, gamepad, mouse },
      speed,
      dt,
      this.tuning,
    );
    this.state = state;
    return { smoothed: state.smoothed, display };
  }
}
