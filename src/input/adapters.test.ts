import { describe, expect, it } from 'vitest';
import { isDeviceInputMessage } from '../worker/protocol';
import { DEFAULT_BINDINGS, type InputBindings } from './bindings';
import type { DeviceInputMessage } from '../worker/protocol';
import type { GamepadLike, GetGamepads } from './gamepad';
import { readGamepad } from './gamepad';
import { KeyboardTracker, isControlTarget, isEditableTarget } from './keyboard';
import { DEVICE_SAMPLE_INTERVAL_MS, InputSampler } from './sampler';
import { InputSmoother, type DeviceFrame } from './smoother';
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

describe('InputSmoother', () => {
  const NONE = {
    steerLeft: false,
    steerRight: false,
    throttle: false,
    brake: false,
    halfPedal: false,
  };
  const frame = (fields: Partial<DeviceFrame> = {}): DeviceFrame => ({
    keyboard: NONE,
    gamepad: null,
    mouse: null,
    pageActive: true,
    ...fields,
  });
  /** Runs `ms` physics steps of 1 ms; returns the last output. */
  const run = (s: InputSmoother, f: DeviceFrame, ms: number, speed = 0) => {
    let out = s.step(f, speed, 0.001);
    for (let i = 1; i < ms; i++) out = s.step(f, speed, 0.001);
    return out;
  };

  it('ramps the keyboard per step, on simulation time', () => {
    const s = new InputSmoother(INPUT_TUNING);
    const out = run(s, frame({ keyboard: { ...NONE, steerLeft: true, throttle: true } }), 100);
    expect(out.smoothed.steer).toBeCloseTo(0.1 / 0.75, 9);
    expect(out.smoothed.throttle).toBeCloseTo(0.2, 9);
    expect(out.display.source).toBe('keyboard');
    expect(out.display.raw).toEqual({ steer: 1, throttle: 1, brake: 0 });
    s.reset();
    expect(run(s, frame(), 1).smoothed).toEqual({ steer: 0, throttle: 0, brake: 0 });
  });

  it('narrows the keyboard range with the speed it is given', () => {
    const s = new InputSmoother(INPUT_TUNING);
    const out = run(s, frame({ keyboard: { ...NONE, steerLeft: true } }), 1, 100 / 3.6);
    expect(out.display.keyboardSteerRange).toBe(0.25);
    expect(out.display.raw.steer).toBe(0.25);
  });

  it('uses the gamepad when it shows input', () => {
    const s = new InputSmoother(INPUT_TUNING);
    const out = run(s, frame({ gamepad: { steerAxis: -1, throttle: 1, brake: 0 } }), 100);
    expect(out.display.source).toBe('gamepad');
    expect(out.smoothed.throttle).toBe(1);
    expect(out.smoothed.steer).toBeCloseTo(0.1 * (720 / 525), 9);
  });

  it('steers with the mouse when it moves, and not while the page is unfocused', () => {
    const s = new InputSmoother(INPUT_TUNING);
    // A pointer resting off centre at the start does not steer.
    expect(run(s, frame({ mouse: { x: 0.45 } }), 1).display.source).toBe('keyboard');
    const moved = run(s, frame({ mouse: { x: 0.36 } }), 100);
    expect(moved.display.source).toBe('mouse');
    expect(moved.display.raw.steer).toBeCloseTo(-0.4, 12);
    expect(moved.smoothed.steer).toBeCloseTo(-0.1 * (720 / 525), 9);
    const away = run(s, frame({ mouse: { x: 0.36 }, pageActive: false }), 1);
    expect(away.display.source).toBe('keyboard');
    expect(run(s, frame(), 1).display.source).toBe('keyboard');
  });

  it('holds the gamepad at neutral while the page is unfocused or hidden', () => {
    const s = new InputSmoother(INPUT_TUNING);
    const pressed = { steerAxis: -1, throttle: 1, brake: 0 };
    expect(run(s, frame({ gamepad: pressed }), 100).smoothed.throttle).toBe(1);
    const out = run(s, frame({ gamepad: pressed, pageActive: false }), 1);
    expect(out.display.raw).toEqual({ steer: 0, throttle: 0, brake: 0 });
    expect(out.smoothed.throttle).toBe(0);
    // Steering returns to centre at the rate limit, without a jump.
    expect(out.smoothed.steer).toBeCloseTo(0.1 * (720 / 525) - 0.001 * (720 / 525), 9);
  });

  it('keeps the keyboard driving when the page regains focus with a trigger resting pressed', () => {
    const s = new InputSmoother(INPUT_TUNING);
    const resting = { steerAxis: 0, throttle: 0, brake: 0.3 };
    expect(run(s, frame({ gamepad: resting }), 16).display.source).toBe('gamepad');
    const brake = { ...NONE, brake: true };
    expect(run(s, frame({ gamepad: resting, keyboard: brake }), 16).display.source).toBe(
      'keyboard',
    );
    run(s, frame({ gamepad: resting, keyboard: brake, pageActive: false }), 32);
    expect(run(s, frame({ gamepad: resting, keyboard: brake }), 1).display.source).toBe('keyboard');
    expect(run(s, frame({ gamepad: resting, keyboard: brake }), 16).display.source).toBe(
      'keyboard',
    );
  });
});

