import { describe, expect, it } from 'vitest';
import type { GamepadFrame, InputState, KeyboardFrame, RawFrame } from './mapping';
import {
  INITIAL_INPUT_STATE,
  applyCurve,
  applyDeadZone,
  gamepadMoved,
  keyNewlyPressed,
  keyboardSteerRange,
  mapGamepad,
  mapKeyboard,
  mapMouseSteer,
  steerKeyNewlyPressed,
  moveToward,
  stepInput,
  stepKeyboardPedal,
  stepKeyboardSteer,
} from './mapping';
import { FULL_LOCK_STEERING_WHEEL_DEG, INPUT_TUNING as T } from './tuning';

// All sequences use fixed time steps: no timers, no clock, deterministic.

const kmh = (v: number): number => v / 3.6;
const NO_KEYS: KeyboardFrame = {
  steerLeft: false,
  steerRight: false,
  throttle: false,
  brake: false,
  halfPedal: false,
};
const keys = (k: Partial<KeyboardFrame>): KeyboardFrame => ({ ...NO_KEYS, ...k });
const PAD_IDLE: GamepadFrame = { steerAxis: 0, throttle: 0, brake: 0 };

/** Runs `n` frames of `dt` with the same raw frame and speed; returns the final state. */
function run(state: InputState, frame: RawFrame, speed: number, dt: number, n: number): InputState {
  let s = state;
  for (let i = 0; i < n; i++) s = stepInput(s, frame, speed, dt, T).state;
  return s;
}

describe('tuning', () => {
  it('uses the spec 7 defaults and the spec 4.4 full lock', () => {
    expect(T.gamepad.deadZone).toBe(0.05);
    expect(T.gamepad.curveExponent).toBe(1.5);
    expect(T.gamepad.steeringWheelRateDegPerS).toBe(720);
    expect(FULL_LOCK_STEERING_WHEEL_DEG).toBe(525);
    expect(T.keyboard.pedalApplyTimeS).toBe(0.5);
    expect(T.keyboard.shiftCap).toBe(0.5);
    expect(T.keyboard.minRange).toBe(0.25);
  });
});

describe('dead zone', () => {
  it('zeroes values inside the dead zone', () => {
    expect(applyDeadZone(0, 0.05)).toBe(0);
    expect(applyDeadZone(0.04, 0.05)).toBe(0);
    expect(applyDeadZone(-0.05, 0.05)).toBe(0);
  });
  it('rescales outside it, continuous from 0 to 1, keeping the sign', () => {
    expect(applyDeadZone(0.525, 0.05)).toBeCloseTo(0.5, 12);
    expect(applyDeadZone(-0.525, 0.05)).toBeCloseTo(-0.5, 12);
    expect(applyDeadZone(1, 0.05)).toBe(1);
    expect(applyDeadZone(-1, 0.05)).toBe(-1);
    expect(applyDeadZone(0.0501, 0.05)).toBeLessThan(1e-3);
  });
});

describe('response curve', () => {
  it('is sign(x)·|x|^1.5', () => {
    expect(applyCurve(0, 1.5)).toBe(0);
    expect(applyCurve(0.25, 1.5)).toBeCloseTo(0.125, 12);
    expect(applyCurve(-0.25, 1.5)).toBeCloseTo(-0.125, 12);
    expect(applyCurve(1, 1.5)).toBe(1);
    expect(applyCurve(-1, 1.5)).toBe(-1);
  });
});

describe('mapGamepad', () => {
  it('turns a stick pushed left into positive (left) steer', () => {
    expect(mapGamepad({ steerAxis: -1, throttle: 0, brake: 0 }, T).steer).toBe(1);
    expect(mapGamepad({ steerAxis: 1, throttle: 0, brake: 0 }, T).steer).toBe(-1);
  });
  it('applies the dead zone, then the curve, to the stick and both triggers', () => {
    const m = mapGamepad({ steerAxis: 0.04, throttle: 0.525, brake: 0.03 }, T);
    expect(m.steer === 0).toBe(true);
    expect(m.throttle).toBeCloseTo(0.5 ** 1.5, 12);
    expect(m.brake).toBe(0);
  });
  it('clamps out-of-range axis values', () => {
    expect(mapGamepad({ steerAxis: -1.2, throttle: 1.3, brake: -0.2 }, T)).toEqual({
      steer: 1,
      throttle: 1,
      brake: 0,
    });
  });
});

