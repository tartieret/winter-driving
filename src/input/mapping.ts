/**
 * Pure input mapping and smoothing (docs/spec.md, section 7; Product Rule 2).
 *
 * Everything here is a function of the raw device values, the elapsed time and, for the keyboard
 * steering range only, the car's speed. Nothing reads or reacts to any other vehicle state: the
 * smoothing never counter-steers or stabilises, it only limits how fast the driver's own input
 * moves, and the HUD shows both the raw and the smoothed values.
 */

import type { InputTuning } from './tuning';
import { steeringWheelRateToSteerPerS } from './tuning';

/**
 * Which device the driver is using. `mouse` steers with the mouse and takes the pedals from the
 * keyboard (spec 7: mouse steering is optional, the pedals stay on their keys).
 */
export type InputSource = 'keyboard' | 'gamepad' | 'mouse';

/** Keyboard state for one frame: which bound actions are held. */
export interface KeyboardFrame {
  steerLeft: boolean;
  steerRight: boolean;
  throttle: boolean;
  brake: boolean;
  halfPedal: boolean;
}

/** Gamepad values for one frame, as the Gamepad API reports them. */
export interface GamepadFrame {
  /** Steering stick, -1 (left) .. +1 (right), the Gamepad API's sign. */
  steerAxis: number;
  /** Throttle trigger, 0..1. */
  throttle: number;
  /** Brake trigger, 0..1. */
  brake: number;
}

/** The mouse pointer for one frame (only while mouse steering is switched on). */
export interface MouseFrame {
  /**
   * Horizontal distance of the pointer from the centre of the view, share of half the view's
   * width: -1 at the left edge, 0 at the centre, +1 at the right edge (screen sign).
   */
  x: number;
}

/**
 * The raw device state for one frame. `gamepad` is null when none is connected; `mouse` is null or
 * absent while mouse steering is off (or the pointer has not been over the view yet).
 */
export interface RawFrame {
  keyboard: KeyboardFrame;
  gamepad: GamepadFrame | null;
  mouse?: MouseFrame | null;
}

/** The smoothed inputs the physics receives, in `DriverInput` units and signs. */
export interface SmoothedInput {
  /** -1..1, +1 full left (ISO 8855). */
  steer: number;
  /** 0..1. */
  throttle: number;
  /** 0..1. */
  brake: number;
}

/** What the HUD shows of the smoothing: where the driver asks to go, and where the input is. */
export interface InputDisplay {
  source: InputSource;
  /** Raw request, before rate limits and ramps, in `DriverInput` units and signs. */
  raw: SmoothedInput;
  /** Smoothed value sent to the physics. */
  smoothed: SmoothedInput;
  /** Keyboard steering range at the current speed, share of full lock, 0.25..1. */
  keyboardSteerRange: number;
  /** Whether the Shift cap is active (keyboard pedals: the keyboard or the mouse drives). */
  halfPedal: boolean;
}

/** State the smoothing carries from one frame to the next. */
export interface InputState {
  source: InputSource;
  smoothed: SmoothedInput;
  /**
   * Gamepad values (after dead zone and curve) the next pad values are compared with to detect a
   * move: while the gamepad drives, the previous frame's values; while the keyboard drives, the
   * values saved when it took over, kept until the gamepad takes back. Null when no pad was
   * connected (counts as neutral).
   */
  padBaseline: SmoothedInput | null;
  /**
   * Mouse steering request the next one is compared with to detect a move, as `padBaseline` is for
   * the gamepad: while the mouse drives, the previous frame's; otherwise the value saved when
   * another device took over. Null when there was no pointer: the next pointer value becomes the
   * baseline without counting as a move, so a pointer resting off centre never takes over.
   */
  mouseBaseline: number | null;
  /** Previous frame's held keys, to detect a newly pressed key. */
  prevKeys: KeyboardFrame;
}

const NEUTRAL: SmoothedInput = { steer: 0, throttle: 0, brake: 0 };

const NO_KEYS: KeyboardFrame = {
  steerLeft: false,
  steerRight: false,
  throttle: false,
  brake: false,
  halfPedal: false,
};

