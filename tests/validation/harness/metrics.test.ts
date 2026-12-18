import { describe, expect, it } from 'vitest';
import {
  axleSaturation,
  brakeStartTime,
  centripetalAcceleration,
  displacementFrom,
  drift,
  firstTimeAbsAtLeast,
  headingChange,
  linearFit,
  maxAbs,
  maxBodySlip,
  maxLateralAcceleration,
  maxTrajectoryDeviation,
  movingAverage,
  pathLength,
  stoppingDistance,
  understeerGradient,
} from './metrics';
import { indexRange, sliceTrace, traceFrom } from './trace';
import { headingForward, headingOf } from './worlds';

/** Sample times 0, dt, ..., up to `duration`, s. */
function times(duration: number, dt = 0.01): number[] {
  const n = Math.round(duration / dt);
  return Array.from({ length: n + 1 }, (_, i) => i * dt);
}

/**
 * A synthetic straight stop along world -Z: constant speed v0 until tb, then a constant
 * deceleration a to rest (the analytic stopping distance is v0²/(2a)).
 */
function syntheticStop(v0: number, a: number, tb: number, dt = 0.001) {
  const t = times(tb + v0 / a + 1, dt);
  const speed = t.map((s) => (s < tb ? v0 : Math.max(0, v0 - a * (s - tb))));
  const travelled = t.map((s) => {
    if (s < tb) return v0 * s;
    const u = Math.min(s - tb, v0 / a);
    return v0 * tb + v0 * u - 0.5 * a * u * u;
  });
  return traceFrom({
    t,
    speed,
    z: travelled.map((d) => -d),
    brake: t.map((s) => (s < tb ? 0 : 1)),
  });
}