describe('moveToward (rate limit)', () => {
  it('moves by at most maxDelta and stops at the target', () => {
    expect(moveToward(0, 1, 0.3)).toBeCloseTo(0.3, 12);
    expect(moveToward(0.9, 1, 0.3)).toBe(1);
    expect(moveToward(0, -1, 0.3)).toBeCloseTo(-0.3, 12);
  });
});

describe('gamepad steering rate limit', () => {
  const rate = 720 / 525; // steer units per second
  const fullLeft: RawFrame = { keyboard: NO_KEYS, gamepad: { ...PAD_IDLE, steerAxis: -1 } };

  it('moves the wheel at 720°/s: full lock from centre in 525/720 s', () => {
    const dt = 1 / 60;
    let s = INITIAL_INPUT_STATE;
    for (let i = 1; i <= 43; i++) {
      s = stepInput(s, fullLeft, 0, dt, T).state;
      expect(s.smoothed.steer).toBeCloseTo(i * rate * dt, 12);
    }
    expect(s.smoothed.steer).toBeLessThan(1);
    s = stepInput(s, fullLeft, 0, dt, T).state; // 44 × 1/60 s = 0.733 s > 0.729 s
    expect(s.smoothed.steer).toBe(1);
  });

  it('limits the rate the same way back through centre to the other lock', () => {
    const fullRight: RawFrame = { keyboard: NO_KEYS, gamepad: { ...PAD_IDLE, steerAxis: 1 } };
    let s = run(INITIAL_INPUT_STATE, fullLeft, 0, 0.1, 10);
    expect(s.smoothed.steer).toBe(1);
    s = run(s, fullRight, 0, 0.1, 5);
    expect(s.smoothed.steer).toBeCloseTo(1 - 0.5 * rate, 12);
    s = run(s, fullRight, 0, 0.1, 20);
    expect(s.smoothed.steer).toBe(-1);
  });

  it('does not ramp the analog triggers, and ignores speed', () => {
    const frame: RawFrame = {
      keyboard: NO_KEYS,
      gamepad: { steerAxis: 0, throttle: 1, brake: 0.525 },
    };
    const out = stepInput(INITIAL_INPUT_STATE, frame, kmh(120), 1 / 60, T);
    expect(out.state.smoothed.throttle).toBe(1);
    expect(out.state.smoothed.brake).toBeCloseTo(0.5 ** 1.5, 12);
    expect(out.display.raw.throttle).toBe(1);
  });
});

describe('keyboard steering range', () => {
  it('is full lock up to 20 km/h', () => {
    expect(keyboardSteerRange(0, T)).toBe(1);
    expect(keyboardSteerRange(kmh(20), T)).toBe(1);
  });
  it('is 25 % of lock from 100 km/h', () => {
    expect(keyboardSteerRange(kmh(100), T)).toBeCloseTo(0.25, 12);
    expect(keyboardSteerRange(kmh(160), T)).toBe(0.25);
  });
  it('is linear in speed in between', () => {
    expect(keyboardSteerRange(kmh(40), T)).toBeCloseTo(0.8125, 12);
    expect(keyboardSteerRange(kmh(60), T)).toBeCloseTo(0.625, 12);
    expect(keyboardSteerRange(kmh(80), T)).toBeCloseTo(0.4375, 12);
  });
  it('uses the speed magnitude, and full lock for a non-finite speed', () => {
    expect(keyboardSteerRange(-kmh(60), T)).toBeCloseTo(0.625, 12);
    expect(keyboardSteerRange(Number.NaN, T)).toBe(1);
  });
});

