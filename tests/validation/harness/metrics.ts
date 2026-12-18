/**
 * Metrics of a validation run (docs/spec.md, section 11), computed from a `Trace` only, so each is
 * unit-tested on synthetic data (metrics.test.ts). SI units, angles in rad. A time window `from`,
 * `to` is in s of run time and inclusive; it defaults to the whole trace.
 */

import { wrapAngle } from '../../../src/physics/frames';
import { indexAt, indexRange, type Trace } from './trace';
import { headingForward } from './worlds';

const range = indexRange;

const at = (values: readonly number[], i: number) => values[i] as number;

/** Time of the first sample at or after `from` where `test` holds, s, or undefined. */
export function firstTime(
  trace: Trace,
  test: (i: number) => boolean,
  from?: number,
  to?: number,
): number | undefined {
  const [a, b] = range(trace, from, to);
  for (let i = a; i < b; i++) if (test(i)) return at(trace.t, i);
  return undefined;
}

/** Time the brake pedal is first above `threshold` (default 0), s, or undefined. */
export function brakeStartTime(trace: Trace, threshold = 0): number | undefined {
  return firstTime(trace, (i) => at(trace.brake, i) > threshold);
}

/**
 * Horizontal distance the centre of gravity travels between `from` and `to`, m: the length of its
 * path in the ground plane (x, z), summed over samples.
 */
export function pathLength(trace: Trace, from?: number, to?: number): number {
  const [a, b] = range(trace, from, to);
  let length = 0;
  for (let i = a + 1; i < b; i++) {
    length += Math.hypot(at(trace.x, i) - at(trace.x, i - 1), at(trace.z, i) - at(trace.z, i - 1));
  }
  return length;
}

export interface StoppingResult {
  /** Path length from the brake application to the stop, m (`pathLength`). */
  distance: number;
  /** Time from the brake application to the stop, s. */
  duration: number;
  /** Speed at the brake application, m/s. */
  startSpeed: number;
  /** Brake application time, s. */
  from: number;
  /** Stop time, s: the first sample at or below the stop speed. */
  stopTime: number;
}

/**
 * Stopping distance: path length from the brake application (the first sample with the brake
 * pedal above 0, or `from`) to the first sample whose speed is at or below `stopSpeed` (default
 * 0.01 m/s). Undefined if the brake is never applied or the car never stops.
 */
export function stoppingDistance(
  trace: Trace,
  options: { from?: number; stopSpeed?: number } = {},
): StoppingResult | undefined {
  const from = options.from ?? brakeStartTime(trace);
  if (from === undefined) return undefined;
  const stopSpeed = options.stopSpeed ?? 0.01;
  const stopTime = firstTime(trace, (i) => at(trace.speed, i) <= stopSpeed, from);
  if (stopTime === undefined) return undefined;
  const i = indexAt(trace, from);
  return {
    distance: pathLength(trace, from, stopTime),
    duration: stopTime - from,
    startSpeed: at(trace.speed, i),
    from,
    stopTime,
  };
}

/**
 * Change of heading between `from` and `to`, rad, + to the left: the sum of the wrapped
 * sample-to-sample changes, so a car that turns past ±180° keeps counting.
 */
export function headingChange(trace: Trace, from?: number, to?: number): number {
  const [a, b] = range(trace, from, to);
  let change = 0;
  for (let i = a + 1; i < b; i++) {
    change += wrapAngle(at(trace.heading, i) - at(trace.heading, i - 1));
  }
  return change;
}

/**
 * Offset of the position at `to` from the line through the position at `from` along the heading
 * at `from`, m: `left` + to the left of that line, `forward` along it. V5's "path bends toward
 * the steering" reads `left`.
 */
export function displacementFrom(
  trace: Trace,
  from?: number,
  to?: number,
): { forward: number; left: number } {
  const [a, b] = range(trace, from, to);
  if (b <= a) return { forward: 0, left: 0 };
  const dx = at(trace.x, b - 1) - at(trace.x, a);
  const dz = at(trace.z, b - 1) - at(trace.z, a);
  const f = headingForward(at(trace.heading, a));
  const l = headingForward(at(trace.heading, a) + Math.PI / 2);
  return { forward: dx * f.x + dz * f.z, left: dx * l.x + dz * l.z };
}

