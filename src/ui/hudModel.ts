/**
 * The pure part of the HUD (docs/spec.md, sections 8.1 and 10): what each gauge shows for a given
 * vehicle state, and the low-frame-rate warning timer. No DOM, so Vitest runs it directly;
 * `./hud.ts` only writes these values into the page.
 *
 * Every value comes from the interpolated worker snapshot (`VehicleState`), except the "what you
 * ask for" markers, which come from the input layer before smoothing (Product Rule 2: the HUD shows
 * both, so the keyboard smoothing is visible). The calibration of the thresholds below is owner
 * review R33.
 */

import { SURFACES } from '../physics/surfaces';
import { computeTireForces, createTireForces } from '../physics/tire';
import type { Vec3, WheelState } from '../physics/types';
import { radiansToDegrees } from '../physics/units';
import { STRINGS } from './strings';
import { speedInUnit, type SpeedUnit } from './units';

const clamp01 = (x: number): number => (Number.isFinite(x) ? Math.min(1, Math.max(0, x)) : 0);

/** Speed readout in the chosen unit, whole numbers, never negative. */
export function formatSpeed(speed: number, unit: SpeedUnit): string {
  return String(Math.round(Math.max(0, speedInUnit(speed, unit))));
}

/** Gear readout: N for neutral, R for reverse, else the gear number. */
export function formatGear(gear: number): string {
  if (gear === 0) return STRINGS.hud.neutral;
  if (gear < 0) return STRINGS.hud.reverse;
  return String(gear);
}

/** A steering value -1..1 (+ left) as a bar from the centre: left edge and width, percent. */
export function steerBar(steer: number): { leftPct: number; widthPct: number } {
  const s = Number.isFinite(steer) ? Math.min(1, Math.max(-1, steer)) : 0;
  // + left: a left steer grows the bar from the centre toward the left.
  const widthPct = Math.abs(s) * 50;
  return { leftPct: s > 0 ? 50 - widthPct : 50, widthPct };
}

/** Where a steering value -1..1 (+ left) sits on the steering track, percent from its left edge. */
export function steerMarkPct(steer: number): number {
  const s = Number.isFinite(steer) ? Math.min(1, Math.max(-1, steer)) : 0;
  return 50 - s * 50;
}

/** A pedal value 0..1 as a bar width, percent. */
export function pedalPct(pedal: number): number {
  return clamp01(pedal) * 100;
}

/** Steering wheel angles under this, degrees, read as centred. */
const WHEEL_CENTRE_DEG = 0.5;

/**
 * The steering wheel readout: the angle as the driver would turn it, rotation for the drawing and
 * a text such as "90° left". `angle` is the steering wheel angle, rad, + left (ISO 8855).
 */
export function steeringWheel(angle: number): { rotateDeg: number; text: string } {
  const deg = Number.isFinite(angle) ? radiansToDegrees(angle) : 0;
  const whole = Math.round(Math.abs(deg));
  const side = Math.abs(deg) < WHEEL_CENTRE_DEG ? 'centre' : deg > 0 ? 'left' : 'right';
  // Screen rotation is clockwise-positive; a left turn (+) turns the wheel anticlockwise.
  return { rotateDeg: -deg, text: STRINGS.hud.wheelAngle(side === 'centre' ? 0 : whole, side) };
}

/**
 * What colour a grip bar takes: its length carries the value, the level only picks a colour.
 * `air`: the wheel is off the ground (no bar, the cell shows it as off the ground).
 */
export type GripLevel = 'low' | 'high' | 'limit' | 'air';

/**
 * Friction use at or above which a bar turns amber: most of the grip is in use, a little more
 * asks for a slide. Calibration, owner review R33.
 */
export const GRIP_HIGH = 0.7;
/**
 * Friction use at or above which a bar turns red: the tire is at the friction ellipse, sliding or
 * about to (the combined slip model caps friction use at 1).
 */