describe('keyboard steering ramp', () => {
  it('ramps to full lock in 0.75 s at low speed', () => {
    let steer = 0;
    for (let i = 1; i <= 15; i++) {
      steer = stepKeyboardSteer(steer, 1, 1, 0.05, T);
      expect(steer).toBeCloseTo(Math.min(1, (i * 0.05) / 0.75), 12);
    }
    expect(stepKeyboardSteer(steer, 1, 1, 0.05, T)).toBe(1); // and holds there
  });

  it('ramps to the 25 % range in 0.75 s at 100 km/h', () => {
    let steer = 0;
    for (let i = 0; i < 10; i++) steer = stepKeyboardSteer(steer, -0.25, 0.25, 0.05, T);
    expect(steer).toBeCloseTo(-0.25 * (0.5 / 0.75), 12);
    for (let i = 0; i < 5; i++) steer = stepKeyboardSteer(steer, -0.25, 0.25, 0.05, T);
    expect(steer).toBeCloseTo(-0.25, 12);
    expect(stepKeyboardSteer(steer, -0.25, 0.25, 0.05, T)).toBe(-0.25);
  });

  it('returns to centre in 0.4 s from the 25 % range', () => {
    let steer = 0.25;
    for (let i = 0; i < 4; i++) steer = stepKeyboardSteer(steer, 0, 0.25, 0.05, T);
    expect(steer).toBeCloseTo(0.125, 12);
    for (let i = 0; i < 4; i++) steer = stepKeyboardSteer(steer, 0, 0.25, 0.05, T);
    expect(steer).toBe(0);
  });

  it('caps the return from full lock at 720°/s at the wheel', () => {
    const cap = 720 / 525;
    const steer = stepKeyboardSteer(1, 0, 1, 0.1, T);
    expect(steer).toBeCloseTo(1 - 0.1 * cap, 12);
  });

  it('returns to centre, then ramps, when the other key is pressed', () => {
    // 100 km/h: return 0.25/0.4 = 0.625 /s, ramp 0.25/0.75 = 1/3 /s. From 0.25: 0.4 s to centre.
    let steer = 0.25;
    for (let i = 0; i < 10; i++) steer = stepKeyboardSteer(steer, -0.25, 0.25, 0.05, T);
    // 0.5 s: 0.4 s returning, then 0.1 s of ramp.
    expect(steer).toBeCloseTo(-0.1 / 3, 12);
  });

  it('follows the range down at the return rate when the speed rises', () => {
    let s = run(
      INITIAL_INPUT_STATE,
      { keyboard: keys({ steerLeft: true }), gamepad: null },
      0,
      0.05,
      30,
    );
    expect(s.smoothed.steer).toBe(1);
    // At 100 km/h the range is 0.25; returning at min(0.625, 1.371) = 0.625 /s.
    s = run(s, { keyboard: keys({ steerLeft: true }), gamepad: null }, kmh(100), 0.1, 2);
    expect(s.smoothed.steer).toBeCloseTo(1 - 0.2 * 0.625, 12);
    s = run(s, { keyboard: keys({ steerLeft: true }), gamepad: null }, kmh(100), 0.1, 20);
    expect(s.smoothed.steer).toBeCloseTo(0.25, 12);
  });

  it('holds centre when both directions are held', () => {
    const both = { keyboard: keys({ steerLeft: true, steerRight: true }), gamepad: null };
    expect(run(INITIAL_INPUT_STATE, both, 0, 0.05, 10).smoothed.steer).toBe(0);
  });
});

