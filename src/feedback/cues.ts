/**
 * The pure part of the sound and rumble cues (docs/spec.md, section 9; issue #34): what each cue
 * does for a given vehicle state. No DOM and no Web Audio, so Vitest runs it directly;
 * `./audio.ts` and `./rumble.ts` only pass these values to the browser.
 *
 * Every cue reads the worker snapshot (`VehicleState`) and nothing else, and nothing here writes
 * back: sound and rumble report what the car does, they never act on it (Product Rule 2).
 *
 * - **Tire scrub** follows each tire's friction use, as the HUD's grip meter shows it
 *   (`wheelGrip`, src/ui/hudModel.ts): silent with grip in reserve, louder toward the limit, full
 *   for a tire past its friction peak (sliding or locked). Its tone depends on the surface: a
 *   squeal on asphalt, a low hiss on snow.
 * - **ABS chatter** follows the ABS modulator phase of each wheel: a click each time a regulated
 *   wheel's valve changes phase, and the pump's buzz while any wheel is regulated.
 * - **Engine note** follows the engine speed: the firing frequency of a four-cylinder four-stroke
 *   engine (two firings per turn), louder with the throttle.
 * - **Rumble** (gamepad) on ABS activity (strong motor, a kick on each pressure release, as the
 *   brake pedal pulses) and on wheelspin of a driven wheel (weak motor).
 *
 * Levels and tones are calibration, owner review R36.
 */

import type { AbsPhase, PerWheel, SurfaceId, VehicleState } from '../physics/types';
import { wheelGrip } from '../ui/hudModel';

const clamp01 = (x: number): number => (Number.isFinite(x) ? Math.min(1, Math.max(0, x)) : 0);

/** 0 at or below `from`, 1 at or above `to`, linear in between. */
const ramp = (x: number, from: number, to: number): number => clamp01((x - from) / (to - from));

// ---------------------------------------------------------------------------------------------
// Engine

/** Firings per engine turn: a four-cylinder four-stroke engine fires twice per turn. */
export const ENGINE_FIRINGS_PER_REV = 2;
/** Below this engine speed, rpm, the engine is taken as stopped: no note. */
export const ENGINE_MIN_RPM = 100;
/** Engine speed above which the note stops rising, rpm (the sedan's rev limit, 6500, plus margin). */
export const ENGINE_MAX_RPM = 7000;
/** Engine level with the throttle closed (idle, coasting), 0..1. */
export const ENGINE_LEVEL_CLOSED = 0.3;
/** Engine level added at full throttle, 0..1. */
export const ENGINE_LEVEL_THROTTLE = 0.5;
/** Engine level added at `ENGINE_MAX_RPM`, 0..1 (a revving engine is louder). */
export const ENGINE_LEVEL_RPM = 0.2;

export interface EngineCue {
  /** Fundamental of the note (firing frequency), Hz. */
  frequencyHz: number;
  /** Loudness, 0..1. */
  level: number;
}

/** The engine note for an engine speed (rpm) and a throttle position (0..1). */
export function engineCue(engineRpm: number, throttle: number): EngineCue {
  const rpm = Number.isFinite(engineRpm) ? Math.min(ENGINE_MAX_RPM, Math.max(0, engineRpm)) : 0;
  if (rpm < ENGINE_MIN_RPM) return { frequencyHz: 0, level: 0 };
  const frequencyHz = (rpm / 60) * ENGINE_FIRINGS_PER_REV;
  const level =
    ENGINE_LEVEL_CLOSED +
    ENGINE_LEVEL_THROTTLE * clamp01(throttle) +
    ENGINE_LEVEL_RPM * (rpm / ENGINE_MAX_RPM);
  return { frequencyHz, level: clamp01(level) };
}

// ---------------------------------------------------------------------------------------------
// Tire scrub

/** Friction use (grip meter share, 0..1) at which a tire starts to be heard. */
export const SCRUB_ONSET = 0.6;
/** Friction use at which a tire is at full scrub: the meter's red zone (R33's `GRIP_LIMIT`). */
export const SCRUB_FULL = 0.95;
/** Car speed at or above which scrub is at full level, m/s; it fades to silence at standstill. */
export const SCRUB_FULL_SPEED = 5;
/** Tires at full scrub that make the cue's full level (two tires at the limit: full). */
export const SCRUB_TIRES_FOR_FULL = 2;

/** The tone of the scrub on one surface: a band-pass filter over noise. */
export interface ScrubTone {
  /** Centre frequency, Hz. */
  frequencyHz: number;
  /** Quality factor (higher: narrower, more of a squeal). */
  q: number;
}

/** Scrub tone per surface: a squeal on asphalt, a low hiss on snow. */
export const SCRUB_TONES: Readonly<Record<SurfaceId, ScrubTone>> = {
  dryAsphalt: { frequencyHz: 1100, q: 8 },
  packedSnow: { frequencyHz: 420, q: 0.9 },
};

