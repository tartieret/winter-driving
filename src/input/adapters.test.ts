import { describe, expect, it } from 'vitest';
import { isInputMessage } from '../worker/protocol';
import { DEFAULT_BINDINGS, type InputBindings } from './bindings';
import { InputController } from './controller';
import type { GamepadLike } from './gamepad';
import { readGamepad } from './gamepad';
import { KeyboardTracker, isControlTarget, isEditableTarget } from './keyboard';
import { INPUT_TUNING } from './tuning';

/** A key event for a plain EventTarget (no DOM in the Node test environment). */
function keyEvent(
  type: 'keydown' | 'keyup',
  code: string,
  mods: { ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean } = {},
): Event & { prevented: boolean } {
  const e = new Event(type) as Event & { code: string; prevented: boolean };
  e.code = code;
  Object.assign(e, mods);
  e.prevented = false;
  e.preventDefault = () => {
    e.prevented = true;
  };
  return e;
}

class FakeDocument extends EventTarget {
  visibilityState = 'visible';
}

describe('KeyboardTracker', () => {
  it('tracks held bound keys from keydown and keyup', () => {
    const target = new EventTarget();
    const kb = new KeyboardTracker(target, DEFAULT_BINDINGS);
    target.dispatchEvent(keyEvent('keydown', 'KeyA'));
    target.dispatchEvent(keyEvent('keydown', 'ArrowUp'));
    target.dispatchEvent(keyEvent('keydown', 'ShiftLeft'));
    expect(kb.frame()).toEqual({
      steerLeft: true,
      steerRight: false,
      throttle: true,
      brake: false,
      halfPedal: true,
    });
    target.dispatchEvent(keyEvent('keyup', 'KeyA'));
    expect(kb.frame().steerLeft).toBe(false);
  });

  it('keeps an action held while either of its keys is held', () => {
    const target = new EventTarget();
    const kb = new KeyboardTracker(target, DEFAULT_BINDINGS);
    target.dispatchEvent(keyEvent('keydown', 'KeyD'));
    target.dispatchEvent(keyEvent('keydown', 'ArrowRight'));
    target.dispatchEvent(keyEvent('keyup', 'KeyD'));
    expect(kb.frame().steerRight).toBe(true);
  });

  it('prevents the default only for bound keys, and ignores unbound ones', () => {
    const target = new EventTarget();
    const kb = new KeyboardTracker(target, DEFAULT_BINDINGS);
    const bound = keyEvent('keydown', 'ArrowDown');
    const other = keyEvent('keydown', 'KeyQ');
    target.dispatchEvent(bound);
    target.dispatchEvent(other);
    expect(bound.prevented).toBe(true);
    expect(other.prevented).toBe(false);
    expect(kb.frame().brake).toBe(true);
  });

  it('leaves keys typed into an editable element to the page', () => {
    class FakeInput extends EventTarget {
      tagName = 'INPUT';
    }
    const field = new FakeInput();
    const kb = new KeyboardTracker(field, DEFAULT_BINDINGS);
    const e = keyEvent('keydown', 'KeyW');
    field.dispatchEvent(e);
    expect(e.prevented).toBe(false);
    expect(kb.frame().throttle).toBe(false);
    expect(isEditableTarget({ tagName: 'textarea' })).toBe(true);
    expect(isEditableTarget({ tagName: 'DIV', isContentEditable: true })).toBe(true);
    expect(isEditableTarget({ tagName: 'CANVAS' })).toBe(false);
    expect(isEditableTarget(null)).toBe(false);
  });

  it('leaves keys pressed on a focused menu control to the menus', () => {
    class FakeButton extends EventTarget {
      tagName = 'BUTTON';
    }
    const button = new FakeButton();
    const kb = new KeyboardTracker(button, DEFAULT_BINDINGS);
    const e = keyEvent('keydown', 'ArrowDown');
    button.dispatchEvent(e);
    expect(e.prevented).toBe(false);
    expect(kb.frame().brake).toBe(false);
    expect(isControlTarget({ tagName: 'a' })).toBe(true);
    expect(isControlTarget({ tagName: 'SUMMARY' })).toBe(true);
    const withRole = (role: string | null) => ({ tagName: 'DIV', getAttribute: () => role });
    expect(isControlTarget(withRole('checkbox'))).toBe(true);
    expect(isControlTarget(withRole('button'))).toBe(true);
    expect(isControlTarget(withRole(null))).toBe(false);
    expect(isControlTarget({ tagName: 'CANVAS' })).toBe(false);
    expect(isControlTarget({ tagName: 'BODY' })).toBe(false);
    expect(isControlTarget(null)).toBe(false);
  });

  it('leaves browser shortcuts (Ctrl, Meta, Alt held) to the browser', () => {
    const target = new EventTarget();
    const kb = new KeyboardTracker(target, DEFAULT_BINDINGS);
    for (const mods of [{ ctrlKey: true }, { metaKey: true }, { altKey: true }]) {
      const e = keyEvent('keydown', 'KeyA', mods);
      target.dispatchEvent(e);
      expect(e.prevented).toBe(false);
    }
    expect(kb.frame().steerLeft).toBe(false);
  });

  it('releases every key on a Meta press or release (macOS drops keyup while Cmd is held)', () => {
    const target = new EventTarget();
    const kb = new KeyboardTracker(target, DEFAULT_BINDINGS);
    target.dispatchEvent(keyEvent('keydown', 'KeyW'));
    target.dispatchEvent(keyEvent('keydown', 'MetaLeft'));
    expect(kb.frame().throttle).toBe(false);
    target.dispatchEvent(keyEvent('keydown', 'KeyA'));
    target.dispatchEvent(keyEvent('keyup', 'MetaRight'));
    expect(kb.frame().steerLeft).toBe(false);
  });

  it('releases every key when the window loses focus', () => {
    const target = new EventTarget();
    const kb = new KeyboardTracker(target, DEFAULT_BINDINGS);
    target.dispatchEvent(keyEvent('keydown', 'KeyW'));
    target.dispatchEvent(new Event('blur'));
    expect(kb.frame().throttle).toBe(false);
  });

  it('releases every key when the tab is hidden', () => {
    const target = new EventTarget();
    const doc = new FakeDocument();
    const kb = new KeyboardTracker(target, DEFAULT_BINDINGS, doc);
    target.dispatchEvent(keyEvent('keydown', 'KeyS'));
    doc.visibilityState = 'hidden';
    doc.dispatchEvent(new Event('visibilitychange'));
    expect(kb.frame().brake).toBe(false);
  });

  it('uses replaced bindings and stops listening after dispose', () => {
    const target = new EventTarget();
    const kb = new KeyboardTracker(target, DEFAULT_BINDINGS);
    const remapped: InputBindings = {
      ...DEFAULT_BINDINGS,
      keyboard: { ...DEFAULT_BINDINGS.keyboard, throttle: ['KeyI'] },
    };
    kb.setBindings(remapped);
    target.dispatchEvent(keyEvent('keydown', 'KeyW'));
    target.dispatchEvent(keyEvent('keydown', 'KeyI'));
    expect(kb.frame().throttle).toBe(true);
    kb.dispose();
    target.dispatchEvent(keyEvent('keydown', 'KeyA'));
    expect(kb.frame().steerLeft).toBe(false);
  });
});