describe('InputSampler', () => {
  const settings = { aids: { abs: true, tcs: false, esc: true } };

  /** A fake interval timer driven by `advance`. */
  function fakeTimer() {
    let now = 1000;
    let next: { at: number; every: number; fn: () => void } | null = null;
    return {
      now: () => now,
      timer: {
        setInterval: (fn: () => void, ms: number) => {
          next = { at: now + ms, every: ms, fn };
          return 1;
        },
        clearInterval: () => {
          next = null;
        },
      },
      /** Moves the clock by `ms`, firing the interval on its schedule. */
      advance(ms: number) {
        const end = now + ms;
        while (next !== null && next.at <= end) {
          now = next.at;
          next.at += next.every;
          next.fn();
        }
        now = end;
      },
    };
  }

  function setup(getGamepads: GetGamepads = () => []) {
    const clock = fakeTimer();
    const target = new EventTarget();
    const keyboard = new KeyboardTracker(target, DEFAULT_BINDINGS);
    const posted: DeviceInputMessage[] = [];
    const sampler = new InputSampler({
      keyboard,
      getGamepads,
      pageActive: () => true,
      bindings: DEFAULT_BINDINGS,
      aids: settings.aids,
      post: (m) => posted.push(m),
      now: clock.now,
      timer: clock.timer,
    });
    return { clock, target, keyboard, posted, sampler };
  }

  const keyAt = (type: 'keydown' | 'keyup', code: string, timeStamp: number) => {
    const e = keyEvent(type, code);
    Object.defineProperty(e, 'timeStamp', { value: timeStamp });
    return e;
  };

  it('posts the whole device state on start, then nothing once stopped', () => {
    const { posted, sampler, clock } = setup();
    sampler.start();
    expect(posted).toHaveLength(1);
    expect(posted[0]).toMatchObject({ sampledAtMs: 1000, aids: settings.aids });
    expect(posted[0]?.keys).toBeDefined();
    expect(posted[0]?.devices).toEqual({ gamepad: null, mouse: null, pageActive: true });
    expect(posted.every(isDeviceInputMessage)).toBe(true);
    sampler.stop();
    clock.advance(100);
    expect(posted).toHaveLength(1);
    expect(sampler.running).toBe(false);
  });

  it('samples the gamepad every 4 ms whatever else happens, each stamped with its time', () => {
    let axis = 0;
    const { posted, sampler, clock } = setup(() => [pad([axis, 0], 0, 0)]);
    sampler.start();
    for (let i = 0; i < 25; i++) {
      axis = i / 25;
      clock.advance(DEVICE_SAMPLE_INTERVAL_MS);
    }
    const samples = posted.slice(1);
    expect(samples).toHaveLength(25);
    expect(samples.map((m) => m.sampledAtMs)).toEqual(
      Array.from({ length: 25 }, (_, i) => 1000 + 4 * (i + 1)),
    );
    expect(samples.every((m) => m.keys === undefined && m.devices?.gamepad !== null)).toBe(true);
    expect(samples[24]?.devices?.gamepad?.steerAxis).toBeCloseTo(24 / 25, 12);
  });

  it("posts each key change at once, stamped with the event's time, and ignores auto-repeat", () => {
    const { posted, sampler, target, clock } = setup();
    sampler.start();
    clock.advance(1);
    target.dispatchEvent(keyAt('keydown', 'ArrowUp', 1000.4));
    target.dispatchEvent(keyAt('keydown', 'ArrowUp', 1000.6)); // auto-repeat
    target.dispatchEvent(keyAt('keyup', 'ArrowUp', 1000.9));
    target.dispatchEvent(keyAt('keyup', 'KeyF', 1000.95)); // not bound
    const keys = posted.slice(1);
    expect(keys.map((m) => [m.sampledAtMs, m.keys?.throttle, m.devices])).toEqual([
      [1000.4, true, undefined],
      [1000.9, false, undefined],
    ]);
  });

  it('stamps a key change without a usable event time with the current time', () => {
    const { posted, sampler, target, keyboard, clock } = setup();
    sampler.start();
    clock.advance(2);
    target.dispatchEvent(keyAt('keydown', 'ArrowLeft', 5000)); // later than now: clamped to now
    keyboard.releaseAll();
    expect(posted.slice(1).map((m) => [m.sampledAtMs, m.keys?.steerLeft])).toEqual([
      [1002, true],
      [1002, false],
    ]);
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
