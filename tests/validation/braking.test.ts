/**
 * Braking validation, V1 to V5 of docs/spec.md, section 11 (issue #22; W7).
 *
 * Every stop is measured as owner-review R17 sets: from the step the pedal goes down (the car
 * starts 1 % faster and the pedal goes down the step the speed reaches the target), including the
 * 0.15 s pressure build-up of spec 4.5, to 0.01 m/s, along the ground path of the centre of
 * gravity. The car is the MVP sedan with its real driver aids (`createDriverAids`); TCS and ESC
 * are off so that only ABS (or no aid) acts on the brakes.
 *
 * Auto Bild does not publish where its measurement starts (pedal down, or full pressure, or the
 * first ABS cycle), so R17's "pedal down" start is kept; starting at full pressure would shorten
 * each stop by about the distance covered in half the 0.15 s build (2 m from 100 km/h).
 */

import { describe, expect, it } from 'vitest';
import { createDriverAids } from '../../src/physics/aids/driverAids';
import type { SurfaceId, VehicleState } from '../../src/physics/types';
import { kmhToMetresPerSecond, radiansToDegrees } from '../../src/physics/units';
import { SEDAN } from '../../src/physics/vehicles/sedan';
import {
  displacementFrom,
  flatPad,
  headingChange,
  runManoeuvre,
  speedAtMost,
  steerForSteeringWheelDeg,
  stoppingDistance,
  timeline,
  type Phase,
} from './harness';

/** A wheel counts as locked when its rim turns slower than a tenth of the car's forward speed. */
const LOCKED_SHARE = 0.1;

/** All four wheels locked while the car still moves forward faster than 1 m/s. */
function allWheelsLocked(state: Readonly<VehicleState>): boolean {
  const vx = state.velocity.x;
  if (vx < 1) return false;
  return state.wheels.every((w) => Math.abs(w.spinRate) * SEDAN.rollingRadius < LOCKED_SHARE * vx);
}

interface StopOptions {
  surface: SurfaceId;
  speedKmh: number;
  abs: boolean;
  /**
   * When to turn the steering wheel to 90° (left), if at all: 'locked' the step all four wheels
   * are locked, or a delay after the pedal goes down, s.
   */
  steerAt?: 'locked' | number;
}

/** A full-brake stop from `speedKmh` (R17), optionally with 90° at the steering wheel. */
function stop(options: StopOptions) {
  const { surface, speedKmh, abs, steerAt } = options;
  const target = kmhToMetresPerSecond(speedKmh);
  let brakeTime = Infinity;
  const phases: Phase[] = [
    {
      label: 'brake',
      when: (s) => {
        if (s.speed > target) return false;
        brakeTime = s.time;
        return true;
      },
      set: { brake: 1 },
    },
  ];
  if (steerAt !== undefined) {
    phases.push({
      label: 'steer',
      when: steerAt === 'locked' ? allWheelsLocked : (s) => s.time >= brakeTime + steerAt - 1e-9,
      set: { steer: steerForSteeringWheelDeg(90) },
    });
  }
  const input = timeline(phases, { abs, tcs: false, esc: false });
  const run = runManoeuvre({
    world: flatPad(surface),
    input,
    aids: createDriverAids(SEDAN),
    speed: target * 1.01,
    duration: 20,
    until: speedAtMost(0.01),
  });
  const result = stoppingDistance(run.trace);
  if (!result) throw new Error(`no stop on ${surface} from ${speedKmh} km/h`);
  const steerTime = input.startTime('steer');
  const from = steerTime ?? result.from;
  return {
    ...result,
    /** When the steering went to 90°, s after the pedal, or undefined. */
    steerDelay: steerTime === undefined ? undefined : steerTime - result.from,
    /** Heading change from the steering input (or the pedal) to the stop, degrees, + left. */
    headingDeg: radiansToDegrees(headingChange(run.trace, from, result.stopTime)),
    /** Sideways offset at the stop from the line the car followed at the steering input, m. */
    left: displacementFrom(run.trace, from, result.stopTime).left,
  };
}

function report(label: string, r: ReturnType<typeof stop>): void {
  const steer =
    r.steerDelay === undefined
      ? ''
      : `, steering at +${r.steerDelay.toFixed(3)} s: heading ${r.headingDeg.toFixed(1)}°, ` +
        `${r.left.toFixed(2)} m left`;
  process.stdout.write(
    `${label}: ${r.distance.toFixed(2)} m in ${r.duration.toFixed(2)} s ` +
      `(braked at ${(r.startSpeed * 3.6).toFixed(2)} km/h)${steer}\n`,
  );
}