export const INITIAL_INPUT_STATE: InputState = {
  source: 'keyboard',
  smoothed: NEUTRAL,
  padBaseline: null,
  mouseBaseline: null,
  prevKeys: NO_KEYS,
};

const clamp = (x: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, x));

/**
 * Dead zone: magnitudes under `deadZone` read as 0; above it the value is rescaled so the output
 * still runs continuously from 0 to 1 (no jump at the edge of the dead zone).
 */
export function applyDeadZone(x: number, deadZone: number): number {
  const m = Math.abs(x);
  if (m <= deadZone) return 0;
  return (Math.sign(x) * (Math.min(m, 1) - deadZone)) / (1 - deadZone);
}

/** Response curve y = sign(x)·|x|^exponent (spec 7). */
export function applyCurve(x: number, exponent: number): number {
  return Math.sign(x) * Math.abs(x) ** exponent;
}

/** Moves `current` toward `target` by at most `maxDelta` (≥ 0). */
export function moveToward(current: number, target: number, maxDelta: number): number {
  const d = target - current;
  if (Math.abs(d) <= maxDelta) return target;
  return current + Math.sign(d) * maxDelta;
}

/**
 * Keyboard steering range, share of full lock, from the speed (m/s): full lock up to
 * `fullRangeUpToKmh`, `minRange` from `minRangeFromKmh`, linear in speed in between.
 */
export function keyboardSteerRange(speed: number, tuning: InputTuning): number {
  const k = tuning.keyboard;
  const speedKmh = Math.abs(speed) * 3.6;
  if (!Number.isFinite(speedKmh) || speedKmh <= k.fullRangeUpToKmh) return 1;
  if (speedKmh >= k.minRangeFromKmh) return k.minRange;
  const t = (speedKmh - k.fullRangeUpToKmh) / (k.minRangeFromKmh - k.fullRangeUpToKmh);
  return 1 + t * (k.minRange - 1);
}

/** Gamepad axes after dead zone and curve, in `DriverInput` signs (steer +1 = full left). */
export function mapGamepad(pad: GamepadFrame, tuning: InputTuning): SmoothedInput {
  const g = tuning.gamepad;
  const shape = (x: number): number => applyCurve(applyDeadZone(x, g.deadZone), g.curveExponent);
  return {
    // The Gamepad API reads -1 for a stick pushed left; ISO 8855 steer is +1 to the left.
    steer: 0 - shape(clamp(pad.steerAxis, -1, 1)),
    throttle: Math.max(0, shape(clamp(pad.throttle, 0, 1))),
    brake: Math.max(0, shape(clamp(pad.brake, 0, 1))),
  };
}

/**
 * Mouse steering request, in `DriverInput` units and signs (+1 full left): linear in the pointer's
 * distance from the centre, full lock at `fullLockShareOfHalfWidth`, clamped beyond it. No dead
 * zone and no curve (spec 7).
 */
export function mapMouseSteer(mouse: MouseFrame, tuning: InputTuning): number {
  const x = Number.isFinite(mouse.x) ? mouse.x : 0;
  // Pointer right of centre (x > 0) steers right, which is negative in ISO 8855.
  return 0 - clamp(x / tuning.mouse.fullLockShareOfHalfWidth, -1, 1);
}

/** Keyboard request: steering at the edge of the current range, pedals at full or the Shift cap. */
export function mapKeyboard(
  keys: KeyboardFrame,
  range: number,
  tuning: InputTuning,
): SmoothedInput {
  const dir = (keys.steerLeft ? 1 : 0) - (keys.steerRight ? 1 : 0);
  const pedal = keys.halfPedal ? tuning.keyboard.shiftCap : 1;
  return {
    steer: dir * range,
    throttle: keys.throttle ? pedal : 0,
    brake: keys.brake ? pedal : 0,
  };
}

/**
 * Whether the driver moved the gamepad away from `baseline`: a shaped value differs from it by more
 * than `epsilon`. A value merely held (a worn stick resting past the dead zone, a trigger resting
 * slightly pressed) is not a move. Comparing with a baseline rather than the previous frame sees a
 * slow squeeze at any frame rate. A null baseline (no pad connected before) counts as neutral.
 */
