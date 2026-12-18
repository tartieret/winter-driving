/**
 * Gamepad rumble (docs/spec.md, section 9; issue #34) through the Gamepad API's
 * `vibrationActuator`, where the browser and the pad support it; elsewhere it does nothing. It
 * drives the pad the input layer reads (`readGamepad`, src/input/gamepad.ts: the first connected
 * pad with the standard mapping) with the motor levels of `rumbleCue` (`./cues.ts`).
 *
 * A `dual-rumble` effect plays for a fixed time, so the cue is sent again every
 * `RUMBLE_REFRESH_MS` while it lasts, each effect a little longer than the refresh so the motors
 * do not stop in between; when the cue falls to zero, or the drive stops, the pad is reset at once.
 */

import type { GetGamepads } from '../input/gamepad';
import type { RumbleCue } from './cues';

/** How often a lasting cue is sent again, ms. */
export const RUMBLE_REFRESH_MS = 50;
/** Length of each effect sent, ms (longer than the refresh, so the motors run on). */
export const RUMBLE_EFFECT_MS = 120;
/** A change in either motor level larger than this is sent at once, without waiting. */
const RUMBLE_CHANGE = 0.1;

/** The part of `GamepadHapticActuator` used here. */
export interface RumbleActuator {
  playEffect?: (
    type: 'dual-rumble',
    params: {
      startDelay?: number;
      duration?: number;
      strongMagnitude?: number;
      weakMagnitude?: number;
    },
  ) => Promise<unknown>;
  reset?: () => Promise<unknown>;
}

/** The part of `Gamepad` used here. */
export interface RumblePad {
  readonly connected: boolean;
  readonly mapping: string;
  readonly vibrationActuator?: RumbleActuator | null;
}

/** The pad that rumbles, or null: the first connected standard pad, if it has an actuator. */
function rumblePad(getGamepads: () => readonly (RumblePad | null)[]): RumbleActuator | null {
  let pads: readonly (RumblePad | null)[];
  try {
    pads = getGamepads();
  } catch {
    return null;
  }
  const pad = pads.find(
    (p): p is RumblePad => p !== null && p.connected && p.mapping === 'standard',
  );
  const actuator = pad?.vibrationActuator;
  return actuator && typeof actuator.playEffect === 'function' ? actuator : null;
}

const ignore = (promise: Promise<unknown> | undefined): void => {
  // A pad unplugged mid-effect, or a browser that rejects the effect: nothing to do.
  promise?.catch(() => undefined);
};

export class Rumble {
  private readonly getGamepads: () => readonly (RumblePad | null)[];
  /** The levels last sent, and when (ms), or null when the motors are still. */
  private sent: { cue: RumbleCue; atMs: number; actuator: RumbleActuator } | null = null;

  constructor(getGamepads: GetGamepads | (() => readonly (RumblePad | null)[])) {
    this.getGamepads = getGamepads as () => readonly (RumblePad | null)[];
  }

  /** Sends the motor levels of one snapshot; `nowMs` is the page clock. */
  update(cue: RumbleCue, nowMs: number): void {
    const still = cue.strong <= 0 && cue.weak <= 0;
    if (still) {
      this.stop();
      return;
    }
    const last = this.sent;
    if (
      last &&
      nowMs - last.atMs < RUMBLE_REFRESH_MS &&
      Math.abs(cue.strong - last.cue.strong) <= RUMBLE_CHANGE &&
      Math.abs(cue.weak - last.cue.weak) <= RUMBLE_CHANGE
    )
      return;
    const actuator = rumblePad(this.getGamepads);
    if (!actuator?.playEffect) {
      this.sent = null;
      return;
    }
    try {
      ignore(
        actuator.playEffect('dual-rumble', {
          startDelay: 0,
          duration: RUMBLE_EFFECT_MS,
          strongMagnitude: cue.strong,
          weakMagnitude: cue.weak,
        }),
      );
    } catch {
      this.sent = null;
      return;
    }
    this.sent = { cue: { ...cue }, atMs: nowMs, actuator };
  }

  /** Stops the motors now (cue at zero, pause, menus, end of a run). */
  stop(): void {
    const last = this.sent;
    this.sent = null;
    if (!last) return;
    try {
      ignore(last.actuator.reset?.());
    } catch {
      // Unplugged: the motors stop with it.
    }
  }
}