export interface ScrubCue {
  /** Loudness, 0..1. */
  level: number;
  /** Tone of the loudest tire's surface. */
  tone: ScrubTone;
}

/** The tire scrub for a state: from each tire's friction use, gated by the car's speed. */
export function scrubCue(state: Readonly<Pick<VehicleState, 'wheels' | 'speed'>>): ScrubCue {
  let sum = 0;
  let loudest = -1;
  let surface: SurfaceId = state.wheels[0].surface;
  for (const wheel of state.wheels) {
    const use = wheelGrip(wheel).pct / 100;
    const level = ramp(use, SCRUB_ONSET, SCRUB_FULL);
    sum += level;
    if (wheel.inContact && level > loudest) {
      loudest = level;
      surface = wheel.surface;
    }
  }
  const speedGate = ramp(Math.abs(state.speed), 0, SCRUB_FULL_SPEED);
  return {
    level: clamp01((sum / SCRUB_TIRES_FOR_FULL) * speedGate),
    tone: SCRUB_TONES[surface] ?? SCRUB_TONES.packedSnow,
  };
}

// ---------------------------------------------------------------------------------------------
// ABS chatter

/** Loudness of the pump buzz with all four wheels regulated, 0..1. */
export const ABS_BUZZ_LEVEL = 0.6;

/** Number of wheels the ABS regulates (phase other than `off`), 0..4. */
export function absRegulatedWheels(phase: Readonly<PerWheel<AbsPhase>>): number {
  return phase.filter((p) => p !== 'off').length;
}

/** The pump buzz level for a set of ABS phases: grows with the wheels regulated, 0..1. */
export function absBuzzLevel(phase: Readonly<PerWheel<AbsPhase>>): number {
  const n = absRegulatedWheels(phase);
  return n === 0 ? 0 : ABS_BUZZ_LEVEL * (0.5 + (0.5 * n) / 4);
}

/**
 * Valve clicks between two snapshots: the wheels whose ABS phase changed to a regulating phase
 * (build, hold or release). A wheel leaving regulation (back to `off`) does not click. The snapshot
 * rate (60 Hz) may hide a phase that lasts less than one interval; the clicks still follow the
 * cycles the snapshots show.
 */
export function absClicks(
  previous: Readonly<PerWheel<AbsPhase>> | null,
  next: Readonly<PerWheel<AbsPhase>>,
): number {
  let clicks = 0;
  for (let i = 0; i < 4; i++) {
    const now = next[i as 0 | 1 | 2 | 3];
    const before = previous ? previous[i as 0 | 1 | 2 | 3] : 'off';
    if (now !== 'off' && now !== before) clicks += 1;
  }
  return clicks;
}

// ---------------------------------------------------------------------------------------------
// Rumble

/** Strong motor while the ABS regulates, 0..1. */
export const RUMBLE_ABS_STRONG = 0.45;
/** Strong motor while a regulated wheel is in its pressure release phase (pedal kick), 0..1. */
export const RUMBLE_ABS_RELEASE_STRONG = 0.8;
/** Weak motor while the ABS regulates, 0..1. */
export const RUMBLE_ABS_WEAK = 0.3;
/** Slip ratio of a driven wheel at which wheelspin starts to rumble. */
export const RUMBLE_SPIN_ONSET = 0.1;
/** Slip ratio of a driven wheel at which the wheelspin rumble is full. */
export const RUMBLE_SPIN_FULL = 0.4;
/** Weak motor at full wheelspin, 0..1. */
export const RUMBLE_SPIN_WEAK = 0.7;

export interface RumbleCue {
  /** Low-frequency (strong) motor, 0..1. */
  strong: number;
  /** High-frequency (weak) motor, 0..1. */
  weak: number;
}

/**
 * Rumble for a state: ABS activity (from the ABS phases) and wheelspin (a wheel with drive torque
 * turning faster than the road), scaled by `strength` (the driver's setting, 0 off to 1 full).
 */
export function rumbleCue(
  state: Readonly<Pick<VehicleState, 'wheels' | 'aids'>>,
  strength = 1,
): RumbleCue {
  const phase = state.aids.abs.phase;
  const regulated = absRegulatedWheels(phase) > 0;
  const releasing = phase.includes('release');
  let spin = 0;
  for (const wheel of state.wheels) {
    if (!wheel.inContact || !(wheel.driveTorque > 0)) continue;
    spin = Math.max(spin, ramp(wheel.slipRatio, RUMBLE_SPIN_ONSET, RUMBLE_SPIN_FULL));
  }
  const s = clamp01(strength);
  const strong = regulated ? (releasing ? RUMBLE_ABS_RELEASE_STRONG : RUMBLE_ABS_STRONG) : 0;
  const weak = Math.max(regulated ? RUMBLE_ABS_WEAK : 0, RUMBLE_SPIN_WEAK * spin);
  return { strong: strong * s, weak: weak * s };
}
