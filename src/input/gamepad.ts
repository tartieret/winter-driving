/**
 * Gamepad adapter: reads the first connected gamepad with the W3C `standard` mapping each time the
 * input sampler polls it (every 4 ms: ./sampler.ts) from `navigator.getGamepads()` (the Gamepad API has no events for axis changes, so it is polled).
 * A pad without the standard mapping may put something else at axis 0 or buttons 6 and 7, so it is
 * treated as unsupported until gamepad remapping exists (the controls screen, #27, remaps keys
 * only).
 */

import type { InputBindings } from './bindings';
import type { GamepadFrame } from './mapping';

/** The part of `Gamepad` the adapter reads. */
export interface GamepadLike {
  readonly connected: boolean;
  /** `'standard'` when the browser maps the pad to the W3C standard layout, else `''`. */
  readonly mapping: string;
  readonly axes: readonly number[];
  readonly buttons: readonly { readonly value: number }[];
}

/** `navigator.getGamepads`, or a stand-in in tests. */
export type GetGamepads = () => readonly (GamepadLike | null)[];

const finiteOr0 = (x: number | undefined): number =>
  x !== undefined && Number.isFinite(x) ? x : 0;

/** The bound axes of the first connected standard-mapped gamepad, or null when there is none. */
export function readGamepad(
  getGamepads: GetGamepads,
  bindings: InputBindings['gamepad'],
): GamepadFrame | null {
  let pads: readonly (GamepadLike | null)[];
  try {
    pads = getGamepads();
  } catch {
    // Some browsers throw when the page is not allowed to use gamepads.
    return null;
  }
  const pad = pads.find(
    (p): p is GamepadLike => p !== null && p.connected && p.mapping === 'standard',
  );
  if (!pad) return null;
  return {
    steerAxis: finiteOr0(pad.axes[bindings.steerAxis]),
    throttle: finiteOr0(pad.buttons[bindings.throttleButton]?.value),
    brake: finiteOr0(pad.buttons[bindings.brakeButton]?.value),
  };
}

/** `navigator.getGamepads` bound to the navigator, or a function returning none without the API. */
export function browserGetGamepads(): GetGamepads {
  if (typeof navigator === 'undefined' || typeof navigator.getGamepads !== 'function') {
    return () => [];
  }
  return () => navigator.getGamepads();
}