describe('validation metrics (synthetic data)', () => {
  it('finds the brake application and the stopping distance v0²/(2a)', () => {
    const v0 = 20;
    const a = 4;
    const trace = syntheticStop(v0, a, 1);
    expect(brakeStartTime(trace)).toBeCloseTo(1, 9);
    const stop = stoppingDistance(trace);
    expect(stop).toBeDefined();
    // Sampling at 1 ms: the stop sample lands within one step of the analytic stop.
    expect(stop?.distance).toBeCloseTo((v0 * v0) / (2 * a), 3);
    expect(stop?.duration).toBeCloseTo(v0 / a, 2);
    expect(stop?.startSpeed).toBe(v0);
  });

  it('measures the stopping distance from a given time, and is undefined without a stop', () => {
    const trace = syntheticStop(10, 5, 2);
    // From 1 s: 10 m of constant speed, then 10 m of braking.
    expect(stoppingDistance(trace, { from: 1 })?.distance).toBeCloseTo(20, 3);
    const rolling = traceFrom({ t: times(5), speed: times(5).map(() => 3) });
    expect(stoppingDistance(rolling, { from: 0 })).toBeUndefined();
    expect(stoppingDistance(rolling)).toBeUndefined(); // never braked
  });

  it('sums the horizontal path length, ignoring height', () => {
    // A quarter circle of radius 10 m with a climb: length 5π m on the ground.
    const t = times(1, 0.0005);
    const angle = t.map((s) => (s * Math.PI) / 2);
    const trace = traceFrom({
      t,
      x: angle.map((q) => 10 * Math.cos(q)),
      z: angle.map((q) => 10 * Math.sin(q)),
      y: t.map((s) => 3 * s),
    });
    expect(pathLength(trace)).toBeCloseTo(5 * Math.PI, 4);
    expect(pathLength(trace, 0, 0.5)).toBeCloseTo(2.5 * Math.PI, 4);
  });

  it('counts heading change through ±180° without wrapping', () => {
    // 1.5 turns to the left at a constant yaw rate, recorded wrapped as VehicleState.heading is.
    const t = times(3);
    const unwrapped = t.map((s) => s * Math.PI);
    const wrapped = unwrapped.map((h) => Math.atan2(Math.sin(h), Math.cos(h)));
    const trace = traceFrom({ t, heading: wrapped });
    expect(headingChange(trace)).toBeCloseTo(3 * Math.PI, 9);
    expect(headingChange(trace, 1, 2)).toBeCloseTo(Math.PI, 9);
    const right = traceFrom({ t, heading: wrapped.map((h) => -h) });
    expect(headingChange(right)).toBeCloseTo(-3 * Math.PI, 9);
  });

  it('measures the displacement along and to the left of the start heading', () => {
    // Start heading 30° left of world -Z; move 4 m forward and 1 m left of it.
    const h = Math.PI / 6;
    const f = headingForward(h);
    const l = headingForward(h + Math.PI / 2);
    const trace = traceFrom({
      t: [0, 1],
      heading: [h, h + 0.2],
      x: [5, 5 + 4 * f.x + 1 * l.x],
      z: [-2, -2 + 4 * f.z + 1 * l.z],
    });
    const d = displacementFrom(trace);
    expect(d.forward).toBeCloseTo(4, 12);
    expect(d.left).toBeCloseTo(1, 12);
    // The car's left at heading 0 is world -X (VEHICLE_AXES_AT_IDENTITY).
    expect(headingForward(Math.PI / 2).x).toBeCloseTo(-1, 12);
    expect(headingOf(f.x, f.z)).toBeCloseTo(h, 12);
  });

  it('finds the largest absolute value and the first crossing in a window', () => {
    const t = times(2);
    const beta = t.map((s) => -0.1 * s); // body slip growing to the right
    const trace = traceFrom({ t, bodySlip: beta });
    expect(maxBodySlip(trace)).toBeCloseTo(0.2, 12);
    expect(maxBodySlip(trace, 0, 1)).toBeCloseTo(0.1, 12);
    expect(firstTimeAbsAtLeast(trace, beta, 0.05)).toBeCloseTo(0.5, 9);
    expect(firstTimeAbsAtLeast(trace, beta, 0.05, 1)).toBeCloseTo(1, 9);
    expect(firstTimeAbsAtLeast(trace, beta, 0.5)).toBeUndefined();
    expect(maxAbs(trace, beta, 5, 6)).toBe(0); // empty window
  });

  it('averages out vibration before taking the peak lateral acceleration', () => {
    // 3 m/s² steady with a ±2 m/s² vibration at 20 Hz: the smoothed peak stays near 3.
    const t = times(4, 0.001);
    const aLat = t.map((s) => 3 + 2 * Math.sin(2 * Math.PI * 20 * s));
    const trace = traceFrom({ t, aLat });
    expect(maxAbs(trace, aLat)).toBeGreaterThan(4.9);
    expect(maxLateralAcceleration(trace)).toBeCloseTo(3, 1);
    const flat = movingAverage(
      trace,
      t.map(() => 7),
      0.3,
    );
    expect(flat.every((v) => Math.abs(v - 7) < 1e-12)).toBe(true);
  });

  it('gives the centripetal acceleration as speed times yaw rate', () => {
    // 15 m/s on a 100 m radius: r = 0.15 rad/s, ay = 2.25 m/s².
    const trace = traceFrom({ t: [0, 1], speed: [15, 15], yawRate: [0.15, -0.15] });
    const ay = centripetalAcceleration(trace);
    expect(ay[0]).toBeCloseTo(2.25, 12);
    expect(ay[1]).toBeCloseTo(-2.25, 12);
  });

  it('tells which axle saturates first', () => {
    const t = times(10, 0.1);
    const ramp = (rate: number) => t.map((s) => Math.min(1, rate * s));
    const frontFirst = traceFrom({ t, frontFrictionUse: ramp(0.2), rearFrictionUse: ramp(0.12) });
    const r1 = axleSaturation(frontFirst);
    expect(r1.first).toBe('front');
    expect(r1.front).toBeCloseTo(5, 9);
    expect(r1.rear).toBeCloseTo(8.3, 9);
    const rearFirst = traceFrom({ t, frontFrictionUse: ramp(0.05), rearFrictionUse: ramp(0.15) });
    expect(axleSaturation(rearFirst)).toMatchObject({ first: 'rear', front: undefined });
    const neither = traceFrom({ t, frontFrictionUse: ramp(0.05), rearFrictionUse: ramp(0.05) });
    expect(axleSaturation(neither).first).toBe('neither');
    const both = traceFrom({ t, frontFrictionUse: ramp(0.2), rearFrictionUse: ramp(0.2) });
    expect(axleSaturation(both).first).toBe('both');
    expect(axleSaturation(frontFirst, { threshold: 0.5 }).front).toBeCloseTo(2.5, 9);
  });

  it('measures drift from the start position and the largest speed', () => {
    const t = times(10, 0.1);
    const trace = traceFrom({
      t,
      x: t.map((s) => 0.001 * s),
      y: t.map(() => 0.5),
      z: t.map((s) => -0.002 * s),
      speed: t.map((s) => (s > 5 ? 0.0004 : 0.0001)),
    });
    const d = drift(trace);
    expect(d.maxDisplacement).toBeCloseTo(Math.hypot(0.01, 0.02), 12);
    expect(d.maxSpeed).toBe(0.0004);
    expect(drift(trace, 5).maxDisplacement).toBeCloseTo(Math.hypot(0.005, 0.01), 9);
  });

  it('compares two trajectories at matching times, whatever their sample rates', () => {
    const fine = times(2, 0.001);
    const coarse = times(2, 0.01);
    const a = traceFrom({ t: fine, x: fine.map((s) => 10 * s) });
    const b = traceFrom({ t: coarse, x: coarse.map((s) => 10 * s + (s > 1.5 ? 0.004 : 0)) });
    expect(maxTrajectoryDeviation(a, b)).toBeCloseTo(0.004, 9);
    expect(maxTrajectoryDeviation(b, a)).toBeCloseTo(0.004, 9);
    expect(maxTrajectoryDeviation(a, a)).toBe(0);
    const later = traceFrom({ t: [5, 6] });
    expect(() => maxTrajectoryDeviation(a, later)).toThrow(RangeError);
  });

  it('fits a line and recovers a known understeer gradient', () => {
    const fit = linearFit([0, 1, 2, 3], [1, 3, 5, 7]);
    expect(fit.slope).toBeCloseTo(2, 12);
    expect(fit.intercept).toBeCloseTo(1, 12);
    expect(fit.r2).toBeCloseTo(1, 12);
    expect(() => linearFit([1], [1])).toThrow(RangeError);

    // Constant radius R = 100 m, speed rising: δ = atan(L/R) + K·ay with K = 0.004 rad/(m/s²).
    const L = 2.7;
    const R = 100;
    const K = 0.004;
    const t = times(20, 0.1);
    const speed = t.map((s) => 8 + 0.5 * s);
    const yawRate = speed.map((v) => v / R);
    const roadWheelAngle = speed.map((v) => Math.atan(L / R) + (K * v * v) / R);
    const trace = traceFrom({ t, speed, yawRate, roadWheelAngle });
    const left = understeerGradient(trace, L);
    expect(left.gradient).toBeCloseTo(K, 9);
    expect(left.r2).toBeCloseTo(1, 9);
    // The same run turning right gives the same gradient.
    const right = traceFrom({
      t,
      speed,
      yawRate: yawRate.map((r) => -r),
      roadWheelAngle: roadWheelAngle.map((d) => -d),
    });
    expect(understeerGradient(right, L).gradient).toBeCloseTo(K, 9);
  });

  it('understeerGradient reads the path curvature r/V, not a nominal radius', () => {
    // A neutral car (K = 0) running wide as the speed rises: the radius it follows grows from
    // 100 m to 110 m, its road-wheel angle always the Ackermann angle of that radius.
    const L = 2.7;
    const t = times(20);
    const speed = t.map((s) => 10 + s);
    const radius = t.map((s) => 100 + s / 2);
    const yawRate = speed.map((v, i) => v / (radius[i] as number));
    const roadWheelAngle = radius.map((r) => Math.atan(L / r));
    const trace = traceFrom({ t, speed, yawRate, roadWheelAngle });
    expect(Math.abs(understeerGradient(trace, L).gradient)).toBeLessThan(1e-9);
  });

  it('selects inclusive time windows', () => {
    const trace = traceFrom({ t: [0, 0.5, 1, 1.5, 2] });
    expect(indexRange(trace, 0.5, 1.5)).toEqual([1, 4]);
    expect(indexRange(trace)).toEqual([0, 5]);
    expect(sliceTrace(trace, 1).t).toEqual([1, 1.5, 2]);
    expect(() => traceFrom({ t: [0, 1], x: [0] })).toThrow(RangeError);
  });
});