export function gamepadMoved(
  baseline: SmoothedInput | null,
  pad: SmoothedInput,
  epsilon: number,
): boolean {
  const p = baseline ?? NEUTRAL;
  return (
    Math.abs(pad.steer - p.steer) > epsilon ||
    Math.abs(pad.throttle - p.throttle) > epsilon ||
    Math.abs(pad.brake - p.brake) > epsilon
  );
}

/**
 * The same state with its gamepad baseline set to `pad`'s current values (after dead zone and
 * curve): a value held at that moment will not count as a move. Used when the page regains the
 * focus, so a trigger resting pressed does not take over from the keyboard.
 */
export function withPadBaseline(
  state: InputState,
  pad: GamepadFrame | null,
  tuning: InputTuning,
): InputState {
  return { ...state, padBaseline: pad ? mapGamepad(pad, tuning) : null };
}

/** Whether a driving key (steering or pedal; Shift alone drives nothing) was pressed this frame. */
export function keyNewlyPressed(prev: KeyboardFrame, keys: KeyboardFrame): boolean {
  return (
    (keys.steerLeft && !prev.steerLeft) ||
    (keys.steerRight && !prev.steerRight) ||
    (keys.throttle && !prev.throttle) ||
    (keys.brake && !prev.brake)
  );
}

/** Whether a steering key was pressed this frame (takes the steering back from the mouse). */
export function steerKeyNewlyPressed(prev: KeyboardFrame, keys: KeyboardFrame): boolean {
  return (keys.steerLeft && !prev.steerLeft) || (keys.steerRight && !prev.steerRight);
}

/**
 * Keyboard steering step: toward the held direction at the ramp rate, back toward centre at the
 * return rate (also when the range shrinks with speed, or the other key is pressed), both relative
 * to the current range and capped at the keyboard's steering wheel rate limit.
 */
export function stepKeyboardSteer(
  current: number,
  target: number,
  range: number,
  dt: number,
  tuning: InputTuning,
): number {
  const k = tuning.keyboard;
  const cap = steeringWheelRateToSteerPerS(k.steeringWheelRateLimitDegPerS);
  const rampRate = Math.min(range / k.steerRampTimeS, cap);
  const returnRate = Math.min(range / k.steerReturnTimeS, cap);
  // Moving toward or across centre: return rate until centre, then ramp rate beyond it.
  if (current !== 0 && Math.sign(target - current) !== Math.sign(current)) {
    const toCentre = Math.min(Math.abs(current), Math.abs(target - current));
    const tReturn = toCentre / returnRate;
    if (tReturn >= dt) return moveToward(current, target, returnRate * dt);
    const atCentreOrTarget = moveToward(current, target, toCentre);
    return moveToward(atCentreOrTarget, target, rampRate * (dt - tReturn));
  }
  return moveToward(current, target, rampRate * dt);
}

/** Keyboard pedal step: apply in `pedalApplyTimeS`, release in `pedalReleaseTimeS` (full travel). */
export function stepKeyboardPedal(
  current: number,
  target: number,
  dt: number,
  tuning: InputTuning,
): number {
  const k = tuning.keyboard;
  const rate = target > current ? 1 / k.pedalApplyTimeS : 1 / k.pedalReleaseTimeS;
  return moveToward(current, target, rate * dt);
}

/**
 * One frame of input smoothing. `dt` is the time since the previous frame, s (clamped to
 * `maxFrameIntervalS`); `speed` is the car's speed, m/s, used only for the keyboard steering range.
 *
 * The source is the device used most recently, switched on a change, never on a held value: the
 * gamepad takes over when its shaped values differ by more than `switchEpsilon` from the baseline
 * (the values saved when the keyboard took over), the keyboard when a driving key is newly pressed; otherwise the source stays (the keyboard if the
 * gamepad disconnects). Smoothing continues from the current smoothed values, so the steering
 * continues without a jump; the gamepad pedals are not ramped, so they follow the triggers at once.
 *
 * Mouse steering (when `frame.mouse` is given): the mouse takes the steering when its request
 * moves by more than `mouse.switchEpsilon` from its baseline, and keeps it until a steering key is
 * pressed or the gamepad moves (a pedal key does not take it back: with the mouse, the pedals are
 * on the keyboard). It is rate limited like the gamepad, never shaped.
 */