const pad = (
  axes: number[],
  lt: number,
  rt: number,
  connected = true,
  mapping = 'standard',
): GamepadLike => ({
  connected,
  mapping,
  axes,
  buttons: Array.from({ length: 16 }, (_, i) => ({ value: i === 6 ? lt : i === 7 ? rt : 0 })),
});

describe('readGamepad', () => {
  it('reads the left stick and triggers of the first connected pad', () => {
    const frame = readGamepad(
      () => [null, pad([0, 0], 0, 0, false), pad([-0.5, 0.2], 0.3, 0.8)],
      DEFAULT_BINDINGS.gamepad,
    );
    expect(frame).toEqual({ steerAxis: -0.5, throttle: 0.8, brake: 0.3 });
  });

  it('uses only pads with the standard mapping', () => {
    const frame = readGamepad(
      () => [pad([0.9, 0], 1, 1, true, ''), pad([-0.25, 0], 0, 0.5)],
      DEFAULT_BINDINGS.gamepad,
    );
    expect(frame).toEqual({ steerAxis: -0.25, throttle: 0.5, brake: 0 });
    expect(readGamepad(() => [pad([1, 0], 0, 1, true, '')], DEFAULT_BINDINGS.gamepad)).toBeNull();
  });

  it('returns null when no pad is connected or the API throws', () => {
    expect(readGamepad(() => [null, null], DEFAULT_BINDINGS.gamepad)).toBeNull();
    expect(
      readGamepad(() => {
        throw new Error('not allowed');
      }, DEFAULT_BINDINGS.gamepad),
    ).toBeNull();
  });

  it('reads missing or non-finite values as zero', () => {
    const odd: GamepadLike = {
      connected: true,
      mapping: 'standard',
      axes: [Number.NaN],
      buttons: [],
    };
    expect(readGamepad(() => [odd], DEFAULT_BINDINGS.gamepad)).toEqual({
      steerAxis: 0,
      throttle: 0,
      brake: 0,
    });
  });
});

