/**
 * Default control bindings (docs/spec.md, section 7). Remapping (#27) replaces this object; the
 * rest of the input layer reads bindings only through an `InputBindings` value.
 *
 * Keys are `KeyboardEvent.code` values (physical key positions), so WASD stays in the same place
 * on any keyboard layout. Gamepad indices follow the W3C "standard" mapping.
 */
export interface InputBindings {
  keyboard: {
    steerLeft: readonly string[];
    steerRight: readonly string[];
    throttle: readonly string[];
    brake: readonly string[];
    /** Held: caps throttle and brake at the Shift cap (spec 7). */
    halfPedal: readonly string[];
  };
  gamepad: {
    /** Axis index of the steering stick, negative to the left. */
    steerAxis: number;
    /** Button index of the throttle trigger (value 0..1). */
    throttleButton: number;
    /** Button index of the brake trigger (value 0..1). */
    brakeButton: number;
  };
}

export const DEFAULT_BINDINGS: InputBindings = {
  keyboard: {
    steerLeft: ['ArrowLeft', 'KeyA'],
    steerRight: ['ArrowRight', 'KeyD'],
    throttle: ['ArrowUp', 'KeyW'],
    brake: ['ArrowDown', 'KeyS'],
    halfPedal: ['ShiftLeft', 'ShiftRight'],
  },
  gamepad: {
    steerAxis: 0, // left stick, horizontal
    throttleButton: 7, // right trigger
    brakeButton: 6, // left trigger
  },
};

/** Every key code the bindings use, for the keyboard adapter. */
export function boundKeyCodes(bindings: InputBindings): Set<string> {
  const k = bindings.keyboard;
  return new Set([...k.steerLeft, ...k.steerRight, ...k.throttle, ...k.brake, ...k.halfPedal]);
}