export function stepInput(
  state: InputState,
  frame: RawFrame,
  speed: number,
  dt: number,
  tuning: InputTuning,
): { state: InputState; display: InputDisplay } {
  const h = clamp(Number.isFinite(dt) ? dt : 0, 0, tuning.maxFrameIntervalS);
  const range = keyboardSteerRange(speed, tuning);
  const padRaw = frame.gamepad ? mapGamepad(frame.gamepad, tuning) : null;
  const mouseRaw = frame.mouse ? mapMouseSteer(frame.mouse, tuning) : null;
  const mouseMoved =
    mouseRaw !== null &&
    state.mouseBaseline !== null &&
    Math.abs(mouseRaw - state.mouseBaseline) > tuning.mouse.switchEpsilon;

  let source = state.source;
  const keyTakesOver =
    source === 'mouse'
      ? steerKeyNewlyPressed(state.prevKeys, frame.keyboard)
      : keyNewlyPressed(state.prevKeys, frame.keyboard);
  if (padRaw && gamepadMoved(state.padBaseline, padRaw, tuning.gamepad.switchEpsilon)) {
    source = 'gamepad';
  } else if (mouseMoved) source = 'mouse';
  else if (keyTakesOver) source = 'keyboard';
  else if (source === 'gamepad' && !padRaw) source = 'keyboard';
  else if (source === 'mouse' && mouseRaw === null) source = 'keyboard';

  const prev = state.smoothed;
  let raw: SmoothedInput;
  let smoothed: SmoothedInput;
  if (source === 'gamepad' && padRaw) {
    raw = padRaw;
    const steerRate = steeringWheelRateToSteerPerS(tuning.gamepad.steeringWheelRateDegPerS);
    smoothed = {
      steer: moveToward(prev.steer, raw.steer, steerRate * h),
      // Triggers are analog: the driver's foot sets the rate, so no pedal ramp.
      throttle: raw.throttle,
      brake: raw.brake,
    };
  } else if (source === 'mouse' && mouseRaw !== null) {
    const pedals = mapKeyboard(frame.keyboard, range, tuning);
    raw = { steer: mouseRaw, throttle: pedals.throttle, brake: pedals.brake };
    const steerRate = steeringWheelRateToSteerPerS(tuning.mouse.steeringWheelRateDegPerS);
    smoothed = {
      steer: moveToward(prev.steer, raw.steer, steerRate * h),
      throttle: stepKeyboardPedal(prev.throttle, raw.throttle, h, tuning),
      brake: stepKeyboardPedal(prev.brake, raw.brake, h, tuning),
    };
  } else {
    raw = mapKeyboard(frame.keyboard, range, tuning);
    smoothed = {
      steer: stepKeyboardSteer(prev.steer, raw.steer, range, h, tuning),
      throttle: stepKeyboardPedal(prev.throttle, raw.throttle, h, tuning),
      brake: stepKeyboardPedal(prev.brake, raw.brake, h, tuning),
    };
  }

  // The gamepad drives: track it. The keyboard took over this frame: save the pad's values. The
  // keyboard keeps driving: keep the saved values (a slow squeeze builds up against them).
  let padBaseline: SmoothedInput | null = null;
  if (padRaw) {
    padBaseline =
      source === 'gamepad' || state.source === 'gamepad' ? padRaw : (state.padBaseline ?? NEUTRAL);
  }
  // The same for the mouse; a pointer seen for the first time becomes the baseline as it is.
  let mouseBaseline: number | null = null;
  if (mouseRaw !== null) {
    mouseBaseline =
      source === 'mouse' || state.source === 'mouse' || state.mouseBaseline === null
        ? mouseRaw
        : state.mouseBaseline;
  }

  return {
    state: { source, smoothed, padBaseline, mouseBaseline, prevKeys: { ...frame.keyboard } },
    display: {
      source,
      raw,
      smoothed,
      keyboardSteerRange: range,
      halfPedal: source !== 'gamepad' && frame.keyboard.halfPedal,
    },
  };
}