export const GRIP_LIMIT = 0.95;
/**
 * Normalised combined slip (`TireForces.slipNorm`) at or past which a tire is past its friction
 * peak, sliding: its bar shows full and red whatever its friction use, which falls again past the
 * peak (src/physics/tire.ts). The same threshold as the coach's front-axle check
 * (`COACH_EVENT_THRESHOLDS.frontSlipNorm`, src/coach/events.ts).
 */
export const GRIP_PEAK_SLIP_NORM = 1;

/**
 * The grip meter of one tire from friction use alone (spec 8.1): `frictionUse` is |F|/(μ·Fz),
 * 0..1, from the snapshot. The bar's length is that share, in percent; the level adds a colour.
 * `wheelGrip` adds the sliding and off-the-ground cases.
 */
export function gripBar(frictionUse: number): { pct: number; level: GripLevel } {
  const u = clamp01(frictionUse);
  const level: GripLevel = u >= GRIP_LIMIT ? 'limit' : u >= GRIP_HIGH ? 'high' : 'low';
  return { pct: u * 100, level };
}

/** The snapshot fields of one wheel that its grip bar reads. */
export type GripWheel = Pick<
  WheelState,
  'frictionUse' | 'slipRatio' | 'slipAngle' | 'surface' | 'inContact'
>;

/** Scratch for `wheelGrip`, so a frame allocates no tire result. */
const gripTire = createTireForces();

/**
 * The grip meter of one tire (spec 8.1), from its snapshot:
 *
 * - off the ground (`inContact` false): level `air`, no bar. An empty bar would read as all the
 *   grip in reserve.
 * - past the friction peak (normalised combined slip at or above `GRIP_PEAK_SLIP_NORM`, computed
 *   from the wheel's slip ratio, slip angle and surface as the coach does): a full red bar. Past
 *   the peak the force falls again, so friction use alone would show a locked tire on dry asphalt
 *   at about 91 %, as if it had grip in reserve.
 * - otherwise `gripBar(frictionUse)`.
 */
export function wheelGrip(wheel: Readonly<GripWheel>): { pct: number; level: GripLevel } {
  if (!wheel.inContact) return { pct: 0, level: 'air' };
  const surface = SURFACES[wheel.surface];
  if (surface !== undefined) {
    // Fz = Fz0 = 1: the normalised slip does not depend on the load (src/coach/events.ts).
    const tire = computeTireForces(surface, 1, 1, wheel.slipRatio, wheel.slipAngle, gripTire);
    if (tire.slipNorm >= GRIP_PEAK_SLIP_NORM) return { pct: 100, level: 'limit' };
  }
  return gripBar(wheel.frictionUse);
}

/** Under this horizontal speed, m/s, the direction of travel is not shown (it is noise at rest). */
export const TRAVEL_MIN_SPEED = 1;

/**
 * Direction of travel relative to the heading, rad, + left, in (-π, π], from the vehicle-frame
 * velocity (x forward, y left); null below `TRAVEL_MIN_SPEED`. Unlike `bodySlipAngle` it covers a
 * full spin: a car sliding backwards reads ±π.
 */
export function travelAngle(velocity: Readonly<Vec3>): number | null {
  const { x, y } = velocity;
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  if (Math.hypot(x, y) < TRAVEL_MIN_SPEED) return null;
  return Math.atan2(y, x);
}

/**
 * How long an aid light stays on after the aid stops acting, s. ABS releases and reapplies many
 * times a second; without a hold the light would flicker below what the eye can read. Owner
 * review R33.
 */
export const AID_LIGHT_HOLD_S = 0.15;

/**
 * Keeps an aid light on for `holdS` after its last activity, by simulation time.
 *
 * `record` takes every snapshot as it arrives from the worker, so an intervention that lasts a
 * single snapshot still counts even when no displayed frame samples that snapshot (a slow
 * display); `lit` answers for the displayed (interpolated) state's time. The displayed time trails
 * the newest snapshot by about one snapshot interval, so the light may come on up to that much
 * (about 17 ms) before the picture shows the car at that moment; it never misses an intervention.
 */
export class AidLight {
  private lastActiveS = -Infinity;
  private lastTimeS = -Infinity;

  constructor(private readonly holdS = AID_LIGHT_HOLD_S) {}