/** Largest absolute value of `values` in the window, or 0 if the window is empty. */
export function maxAbs(
  trace: Trace,
  values: readonly number[],
  from?: number,
  to?: number,
): number {
  const [a, b] = range(trace, from, to);
  let m = 0;
  for (let i = a; i < b; i++) m = Math.max(m, Math.abs(at(values, i)));
  return m;
}

/**
 * Centred moving average over `window` s (an odd number of samples, at least 1), shrinking at the
 * ends. Assumes a uniform sample interval.
 */
export function movingAverage(trace: Trace, values: readonly number[], window: number): number[] {
  const n = values.length;
  if (n === 0) return [];
  const dt = n > 1 ? (at(trace.t, n - 1) - at(trace.t, 0)) / (n - 1) : 1;
  const half = Math.max(0, Math.floor(window / dt / 2));
  const prefix = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) prefix[i + 1] = (prefix[i] as number) + at(values, i);
  const out = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    const lo = Math.max(0, i - half);
    const hi = Math.min(n, i + half + 1);
    out[i] = ((prefix[hi] as number) - (prefix[lo] as number)) / (hi - lo);
  }
  return out;
}

/**
 * Centripetal acceleration of the centre of gravity, m/s², + to the left: speed × yaw rate, the
 * steady-state lateral acceleration (exact on a circle at constant speed and body slip). Free of
 * the step-to-step noise of the kinematic `aLat`.
 */
export function centripetalAcceleration(trace: Trace): number[] {
  return trace.speed.map((v, i) => v * at(trace.yawRate, i));
}

/**
 * Largest absolute lateral acceleration in the window, m/s²: the kinematic `aLat` averaged over
 * `window` s (default 0.5 s) to take out the suspension and tire vibration. Only samples whose
 * whole averaging window lies inside the trace count (the shrunken windows at the ends would let
 * vibration through); if the trace is shorter than the window, every sample counts.
 */
export function maxLateralAcceleration(
  trace: Trace,
  options: { from?: number; to?: number; window?: number } = {},
): number {
  const window = options.window ?? 0.5;
  const smoothed = movingAverage(trace, trace.aLat, window);
  const first = trace.t[0] ?? 0;
  const last = trace.t[trace.t.length - 1] ?? 0;
  let from = options.from ?? -Infinity;
  let to = options.to ?? Infinity;
  if (last - first > window) {
    from = Math.max(from, first + window / 2);
    to = Math.min(to, last - window / 2);
  }
  return maxAbs(trace, smoothed, from, to);
}

/** Largest absolute body slip angle in the window, rad. */
export function maxBodySlip(trace: Trace, from?: number, to?: number): number {
  return maxAbs(trace, trace.bodySlip, from, to);
}

/** First time |values| reaches `threshold` at or after `from`, s, or undefined. */
export function firstTimeAbsAtLeast(
  trace: Trace,
  values: readonly number[],
  threshold: number,
  from?: number,
  to?: number,
): number | undefined {
  return firstTime(trace, (i) => Math.abs(at(values, i)) >= threshold, from, to);
}

export interface AxleSaturation {
  /** First time the front axle's friction use reaches the threshold, s, or undefined. */
  front: number | undefined;
  /** Same for the rear axle. */
  rear: number | undefined;
  /** Which reached it first ('both' on the same sample, 'neither' if none did). */
  first: 'front' | 'rear' | 'both' | 'neither';
}

/**
 * Which axle saturates first: the first time each axle's friction use reaches `threshold`
 * (default 0.99), at or after `from`.
 */
export function axleSaturation(
  trace: Trace,
  options: { threshold?: number; from?: number; to?: number } = {},
): AxleSaturation {
  const threshold = options.threshold ?? 0.99;
  const { from, to } = options;
  const front = firstTime(trace, (i) => at(trace.frontFrictionUse, i) >= threshold, from, to);
  const rear = firstTime(trace, (i) => at(trace.rearFrictionUse, i) >= threshold, from, to);
  let first: AxleSaturation['first'] = 'neither';
  if (front !== undefined && (rear === undefined || front < rear)) first = 'front';
  else if (rear !== undefined && (front === undefined || rear < front)) first = 'rear';
  else if (front !== undefined && rear !== undefined) first = 'both';
  return { front, rear, first };
}

