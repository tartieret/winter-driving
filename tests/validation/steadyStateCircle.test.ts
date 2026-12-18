/**
 * Steady state on the 100 m circle, speed raised slowly, ESC off (docs/spec.md, section 11, V6 and
 * V7; issue #23).
 *
 * The closed-loop test driver (./harness/driver.ts, tests only) holds the car on the circle and
 * raises the speed at 0.1 m/s² after a settling time, until the car can no longer hold the line.
 * ABS is on (it never acts here: no brake), TCS and ESC are off.
 *
 * - **V6:** the largest lateral acceleration, the kinematic one averaged over 0.5 s (owner-review
 *   R17), is 0.30 to 0.40 g on packed snow and 0.80 to 0.95 g on dry asphalt. Basis: derived from
 *   the peak friction of spec 4.3 (snow 0.38, Svendenius 2007: 0.36 to 0.41 for winter tires on
 *   snow; dry 0.95, calibrated to V1, Auto Bild 2024: 43.0 to 46.4 m from 100 km/h).
 * - **V7:** on snow, the front axle saturates first: its friction use reaches 1 before the rear's
 *   (load-weighted, ./harness/trace.ts), and the understeer gradient is positive (SAE J266
 *   constant-radius method, `understeerGradient`, fitted below 80 % of the peak lateral
 *   acceleration, with the path curvature r/V). Basis: a front-drive sedan with 61 % of its weight
 *   on the front axle (spec 4.4) understeers at the limit (Milliken and Milliken, *Race Car
 *   Vehicle Dynamics*, SAE 1995, chapter 5); concept drill 5.
 *
 * Each run also prints the driver's peak steering wheel rate and the radial error at the peak, so
 * a model change that makes the car need superhuman correction shows in the output (PR #88
 * review).
 */

import { describe, expect, it } from 'vitest';
import type { SurfaceId } from '../../src/physics/types';
import { GRAVITY, radiansToDegrees } from '../../src/physics/units';
import { SEDAN } from '../../src/physics/vehicles/sedan';
import {
  axleSaturation,
  circlePad,
  type CirclePath,
  firstTime,
  indexAt,
  maxLateralAcceleration,
  movingAverage,
  pathDriver,
  runManoeuvre,
  timeline,
  understeerGradient,
} from './harness';

const RADIUS = 100;
/** Time the driver holds the start speed before the ramp, s. */
const SETTLE = 10;
/** Speed ramp, m/s². */
const RAMP = 0.1;

/** The V6 run on `surface`: from `startG` g to the speed of `endG` g on the circle. */
function speedRamp(surface: SurfaceId, startG: number, endG: number) {
  const v0 = Math.sqrt(startG * GRAVITY * RADIUS);
  const v1 = Math.sqrt(endG * GRAVITY * RADIUS);
  const world = circlePad(surface, RADIUS);
  const path = world.path as CirclePath;
  const input = pathDriver({
    path,
    base: timeline([], { abs: true, tcs: false, esc: false }),
    speed: (t) => v0 + RAMP * Math.max(0, t - SETTLE),
  });
  const run = runManoeuvre({
    world,
    input,
    speed: v0,
    duration: SETTLE + (v1 - v0) / RAMP,
    recordEvery: 10,
  });
  const tr = run.trace;
  const peak = maxLateralAcceleration(tr, { from: SETTLE });
  const smoothed = movingAverage(tr, tr.aLat, 0.5);
  const peakTime =
    firstTime(tr, (i) => Math.abs(smoothed[i] ?? 0) >= peak - 1e-12, SETTLE) ?? SETTLE;
  const i = indexAt(tr, peakTime);
  const radialError = path.distance({ x: tr.x[i] ?? 0, y: 0, z: tr.z[i] ?? 0 }) - path.radius;
  // Peak steering wheel rate up to the peak, deg/s.
  const fullLockDeg = radiansToDegrees(SEDAN.maxRoadWheelAngle) * SEDAN.steeringRatio;
  let steerRate = 0;
  for (let k = indexAt(tr, 1) + 1; k <= i; k++) {
    const dt = (tr.t[k] ?? 0) - (tr.t[k - 1] ?? 0);
    const rate = (Math.abs((tr.steer[k] ?? 0) - (tr.steer[k - 1] ?? 0)) * fullLockDeg) / dt;
    steerRate = Math.max(steerRate, rate);
  }
  return { trace: tr, peak, peakTime, radialError, steerRate };
}

describe('steady state on the 100 m circle, speed raised slowly, ESC off (spec 11 V6, V7)', () => {
  const snow = speedRamp('packedSnow', 0.15, 0.5);
  const dry = speedRamp('dryAsphalt', 0.5, 1.1);

  for (const [name, run, lo, hi] of [
    ['packed snow', snow, 0.3, 0.4],
    ['dry asphalt', dry, 0.8, 0.95],
  ] as const) {
    it(`V6 ${name}: the largest lateral acceleration is ${lo} to ${hi} g`, () => {
      const g = run.peak / GRAVITY;
      process.stdout.write(
        `V6 ${name}: peak lateral acceleration ${g.toFixed(3)} g (0.5 s average) at ` +
          `${run.peakTime.toFixed(1)} s, radial error there ${run.radialError.toFixed(2)} m, ` +
          `driver's peak steering wheel rate ${run.steerRate.toFixed(0)}°/s\n`,
      );
      expect(g).toBeGreaterThanOrEqual(lo);
      expect(g).toBeLessThanOrEqual(hi);
    });
  }

  it('V7 packed snow: the front axle saturates first and the understeer gradient is positive', () => {
    const tr = snow.trace;
    const saturation = axleSaturation(tr, { from: SETTLE });
    const smoothed = movingAverage(tr, tr.aLat, 0.5);
    const linearEnd =
      firstTime(tr, (i) => Math.abs(smoothed[i] ?? 0) >= 0.8 * snow.peak, SETTLE) ?? SETTLE;
    const K = understeerGradient(tr, SEDAN.wheelbase, SETTLE, linearEnd);
    // Also over the lower half of that range alone, so a positive slope is not an end effect.
    const lowerHalf = understeerGradient(tr, SEDAN.wheelbase, SETTLE, (SETTLE + linearEnd) / 2);
    const degPerG = (k: number) => radiansToDegrees(k) * GRAVITY;
    process.stdout.write(
      `V7 packed snow: front friction use reaches 0.99 at ${saturation.front?.toFixed(1)} s, ` +
        `rear ${saturation.rear === undefined ? 'never' : `at ${saturation.rear.toFixed(1)} s`}; ` +
        `understeer gradient ${degPerG(K.gradient).toFixed(2)}°/g (r² ${K.r2.toFixed(2)}) up to ` +
        `80 % of the peak, ${degPerG(lowerHalf.gradient).toFixed(2)}°/g over its lower half\n`,
    );
    expect(saturation.first).toBe('front');
    expect(K.gradient).toBeGreaterThan(0);
    expect(lowerHalf.gradient).toBeGreaterThan(0);
  });
});