describe('keyboard pedals', () => {
  it('reach full in 0.5 s', () => {
    let p = 0;
    for (let i = 1; i <= 5; i++) {
      p = stepKeyboardPedal(p, 1, 0.1, T);
      expect(p).toBeCloseTo(i * 0.2, 12);
    }
    expect(p).toBe(1);
  });

  it('release from full in 0.2 s', () => {
    let p = 1;
    for (let i = 1; i <= 4; i++) {
      p = stepKeyboardPedal(p, 0, 0.05, T);
      expect(p).toBeCloseTo(1 - i * 0.25, 12);
    }
    expect(p).toBe(0);
  });

  it('Shift caps throttle and brake at 50 %', () => {
    expect(mapKeyboard(keys({ throttle: true, halfPedal: true }), 1, T).throttle).toBe(0.5);
    expect(mapKeyboard(keys({ brake: true, halfPedal: true }), 1, T).brake).toBe(0.5);
    const half = {
      keyboard: keys({ throttle: true, brake: true, halfPedal: true }),
      gamepad: null,
    };
    const s = run(INITIAL_INPUT_STATE, half, 0, 0.05, 20);
    expect(s.smoothed.throttle).toBe(0.5);
    expect(s.smoothed.brake).toBe(0.5);
  });

  it('pressing Shift with the pedal at full eases it down to 50 %', () => {
    let s = run(INITIAL_INPUT_STATE, { keyboard: keys({ brake: true }), gamepad: null }, 0, 0.1, 5);
    expect(s.smoothed.brake).toBe(1);
    const half = { keyboard: keys({ brake: true, halfPedal: true }), gamepad: null };
    const out = stepInput(s, half, 0, 0.05, T);
    expect(out.state.smoothed.brake).toBeCloseTo(0.75, 12);
    expect(out.display.halfPedal).toBe(true);
    s = run(out.state, half, 0, 0.05, 5);
    expect(s.smoothed.brake).toBe(0.5);
  });
});

