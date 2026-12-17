/**
 * Time series of a validation run: one column per channel, one row per recorded step. SI units;
 * angles in rad; vehicle-frame quantities follow ISO 8855 (x forward, y left, z up).
 *
 * The metrics (./metrics) read traces only, so they can be tested on synthetic data.
 */

import type { DriverInput, VehicleState } from '../../../src/physics/types';

/** Tolerance on run times, s: far below a step, far above the rounding of summed 1 ms steps. */
export const TIME_TOLERANCE = 1e-9;

/** A per-sample reading of an extra channel (`RunOptions.probes`). */
export type Probe = (state: Readonly<VehicleState>, input: Readonly<DriverInput>) => number;

export interface Trace {
  /** Run time, s. */
  t: number[];
  /** Centre of gravity, m, world frame (Y up). */
  x: number[];
  y: number[];
  z: number[];
  /** Heading ψ, rad, wrapped to (-π, π] (`VehicleState.heading`). */
  heading: number[];
  /** Speed of the centre of gravity, m/s. */
  speed: number[];
  /** Velocity, m/s, vehicle frame x and y. */
  vLong: number[];
  vLat: number[];
  /** Kinematic acceleration, m/s², vehicle frame x and y (`VehicleState.acceleration`). */
  aLong: number[];
  aLat: number[];
  /** Yaw rate, rad/s, + left. */
  yawRate: number[];
  /** Body slip angle β, rad, + velocity to the left of the heading. */
  bodySlip: number[];
  /** Load-weighted friction use per axle, 0..1. */
  frontFrictionUse: number[];
  rearFrictionUse: number[];
  /** Front road-wheel angle of the step that ended at this sample, rad, + left (0 at t = 0). */
  roadWheelAngle: number[];
  /**
   * The driver's input held from this sample's time over the next step (at the last sample, what
   * the input source gave for a step that was not taken).
   */
  steer: number[];
  throttle: number[];
  brake: number[];
  /** Extra channels by name (`RunOptions.probes`). */
  extra: Record<string, number[]>;
}

type Column = Exclude<keyof Trace, 'extra'>;

export const TRACE_COLUMNS: readonly Column[] = [
  't',
  'x',
  'y',
  'z',
  'heading',
  'speed',
  'vLong',
  'vLat',
  'aLong',
  'aLat',
  'yawRate',
  'bodySlip',
  'frontFrictionUse',
  'rearFrictionUse',
  'roadWheelAngle',
  'steer',
  'throttle',
  'brake',
];

/** An empty trace with the given extra channels. */
export function createTrace(extra: readonly string[] = []): Trace {
  const trace = { extra: {} } as Trace;
  for (const c of TRACE_COLUMNS) trace[c] = [];
  for (const name of extra) trace.extra[name] = [];
  return trace;
}

/** A trace from columns (missing standard columns are filled with zeros), for synthetic tests. */
export function traceFrom(columns: Partial<Omit<Trace, 'extra'>> & { t: number[] }): Trace {
  const trace = createTrace();
  const n = columns.t.length;
  for (const c of TRACE_COLUMNS) {
    const given = columns[c];
    if (given && given.length !== n) {
      throw new RangeError(`traceFrom: column ${c} has ${given.length} samples, t has ${n}`);
    }
    trace[c] = given ? [...given] : new Array<number>(n).fill(0);
  }
  return trace;
}

/** Appends one sample. */
export function recordSample(
  trace: Trace,
  state: Readonly<VehicleState>,
  input: Readonly<DriverInput>,
  probes: Readonly<Record<string, Probe>> = {},
): void {
  trace.t.push(state.time);
  trace.x.push(state.position.x);
  trace.y.push(state.position.y);
  trace.z.push(state.position.z);
  trace.heading.push(state.heading);
  trace.speed.push(state.speed);
  trace.vLong.push(state.velocity.x);
  trace.vLat.push(state.velocity.y);
  trace.aLong.push(state.acceleration.x);
  trace.aLat.push(state.acceleration.y);
  trace.yawRate.push(state.angularVelocity.z);
  trace.bodySlip.push(state.bodySlipAngle);
  trace.frontFrictionUse.push(state.frontFrictionUse);
  trace.rearFrictionUse.push(state.rearFrictionUse);
  trace.roadWheelAngle.push(state.roadWheelAngle);
  trace.steer.push(input.steer);
  trace.throttle.push(input.throttle);
  trace.brake.push(input.brake);
  for (const [name, probe] of Object.entries(probes)) {
    (trace.extra[name] as number[]).push(probe(state, input));
  }
}

/** Number of samples. */
export function traceLength(trace: Trace): number {
  return trace.t.length;
}

/** Index of the first sample at or after time `t`, s, within `TIME_TOLERANCE` (the length if none). */
export function indexAt(trace: Trace, t: number): number {
  const times = trace.t;
  let lo = 0;
  let hi = times.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if ((times[mid] as number) < t - TIME_TOLERANCE) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Index range [a, b) of the samples in the time window [from, to], s, inclusive. */
export function indexRange(trace: Trace, from = -Infinity, to = Infinity): [number, number] {
  const a = from === -Infinity ? 0 : indexAt(trace, from);
  let b = to === Infinity ? trace.t.length : indexAt(trace, to);
  if (b < trace.t.length && Math.abs((trace.t[b] as number) - to) <= TIME_TOLERANCE) b++;
  return [a, b];
}

/** The samples from time `from` to `to`, s, inclusive, as a new trace. */
export function sliceTrace(trace: Trace, from = -Infinity, to = Infinity): Trace {
  const [a, b] = indexRange(trace, from, to);
  const out = createTrace(Object.keys(trace.extra));
  for (const c of TRACE_COLUMNS) out[c] = trace[c].slice(a, b);
  for (const [name, values] of Object.entries(trace.extra)) out.extra[name] = values.slice(a, b);
  return out;
}

/**
 * Text table of selected channels every `every` s, for printing a run (process.stdout.write:
 * Vitest hides console output from passing tests).
 */
export function formatTrace(trace: Trace, channels: readonly Column[], every = 0.5): string {
  const lines = [channels.join('\t')];
  let next = trace.t[0] ?? 0;
  for (let i = 0; i < trace.t.length; i++) {
    const t = trace.t[i] as number;
    if (t + TIME_TOLERANCE < next && i !== trace.t.length - 1) continue;
    next = t + every;
    lines.push(channels.map((c) => (trace[c][i] as number).toFixed(3)).join('\t'));
  }
  return lines.join('\n') + '\n';
}