  /** One snapshot: `active`, the aid acts in it; `timeS`, its simulation time. */
  record(active: boolean, timeS: number): void {
    // A restart sets the time back: forget the old run.
    if (timeS < this.lastTimeS) this.lastActiveS = -Infinity;
    this.lastTimeS = timeS;
    if (active) this.lastActiveS = Math.max(this.lastActiveS, timeS);
  }

  /** Whether the light shows at simulation time `timeS`: the aid acted at most `holdS` before. */
  lit(timeS: number): boolean {
    return timeS - this.lastActiveS <= this.holdS;
  }

  /** `record` then `lit` at the same time, for a caller that sees every snapshot it shows. */
  update(active: boolean, timeS: number): boolean {
    this.record(active, timeS);
    return this.lit(timeS);
  }

  reset(): void {
    this.lastActiveS = -Infinity;
    this.lastTimeS = -Infinity;
  }
}

/** Options of `LowFrameRateMonitor`; the defaults are spec 10 (under 30 fps for 5 s). */
export interface LowFrameRateOptions {
  /** Frame rate under which the display counts as slow, frames per second. */
  thresholdFps: number;
  /** How long the rate must stay under the threshold before the warning shows, s. */
  holdS: number;
  /** How long the rate must stay at or above the threshold before the warning goes, s. */
  clearS: number;
  /** Length of the windows the rate is measured over, s. */
  windowS: number;
  /**
   * A frame interval longer than this, s, is a gap (a hidden tab, a debugger), not a slow display:
   * it restarts the measurement.
   */
  maxGapS: number;
}

/**
 * Note: with `maxGapS` 1, a display slower than 1 frame per second never shows the warning, since
 * each frame restarts the count. Such a display is unusable anyway, and obviously so.
 */
export const LOW_FRAME_RATE_DEFAULTS: Readonly<LowFrameRateOptions> = {
  thresholdFps: 30,
  holdS: 5,
  clearS: 2,
  windowS: 0.5,
  maxGapS: 1,
};

/**
 * The low frame rate warning (spec 10): on when the display rate stays under 30 fps for 5 s, off
 * again after 2 s at or above it. The rate is measured over 0.5 s windows (frames over elapsed
 * time), so one long frame or one quick frame does not decide it. Feed it every displayed frame's
 * interval; reset it whenever the drive stops (menus, pause), so time in a menu never counts.
 */
export class LowFrameRateMonitor {
  private readonly o: LowFrameRateOptions;
  private windowS = 0;
  private frames = 0;
  private slowS = 0;
  private fastS = 0;
  private on = false;

  constructor(options: Partial<LowFrameRateOptions> = {}) {
    this.o = { ...LOW_FRAME_RATE_DEFAULTS, ...options };
  }

  /** Whether the warning shows. */
  get warning(): boolean {
    return this.on;
  }

  /** Counts one displayed frame, `dtS` after the previous one; returns whether the warning shows. */
  frame(dtS: number): boolean {
    if (!Number.isFinite(dtS) || dtS <= 0) return this.on;
    if (dtS > this.o.maxGapS) {
      this.windowS = 0;
      this.frames = 0;
      this.slowS = 0;
      this.fastS = 0;
      return this.on;
    }
    this.windowS += dtS;
    this.frames += 1;
    if (this.windowS < this.o.windowS) return this.on;
    const fps = this.frames / this.windowS;
    // A hair of tolerance, so exactly 30 fps does not count as slow through rounding.
    if (fps < this.o.thresholdFps * (1 - 1e-9)) {
      this.slowS += this.windowS;
      this.fastS = 0;
    } else {
      this.fastS += this.windowS;
      this.slowS = 0;
    }
    this.windowS = 0;
    this.frames = 0;
    if (!this.on && this.slowS >= this.o.holdS) this.on = true;
    else if (this.on && this.fastS >= this.o.clearS) this.on = false;
    return this.on;
  }

  /** Forgets everything measured and hides the warning. */
  reset(): void {
    this.windowS = 0;
    this.frames = 0;
    this.slowS = 0;
    this.fastS = 0;
    this.on = false;
  }
}
