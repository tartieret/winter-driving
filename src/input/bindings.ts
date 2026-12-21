/**
 * Control bindings (docs/spec.md, section 7): the defaults, and the remapping the controls screen
 * does (#27, owner review R37), stored with the settings (`src/ui/storage.ts`). The rest of the
 * input layer reads bindings only through an `InputBindings` value.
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

/** The keyboard actions a driver can rebind. */
export type KeyboardAction = keyof InputBindings['keyboard'];

/** The keyboard actions, in the order the controls screen lists them. */
export const KEYBOARD_ACTIONS: readonly KeyboardAction[] = [
  'throttle',
  'brake',
  'steerLeft',
  'steerRight',
  'halfPedal',
];

/** Keys each action shows on the controls screen, filled or empty (the defaults bind two). */
export const KEY_SLOTS_PER_ACTION = 2;

/** Most keys one action may hold (the storage's limit, `src/ui/storage.ts`). */
export const MAX_KEYS_PER_ACTION = 8;

/**
 * Keys that cannot drive: the app's own keys (R restart, C camera, Esc pause, Space starts a drill
 * waiting at its start; `src/app/app.ts`),
 * the keys that work the menus (Tab moves the focus, Enter and Space press the focused button or
 * toggle a checkbox: bound, they would be taken from the menus), and the modifiers the keyboard
 * adapter leaves to the browser (a key held with Ctrl, Alt or Meta never drives, so those keys
 * themselves cannot). Stored bindings that use one of these fall back to the defaults.
 */
export const RESERVED_KEY_CODES: ReadonlySet<string> = new Set([
  'KeyR',
  'KeyC',
  'Escape',
  'Tab',
  'Enter',
  'NumpadEnter',
  'Space',
  'ControlLeft',
  'ControlRight',
  'AltLeft',
  'AltRight',
  'MetaLeft',
  'MetaRight',
  'OSLeft',
  'OSRight',
  'ContextMenu',
]);

/** Whether a `KeyboardEvent.code` can be stored (the storage's pattern: letters and digits). */
export function isStorableKeyCode(code: string): boolean {
  return code.length > 0 && code.length <= 32 && /^[A-Za-z0-9]+$/.test(code);
}

/** A deep copy, so a stored or edited copy never shares arrays with another. */
export function cloneBindings(b: InputBindings): InputBindings {
  return {
    keyboard: {
      steerLeft: [...b.keyboard.steerLeft],
      steerRight: [...b.keyboard.steerRight],
      throttle: [...b.keyboard.throttle],
      brake: [...b.keyboard.brake],
      halfPedal: [...b.keyboard.halfPedal],
    },
    gamepad: { ...b.gamepad },
  };
}

/** Whether two bindings bind the same keys and gamepad controls, in the same order. */
export function bindingsEqual(a: InputBindings, b: InputBindings): boolean {
  const same = (x: readonly string[], y: readonly string[]): boolean =>
    x.length === y.length && x.every((c, i) => c === y[i]);
  return (
    KEYBOARD_ACTIONS.every((action) => same(a.keyboard[action], b.keyboard[action])) &&
    a.gamepad.steerAxis === b.gamepad.steerAxis &&
    a.gamepad.throttleButton === b.gamepad.throttleButton &&
    a.gamepad.brakeButton === b.gamepad.brakeButton
  );
}

/** The outcome of `rebindKey`. */
export type RebindResult =
  | {
      ok: true;
      bindings: InputBindings;
      /** The action the key was taken from, if it was bound elsewhere (it got this slot's key). */
      movedFrom: KeyboardAction | null;
      /**
       * The key `movedFrom` got in place of the moved one (this slot's previous key), or null when
       * the slot was empty and `movedFrom` simply lost the key (or nothing moved).
       */
      replacedBy: string | null;
    }
  | {
      ok: false;
      /**
       * `reserved`: an app key, a menu key (Tab, Enter, Space) or a modifier; `invalid`: not a storable key code;
       * `onlyKey`: the key is the only one of `action`, which would be left with none.
       */
      reason: 'reserved' | 'invalid' | 'onlyKey';
      action: KeyboardAction | null;
    };

/**
 * Binds `code` to `action`'s key slot `slot` (0-based; `slot` equal to the action's key count adds
 * a key). A key bound to another action moves here and that action gets this slot's previous key
 * in its place, so every action keeps a key and no key drives two actions. A key already in the
 * same action swaps slots. Returns a new bindings value; `bindings` is not changed.
 */
export function rebindKey(
  bindings: InputBindings,
  action: KeyboardAction,
  slot: number,
  code: string,
): RebindResult {
  if (RESERVED_KEY_CODES.has(code)) return { ok: false, reason: 'reserved', action: null };
  if (!isStorableKeyCode(code)) return { ok: false, reason: 'invalid', action: null };
  const next = cloneBindings(bindings);
  const k = next.keyboard as Record<KeyboardAction, string[]>;
  const keys = k[action];
  if (!Number.isInteger(slot) || slot < 0 || slot > keys.length || slot >= MAX_KEYS_PER_ACTION)
    return { ok: false, reason: 'invalid', action: null };
  const previous = keys[slot] ?? null;
  if (previous === code) return { ok: true, bindings: next, movedFrom: null, replacedBy: null };

  const owner = KEYBOARD_ACTIONS.find((a) => k[a].includes(code)) ?? null;
  if (owner === action) {
    // Already one of this action's keys: swap the two slots (or move it to the new slot).
    const at = keys.indexOf(code);
    if (previous === null) keys.splice(at, 1);
    else keys[at] = previous;
    keys[Math.min(slot, keys.length)] = code;
    return { ok: true, bindings: next, movedFrom: null, replacedBy: null };
  }
  if (owner !== null) {
    const ownerKeys = k[owner];
    const at = ownerKeys.indexOf(code);
    if (previous !== null) ownerKeys[at] = previous;
    else if (ownerKeys.length > 1) ownerKeys.splice(at, 1);
    else return { ok: false, reason: 'onlyKey', action: owner };
  }
  keys[slot] = code;
  return {
    ok: true,
    bindings: next,
    movedFrom: owner,
    replacedBy: owner === null ? null : previous,
  };
}
