/**
 * Gamepad buttons for the menus and the run's commands (issue #165, owner review R59): which
 * buttons of the first connected standard-mapped pad were pressed since the last poll. The app
 * shell (src/app/app.ts) polls it every animation frame and maps A, B, X, Start and the D-pad to
 * its actions. Driving reads the pad through `readGamepad` (./gamepad.ts) and never through this:
 * the buttons here (A, B, X, Start, D-pad up and down) are not the driving controls (the left
 * stick and the triggers, ./bindings.ts), so a command never moves the car.
 */

import type { GamepadLike, GetGamepads } from './gamepad';

/** Button indices of the W3C standard mapping that the app uses. */
export const PAD_BUTTON = {
  /** Bottom face button (Xbox A, PlayStation cross): confirm, start a run. */
  a: 0,
  /** Right face button (Xbox B, PlayStation circle): back, as Esc. */
  b: 1,
  /** Left face button (Xbox X, PlayStation square): retry, as R. */
  x: 2,
  /** Start (Xbox menu, PlayStation options): pause and resume. */
  start: 9,
  up: 12,
  down: 13,
} as const;

/** The buttons watched, in the order a poll reports them. */
const WATCHED: readonly number[] = Object.values(PAD_BUTTON);

/** A button counts as pressed at half travel or more (the face buttons are 0 or 1). */
const PRESSED_AT = 0.5;

/** Reports each watched button once per press: when it goes down, not while it is held. */
export class PadButtonEdges {
  private held = new Set<number>();
  /** The first poll only learns what is held, so a button held at start-up does not act. */
  private primed = false;

  constructor(private readonly getGamepads: GetGamepads) {}

  /** The watched buttons pressed since the last poll, in `PAD_BUTTON` order. */
  poll(): number[] {
    const pad = firstStandardPad(this.getGamepads);
    const down = new Set<number>();
    if (pad !== null) {
      for (const b of WATCHED) if ((pad.buttons[b]?.value ?? 0) >= PRESSED_AT) down.add(b);
    }
    const pressed = this.primed ? WATCHED.filter((b) => down.has(b) && !this.held.has(b)) : [];
    this.held = down;
    this.primed = true;
    return pressed;
  }
}

function firstStandardPad(getGamepads: GetGamepads): GamepadLike | null {
  let pads: readonly (GamepadLike | null)[];
  try {
    pads = getGamepads();
  } catch {
    return null;
  }
  return (
    pads.find((p): p is GamepadLike => p !== null && p.connected && p.mapping === 'standard') ??
    null
  );
}