describe('braking validation (spec 11, V1 to V5)', () => {
  // V1. Source: Auto Bild 2024 winter tire test (as reported by tyrereviews.com), dry braking 100
  // to 0 km/h, 43.0 to 46.4 m across the winter tires tested; spec 11 sets 42 to 48 m.
  it('V1: dry asphalt, ABS on, 100 to 0 km/h in 42 to 48 m', () => {
    const r = stop({ surface: 'dryAsphalt', speedKmh: 100, abs: true });
    report('V1 dry, ABS on, 100 km/h', r);
    expect(r.startSpeed * 3.6).toBeCloseTo(100, 1);
    expect(r.distance).toBeGreaterThanOrEqual(42);
    expect(r.distance).toBeLessThanOrEqual(48);
  });

  // V2. Source: the same Auto Bild 2024 test, snow braking 50 to 0 km/h, 29.1 to 30.9 m; spec 11
  // sets 27 to 33 m.
  it('V2: packed snow, ABS on, 50 to 0 km/h in 27 to 33 m', () => {
    const r = stop({ surface: 'packedSnow', speedKmh: 50, abs: true });
    report('V2 snow, ABS on, 50 km/h', r);
    expect(r.startSpeed * 3.6).toBeCloseTo(50, 1);
    expect(r.distance).toBeGreaterThanOrEqual(27);
    expect(r.distance).toBeLessThanOrEqual(33);
  });

  // V3. Derived from V1 and V2 (spec 11); ICBC, Learn to Drive Smart: on snow, allow at least
  // twice the normal braking distance.
  it('V3: from 50 km/h with ABS, snow needs 2 to 3.5 times the dry distance', () => {
    const dry = stop({ surface: 'dryAsphalt', speedKmh: 50, abs: true });
    const snow = stop({ surface: 'packedSnow', speedKmh: 50, abs: true });
    report('V3 dry, ABS on, 50 km/h', dry);
    const ratio = snow.distance / dry.distance;
    process.stdout.write(`V3 snow / dry, 50 km/h, ABS on: ${ratio.toFixed(2)}\n`);
    expect(ratio).toBeGreaterThanOrEqual(2);
    expect(ratio).toBeLessThanOrEqual(3.5);
  });

  // V4. Sources: ICBC, Learn to Drive Smart, and the Canada Safety Council: locked wheels do not
  // steer. When the steering is applied: the step all four wheels are locked. That is the
  // situation the sources describe (the wheels are locked, then the driver steers), and the only
  // reading a correct model can meet: steering turned while the pedal goes down acts on rolling
  // wheels during the 0.15 s pressure build (spec 4.5), and the yaw it starts carries through the
  // slide, since locked wheels hardly damp it (that run is printed below, not gated).
  it('V4: packed snow, ABS off, 90° at the steering wheel once the wheels lock: under 3° of heading change', () => {
    const r = stop({ surface: 'packedSnow', speedKmh: 50, abs: false, steerAt: 'locked' });
    report('V4 snow, ABS off, 50 km/h', r);
    expect(r.steerDelay).toBeDefined();
    expect(r.steerDelay).toBeLessThan(0.5);
    expect(Math.abs(r.headingDeg)).toBeLessThan(3);
  });

  // V5. Source: Canada Safety Council (ABS keeps steering). The same run as V4 with ABS on: the
  // steering goes to 90° at the same time after the pedal as in V4 (ABS keeps the wheels from
  // locking, so "once locked" cannot be the trigger), so the two runs differ only by ABS.
  it('V5: the same with ABS on turns the car over 15°, its path bending toward the steering', () => {
    const locked = stop({ surface: 'packedSnow', speedKmh: 50, abs: false, steerAt: 'locked' });
    const delay = locked.steerDelay;
    if (delay === undefined) throw new Error('the wheels never locked in the V4 run');
    const r = stop({ surface: 'packedSnow', speedKmh: 50, abs: true, steerAt: delay });
    report('V5 snow, ABS on, 50 km/h', r);
    expect(r.headingDeg).toBeGreaterThan(15);
    expect(r.left).toBeGreaterThan(0);
  });

  it('prints the steering at brake onset (both readings of V4, not gated)', () => {
    report(
      'snow, ABS off, steering with the pedal',
      stop({ surface: 'packedSnow', speedKmh: 50, abs: false, steerAt: 0 }),
    );
    report(
      'snow, ABS on, steering with the pedal',
      stop({ surface: 'packedSnow', speedKmh: 50, abs: true, steerAt: 0 }),
    );
  });
});