/**
 * Drift of a car meant to stand still: the largest 3D distance of the centre of gravity from its
 * position at `from`, m, and the largest speed, m/s, in the window (spec 11 V12).
 */
export function drift(
  trace: Trace,
  from?: number,
  to?: number,
): { maxDisplacement: number; maxSpeed: number } {
  const [a, b] = range(trace, from, to);
  if (b <= a) return { maxDisplacement: 0, maxSpeed: 0 };
  const x0 = at(trace.x, a);
  const y0 = at(trace.y, a);
  const z0 = at(trace.z, a);
  let maxDisplacement = 0;
  let maxSpeed = 0;
  for (let i = a; i < b; i++) {
    const d = Math.hypot(at(trace.x, i) - x0, at(trace.y, i) - y0, at(trace.z, i) - z0);
    maxDisplacement = Math.max(maxDisplacement, d);
    maxSpeed = Math.max(maxSpeed, at(trace.speed, i));
  }
  return { maxDisplacement, maxSpeed };
}

/**
 * Largest 3D distance between two runs' centres of gravity at the same times, m (spec 11 V11,
 * V13). Compares the samples whose times match within 1 µs; throws if none do.
 */
export function maxTrajectoryDeviation(a: Trace, b: Trace): number {
  let max = 0;
  let matched = 0;
  let j = 0;
  for (let i = 0; i < a.t.length; i++) {
    const t = at(a.t, i);
    while (j < b.t.length && at(b.t, j) < t - 1e-6) j++;
    if (j >= b.t.length) break;
    if (Math.abs(at(b.t, j) - t) > 1e-6) continue;
    matched++;
    const d = Math.hypot(at(a.x, i) - at(b.x, j), at(a.y, i) - at(b.y, j), at(a.z, i) - at(b.z, j));
    max = Math.max(max, d);
  }
  if (matched === 0)
    throw new RangeError('maxTrajectoryDeviation: the traces share no sample time');
  return max;
}

/** Least-squares line y = slope·x + intercept, with the coefficient of determination r². */
export function linearFit(
  x: readonly number[],
  y: readonly number[],
): { slope: number; intercept: number; r2: number } {
  const n = x.length;
  if (n !== y.length || n < 2)
    throw new RangeError('linearFit needs two equal series of 2 or more');
  let sx = 0;
  let sy = 0;
  for (let i = 0; i < n; i++) {
    sx += at(x, i);
    sy += at(y, i);
  }
  const mx = sx / n;
  const my = sy / n;
  let sxx = 0;
  let sxy = 0;
  let syy = 0;
  for (let i = 0; i < n; i++) {
    const dx = at(x, i) - mx;
    const dy = at(y, i) - my;
    sxx += dx * dx;
    sxy += dx * dy;
    syy += dy * dy;
  }
  const slope = sxy / sxx;
  const intercept = my - slope * mx;
  const r2 = syy === 0 ? 1 : (sxy * sxy) / (sxx * syy);
  return { slope, intercept, r2 };
}

/**
 * Understeer gradient K of a constant-radius run, rad/(m/s²): the slope of the road-wheel angle
 * beyond the Ackermann angle, |δ| − atan(L·|r|/V), against the centripetal acceleration |V·r|,
 * fitted over the window (SAE J266 constant-radius method). The Ackermann angle uses the path
 * curvature the car actually follows, |r|/V, not the circle's nominal radius: near the limit the
 * car runs wide of the circle, and the nominal L/R would count that as understeer. Samples below
 * 1 m/s are left out. Positive: understeer.
 */
export function understeerGradient(
  trace: Trace,
  wheelbase: number,
  from?: number,
  to?: number,
): { gradient: number; r2: number } {
  const [a, b] = range(trace, from, to);
  const ay: number[] = [];
  const excess: number[] = [];
  for (let i = a; i < b; i++) {
    const v = at(trace.speed, i);
    if (v < 1) continue;
    const r = Math.abs(at(trace.yawRate, i));
    ay.push(v * r);
    excess.push(Math.abs(at(trace.roadWheelAngle, i)) - Math.atan((wheelbase * r) / v));
  }
  const fit = linearFit(ay, excess);
  return { gradient: fit.slope, r2: fit.r2 };
}