describe('InputController', () => {
  const settings = { aids: { abs: true, tcs: false, esc: true } };

  it('samples once per frame and builds a valid, timestamped input message', () => {
    let held = {
      steerLeft: true,
      steerRight: false,
      throttle: true,
      brake: false,
      halfPedal: false,
    };
    const c = new InputController({
      keyboard: () => held,
      getGamepads: () => [],
      bindings: DEFAULT_BINDINGS,
      tuning: INPUT_TUNING,
      settings,
    });
    const first = c.sample(1000, 0);
    expect(first.input.steer).toBe(0); // first frame: no elapsed time
    const second = c.sample(1100, 0);
    expect(second.input.steer).toBeCloseTo(0.1 / 0.75, 12);
    expect(second.input.throttle).toBeCloseTo(0.2, 12);
    expect(second.input.handbrake).toBe(false);
    expect(second.input.aids).toEqual(settings.aids);
    expect(second.input.aids).not.toBe(settings.aids);
    expect(second.message.sampledAtMs).toBe(1100);
    expect(isInputMessage(second.message)).toBe(true);
    held = { ...held, steerLeft: false, throttle: false };
    c.reset();
    expect(c.sample(5000, 0).input.throttle).toBe(0);
  });

  it('uses the gamepad when it shows input', () => {
    const c = new InputController({
      keyboard: () => ({
        steerLeft: false,
        steerRight: false,
        throttle: false,
        brake: false,
        halfPedal: false,
      }),
      getGamepads: () => [pad([-1, 0], 0, 1)],
      bindings: DEFAULT_BINDINGS,
      tuning: INPUT_TUNING,
      settings,
    });
    c.sample(0, 0);
    const s = c.sample(100, 0);
    expect(s.display.source).toBe('gamepad');
    expect(s.input.throttle).toBe(1);
    expect(s.input.steer).toBeCloseTo(0.1 * (720 / 525), 12);
  });
  it('steers with the mouse when it moves, and not while the page is unfocused', () => {
    let x: number | null = 0.45; // half of the full-lock distance, right of centre
    let active = true;
    const c = new InputController({
      keyboard: () => ({
        steerLeft: false,
        steerRight: false,
        throttle: false,
        brake: false,
        halfPedal: false,
      }),
      getGamepads: () => [],
      mouse: () => (x === null ? null : { x }),
      pageActive: () => active,
      bindings: DEFAULT_BINDINGS,
      tuning: INPUT_TUNING,
      settings,
    });
    // A pointer resting off centre at the start does not steer.
    expect(c.sample(0, 0).display.source).toBe('keyboard');
    x = 0.36;
    const moved = c.sample(100, 0);
    expect(moved.display.source).toBe('mouse');
    expect(moved.display.raw.steer).toBeCloseTo(-0.4, 12);
    expect(moved.input.steer).toBeCloseTo(-0.1 * (720 / 525), 12);
    active = false;
    expect(c.sample(116, 0).display.source).toBe('keyboard');
    active = true;
    x = null; // mouse steering switched off
    expect(c.sample(132, 0).display.source).toBe('keyboard');
  });

  it('holds the gamepad at neutral while the page is unfocused or hidden', () => {
    let active = true;
    const c = new InputController({
      keyboard: () => ({
        steerLeft: false,
        steerRight: false,
        throttle: false,
        brake: false,
        halfPedal: false,
      }),
      getGamepads: () => [pad([-1, 0], 0, 1)],
      pageActive: () => active,
      bindings: DEFAULT_BINDINGS,
      tuning: INPUT_TUNING,
      settings,
    });
    c.sample(0, 0);
    expect(c.sample(100, 0).input.throttle).toBe(1);
    active = false;
    const s = c.sample(200, 0);
    expect(s.display.raw).toEqual({ steer: 0, throttle: 0, brake: 0 });
    expect(s.input.throttle).toBe(0);
    // Steering returns to centre at the rate limit, without a jump.
    expect(s.input.steer).toBe(0);
  });

  it('keeps the keyboard driving when the page regains focus with a trigger resting pressed', () => {
    let active = true;
    let held = {
      steerLeft: false,
      steerRight: false,
      throttle: false,
      brake: false,
      halfPedal: false,
    };
    const c = new InputController({
      keyboard: () => held,
      getGamepads: () => [pad([0, 0], 0.3, 0)],
      pageActive: () => active,
      bindings: DEFAULT_BINDINGS,
      tuning: INPUT_TUNING,
      settings,
    });
    c.sample(0, 0);
    expect(c.sample(16, 0).display.source).toBe('gamepad');
    held = { ...held, brake: true };
    expect(c.sample(32, 0).display.source).toBe('keyboard');
    active = false;
    c.sample(48, 0);
    c.sample(64, 0);
    active = true;
    const back = c.sample(80, 0);
    expect(back.display.source).toBe('keyboard');
    expect(c.sample(96, 0).display.source).toBe('keyboard');
  });
});