describe('stepInput', () => {
  it('reports raw request, smoothed value and range for the HUD', () => {
    const out = stepInput(
      INITIAL_INPUT_STATE,
      { keyboard: keys({ steerRight: true, throttle: true }), gamepad: null },
      kmh(60),
      0.1,
      T,
    );
    expect(out.display.source).toBe('keyboard');
    expect(out.display.keyboardSteerRange).toBeCloseTo(0.625, 12);
    expect(out.display.raw.steer).toBeCloseTo(-0.625, 12);
    expect(out.display.raw.throttle).toBe(1);
    expect(out.display.smoothed.steer).toBeCloseTo(-0.1 * (0.625 / 0.75), 12);
    expect(out.display.smoothed.throttle).toBeCloseTo(0.2, 12);
  });

  it('clamps the frame interval: a long or negative gap never makes the input jump', () => {
    const left = { keyboard: keys({ steerLeft: true }), gamepad: null };
    expect(stepInput(INITIAL_INPUT_STATE, left, 0, 5, T).state.smoothed.steer).toBeCloseTo(
      0.1 / 0.75,
      12,
    );
    expect(stepInput(INITIAL_INPUT_STATE, left, 0, -1, T).state.smoothed.steer).toBe(0);
    expect(stepInput(INITIAL_INPUT_STATE, left, 0, Number.NaN, T).state.smoothed.steer).toBe(0);
  });

  it('switches to the device used last, continuing from the current values', () => {
    const kbLeft = { keyboard: keys({ steerLeft: true }), gamepad: PAD_IDLE };
    let s = run(INITIAL_INPUT_STATE, kbLeft, 0, 0.05, 6); // 0.3 s: steer 0.4
    expect(s.source).toBe('keyboard');
    expect(s.smoothed.steer).toBeCloseTo(0.4, 12);
    const padRight = { keyboard: NO_KEYS, gamepad: { ...PAD_IDLE, steerAxis: 1 } };
    s = stepInput(s, padRight, 0, 0.05, T).state;
    expect(s.source).toBe('gamepad');
    expect(s.smoothed.steer).toBeCloseTo(0.4 - 0.05 * (720 / 525), 12);
    // Gamepad idle, no key: stays on the gamepad, steering back to centre at its rate.
    s = run(s, { keyboard: NO_KEYS, gamepad: PAD_IDLE }, 0, 0.05, 20);
    expect(s.source).toBe('gamepad');
    expect(s.smoothed.steer).toBe(0);
    // Gamepad disconnected: back to the keyboard.
    s = stepInput(s, { keyboard: NO_KEYS, gamepad: null }, 0, 0.05, T).state;
    expect(s.source).toBe('keyboard');
  });

  it('keeps the keyboard driving while a worn stick rests at 0.08 (a held value never switches)', () => {
    const resting: GamepadFrame = { steerAxis: 0.08, throttle: 0, brake: 0 };
    // The pad is connected and resting from the first frame; Left and Up held for 60 frames.
    let s = run(INITIAL_INPUT_STATE, { keyboard: NO_KEYS, gamepad: resting }, 0, 1 / 60, 5);
    const held = { keyboard: keys({ steerLeft: true, throttle: true }), gamepad: resting };
    s = run(s, held, 0, 1 / 60, 60);
    expect(s.source).toBe('keyboard');
    expect(s.smoothed.throttle).toBe(1);
    expect(s.smoothed.steer).toBe(1); // 1 s of ramp (0.75 s to full lock)
  });

  for (const hz of [60, 144]) {
    it(`sees a slow 3 s trigger squeeze and stick move after a key press, at ${hz} Hz`, () => {
      const dt = 1 / hz;
      const n = 3 * hz;
      // A pad at rest; Up pressed and released once, so the keyboard drives.
      let s = run(INITIAL_INPUT_STATE, { keyboard: NO_KEYS, gamepad: PAD_IDLE }, 0, dt, 5);
      s = run(s, { keyboard: keys({ throttle: true }), gamepad: PAD_IDLE }, 0, dt, 5);
      s = run(s, { keyboard: NO_KEYS, gamepad: PAD_IDLE }, 0, dt, 5);
      expect(s.source).toBe('keyboard');
      // Right trigger squeezed linearly from 0 to 1 over 3 s: far less than the epsilon per frame.
      let tookOverAt = -1;
      for (let i = 1; i <= n; i++) {
        const pad = { ...PAD_IDLE, throttle: i / n };
        s = stepInput(s, { keyboard: NO_KEYS, gamepad: pad }, 0, dt, T).state;
        if (tookOverAt < 0 && s.source === 'gamepad') tookOverAt = i / n;
      }
      expect(s.source).toBe('gamepad');
      expect(s.smoothed.throttle).toBe(1);
      // Taken over early in the squeeze (shaped 0.01 at about 0.09 of travel), whatever the rate.
      expect(tookOverAt).toBeGreaterThan(0);
      expect(tookOverAt).toBeLessThan(0.1);
      // Back to the keyboard, trigger still held; then the stick pushed left slowly over 3 s.
      const held = { ...PAD_IDLE, throttle: 1 };
      s = stepInput(s, { keyboard: keys({ brake: true }), gamepad: held }, 0, dt, T).state;
      expect(s.source).toBe('keyboard');
      for (let i = 1; i <= n; i++) {
        const pad = { ...held, steerAxis: -i / n };
        s = stepInput(s, { keyboard: keys({ brake: true }), gamepad: pad }, 0, dt, T).state;
      }
      expect(s.source).toBe('gamepad');
      expect(s.smoothed.steer).toBe(1);
    });
  }

  it('switches on a change only: a newly pressed key takes over from the gamepad', () => {
    const padLeft: GamepadFrame = { steerAxis: -0.5, throttle: 0.4, brake: 0 };
    let s = run(INITIAL_INPUT_STATE, { keyboard: NO_KEYS, gamepad: padLeft }, 0, 1 / 60, 3);
    expect(s.source).toBe('gamepad');
    // The stick stays where it is and Up is pressed: the keyboard drives.
    s = stepInput(s, { keyboard: keys({ throttle: true }), gamepad: padLeft }, 0, 1 / 60, T).state;
    expect(s.source).toBe('keyboard');
    // A key held while the gamepad moves: the gamepad takes over, the held key does not take back.
    const moved = { keyboard: keys({ throttle: true }), gamepad: { ...padLeft, steerAxis: -0.8 } };
    s = run(s, moved, 0, 1 / 60, 10);
    expect(s.source).toBe('gamepad');
  });

  it('detects a gamepad move beyond the epsilon and a newly pressed driving key', () => {
    const a = { steer: 0.1, throttle: 0, brake: 0 };
    expect(gamepadMoved(a, { ...a, steer: 0.105 }, 0.01)).toBe(false);
    expect(gamepadMoved(a, { ...a, brake: 0.02 }, 0.01)).toBe(true);
    // A pad that was not connected counts as neutral before.
    expect(gamepadMoved(null, { steer: 0, throttle: 0.005, brake: 0 }, 0.01)).toBe(false);
    expect(gamepadMoved(null, { steer: 0, throttle: 0.5, brake: 0 }, 0.01)).toBe(true);
    expect(keyNewlyPressed(NO_KEYS, keys({ brake: true }))).toBe(true);
    expect(keyNewlyPressed(keys({ brake: true }), keys({ brake: true }))).toBe(false);
    // Shift alone drives nothing.
    expect(keyNewlyPressed(NO_KEYS, keys({ halfPedal: true }))).toBe(false);
  });

  it('is deterministic: the same frames give the same output', () => {
    const seq: RawFrame[] = [
      { keyboard: keys({ steerLeft: true, throttle: true }), gamepad: null },
      { keyboard: keys({ steerLeft: true, halfPedal: true, throttle: true }), gamepad: null },
      { keyboard: keys({ steerRight: true, brake: true }), gamepad: null },
      { keyboard: NO_KEYS, gamepad: { steerAxis: -0.6, throttle: 0.3, brake: 0 } },
    ];
    const once = (): InputState => {
      let s = INITIAL_INPUT_STATE;
      for (let i = 0; i < 40; i++) {
        const frame = seq[i % seq.length];
        if (frame) s = stepInput(s, frame, kmh(i * 3), 1 / 60, T).state;
      }
      return s;
    };
    expect(once()).toEqual(once());
  });
});

