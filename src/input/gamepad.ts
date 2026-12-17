/**
 * Gamepad adapter: reads the first connected gamepad once per frame from `navigator.getGamepads()`
 * (the Gamepad API has no events for axis changes, so it is polled).
 */

import type { InputBindings } from './bindings';
import type { GamepadFrame } from './mapping';

/** The part of `Gamepad` the adapter reads. */
export interface GamepadLike {
  readonly connected: boolean;
  readonly axes: readonly number[];
  readonly buttons: readonly { readonly value: number }[];
}

/** `navigator.getGamepads`, or a stand-in in tests. */
export type GetGamepads = () => readonly (GamepadLike | null)[];

const finiteOr0 = (x: number | undefined): number =>
  x !== undefined && Number.isFinite(x) ? x : 0;

/** The bound axes of the first connected gamepad, or null when none is connected. */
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
  const pad = pads.find((p): p is GamepadLike => p !== null && p.connected);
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