describe('src/input reads no vehicle state but the speed', () => {
  // Done-when criterion of #26: the only vehicle value the input takes is the speed, as a number
  // argument. The input modules may import physics types for DriverInput and AidSwitches only.
  const sources = import.meta.glob<string>(['./*.ts', '!./*.test.ts'], {
    query: '?raw',
    import: 'default',
    eager: true,
  });

  it('finds the input modules', () => {
    expect(Object.keys(sources).length).toBeGreaterThanOrEqual(5);
  });

  it.each(Object.entries(sources))(
    '%s imports only DriverInput and AidSwitches types',
    (_, text) => {
      const physicsImports = [
        ...text.matchAll(/import\s+(type\s+)?\{([^}]*)\}\s+from\s+'([^']+)'/g),
      ]
        .filter((m) => (m[3] ?? '').includes('physics'))
        .map((m) => ({
          typeOnly: Boolean(m[1]),
          names: (m[2] ?? '').split(',').map((n) => n.trim()),
        }));
      // Every reference to a physics module is one of the named type imports above.
      expect([...text.matchAll(/(?:from|import)\s*\(?\s*['"][^'"\n]*physics/g)].length).toBe(
        physicsImports.length,
      );
      for (const imp of physicsImports) {
        expect(imp.typeOnly).toBe(true);
        for (const name of imp.names.filter(Boolean)) {
          expect(['DriverInput', 'AidSwitches']).toContain(name);
        }
      }
      expect(text).not.toMatch(/VehicleState/);
    },
  );
});