describe('mouse steering (spec 7: horizontal position maps linearly to steering)', () => {
  const lock = T.mouse.fullLockShareOfHalfWidth;
  /** Steering rate of the mouse, normalised units per second. */
  const rate = T.mouse.steeringWheelRateDegPerS / FULL_LOCK_STEERING_WHEEL_DEG;
  const at = (x: number, k: Partial<KeyboardFrame> = {}): RawFrame => ({
    keyboard: keys(k),
    gamepad: null,
    mouse: { x },
  });

  it('is zero at the centre and full lock at the full-lock distance, ISO sign', () => {
    expect(mapMouseSteer({ x: 0 }, T)).toBe(0);
    expect(mapMouseSteer({ x: lock }, T)).toBe(-1); // right of centre steers right
    expect(mapMouseSteer({ x: -lock }, T)).toBe(1);
  });

  it('is linear in between, with no dead zone and no curve', () => {
    for (const share of [0.01, 0.1, 0.25, 0.5, 0.75, 0.99]) {
      expect(mapMouseSteer({ x: share * lock }, T)).toBeCloseTo(-share, 12);
      expect(mapMouseSteer({ x: -share * lock }, T)).toBeCloseTo(share, 12);
    }
    // Equal steps of the pointer give equal steps of steering.
    const a = mapMouseSteer({ x: 0.1 }, T) - mapMouseSteer({ x: 0 }, T);
    const b = mapMouseSteer({ x: 0.6 }, T) - mapMouseSteer({ x: 0.5 }, T);
    expect(a).toBeCloseTo(b, 12);
  });

  it('stays at full lock beyond it, and reads a non-finite position as centre', () => {
    expect(mapMouseSteer({ x: 1 }, T)).toBe(-1);
    expect(mapMouseSteer({ x: -3 }, T)).toBe(1);
    expect(mapMouseSteer({ x: Number.NaN }, T)).toBe(0);
  });

  it('does not take over from a pointer resting off centre, only from a move', () => {
    let s = stepInput(INITIAL_INPUT_STATE, at(0.5), 0, 1 / 60, T).state;
    expect(s.source).toBe('keyboard');
    expect(s.smoothed.steer).toBe(0);
    s = run(s, at(0.5), 0, 1 / 60, 10);
    expect(s.source).toBe('keyboard');
    // A move smaller than the switch threshold does not either.
    s = stepInput(s, at(0.5 + 0.5 * T.mouse.switchEpsilon * lock), 0, 1 / 60, T).state;
    expect(s.source).toBe('keyboard');
    s = stepInput(s, at(0.6), 0, 1 / 60, T).state;
    expect(s.source).toBe('mouse');
  });

  it('follows the pointer at the steering wheel rate limit, shown raw and smoothed', () => {
    let s = stepInput(INITIAL_INPUT_STATE, at(0), 0, 1 / 60, T).state;
    const out = stepInput(s, at(-lock / 2), 0, 0.1, T);
    expect(out.display.source).toBe('mouse');
    expect(out.display.raw.steer).toBeCloseTo(0.5, 12);
    expect(out.display.smoothed.steer).toBeCloseTo(rate * 0.1, 12);
    s = run(out.state, at(-lock / 2), 0, 0.1, 10);
    expect(s.smoothed.steer).toBeCloseTo(0.5, 12);
  });

  it('takes the pedals from the keyboard, ramped, with the Shift cap', () => {
    let s = stepInput(INITIAL_INPUT_STATE, at(0), 0, 1 / 60, T).state;
    s = stepInput(s, at(0.2), 0, 1 / 60, T).state;
    const out = stepInput(s, at(0.2, { throttle: true, halfPedal: true }), 0, 0.1, T);
    expect(out.display.source).toBe('mouse');
    expect(out.display.raw.throttle).toBe(T.keyboard.shiftCap);
    expect(out.display.halfPedal).toBe(true);
    expect(out.display.smoothed.throttle).toBeCloseTo(0.1 / T.keyboard.pedalApplyTimeS, 12);
  });

  it('gives the steering back on a steering key, the gamepad, or when switched off', () => {
    let s = stepInput(INITIAL_INPUT_STATE, at(0), 0, 1 / 60, T).state;
    s = stepInput(s, at(0.3), 0, 1 / 60, T).state;
    expect(s.source).toBe('mouse');
    // A pedal key keeps the mouse steering.
    s = stepInput(s, at(0.3, { brake: true }), 0, 1 / 60, T).state;
    expect(s.source).toBe('mouse');
    // A steering key takes it back.
    s = stepInput(s, at(0.3, { brake: true, steerLeft: true }), 0, 1 / 60, T).state;
    expect(s.source).toBe('keyboard');
    // The pointer resting where it was does not take it again; moving does.
    s = run(s, at(0.3), 0, 1 / 60, 5);
    expect(s.source).toBe('keyboard');
    s = stepInput(s, at(0.1), 0, 1 / 60, T).state;
    expect(s.source).toBe('mouse');
    // The gamepad moving takes over.
    s = stepInput(s, { ...at(0.1), gamepad: { ...PAD_IDLE, throttle: 0.5 } }, 0, 1 / 60, T).state;
    expect(s.source).toBe('gamepad');
    // Back to the mouse, then mouse steering switched off: the keyboard drives.
    s = stepInput(s, { ...at(0.4), gamepad: { ...PAD_IDLE, throttle: 0.5 } }, 0, 1 / 60, T).state;
    expect(s.source).toBe('mouse');
    s = stepInput(s, { keyboard: keys({}), gamepad: null, mouse: null }, 0, 1 / 60, T).state;
    expect(s.source).toBe('keyboard');
    expect(s.mouseBaseline).toBeNull();
  });

  it('counts only steering keys as a take-back from the mouse', () => {
    expect(steerKeyNewlyPressed(keys({}), keys({ throttle: true, brake: true }))).toBe(false);
    expect(steerKeyNewlyPressed(keys({}), keys({ steerRight: true }))).toBe(true);
    expect(steerKeyNewlyPressed(keys({ steerRight: true }), keys({ steerRight: true }))).toBe(
      false,
    );
  });

  it('is deterministic for the same pointer sequence', () => {
    const once = (): InputState => {
      let s = INITIAL_INPUT_STATE;
      for (let i = 0; i < 120; i++) s = stepInput(s, at(Math.sin(i / 10)), 0, 1 / 120, T).state;
      return s;
    };
    expect(once()).toEqual(once());
  });
});
