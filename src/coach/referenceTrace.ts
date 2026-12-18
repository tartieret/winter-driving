/**
 * Reference input traces of the drills (docs/spec.md, section 8.3; issue #51): the steering and
 * pedals of a run driven with the drill's technique, stored with the drill
 * (src/scenarios/referenceTraces/) and drawn dashed under the driver's own inputs in the replay's
 * telemetry strip (src/ui/telemetry.ts).
 *
 * A trace is made from the input record of a run (`ReplayRecord.inputs`, one quantised input per
 * physics step) by keeping only the points where the inputs change course: the samples, joined by
 * straight lines, stay within `tolerance` of every recorded step on every channel (a
 * Ramer-Douglas-Peucker simplification on steering, throttle and brake together). A held pedal is
 * two samples, a ramp is two or three, a step change is two samples one physics step apart, so a
 * 30 s run is a few hundred samples instead of 30 000 steps.
 *
 * `referenceInputAt` reads a trace back at any time, joining the samples by straight lines as the
 * strip draws them, so a trace can be driven again through the model (tests/validation).
 *
 * Pure: no DOM, no clock.
 */

import type { ReplayRecord } from './replay';
import type { ReferenceInputSample, ReferenceInputTrace } from './telemetry';

/**
 * Largest gap, on any channel, between a trace and the inputs it was made from (normalised units:
 * steering -1..1, pedals 0..1). Small enough that the trace, driven again, scores as the run did
 * (tests/validation/referenceTraces.test.ts); the strip cannot show a difference this small.
 */
export const REFERENCE_TRACE_TOLERANCE = 0.002;

/** Decimal places a sample keeps: time to the physics step (1 ms), inputs to 1e-4. */
const TIME_DECIMALS = 3;
const VALUE_DECIMALS = 4;

const round = (x: number, decimals: number): number => {
  const f = 10 ** decimals;
  const r = Math.round(x * f) / f;
  return r === 0 ? 0 : r; // no -0 in the stored data
};

/**
 * The reference samples of a recorded run: one point per physics step (the input of step k applies
 * from run time (k - 1)·step), simplified to within `tolerance` on every channel.
 */
export function referenceSamplesFromRecord(
  record: Pick<ReplayRecord, 'header' | 'inputs'>,
  tolerance = REFERENCE_TRACE_TOLERANCE,
): ReferenceInputSample[] {
  const step = record.header.physicsStep;
  let count = 0;
  for (const run of record.inputs) count += run.stepCount;
  if (count === 0) return [];
  const steer = new Float64Array(count);
  const throttle = new Float64Array(count);
  const brake = new Float64Array(count);
  let k = 0;
  for (const run of record.inputs) {
    for (let i = 0; i < run.stepCount; i++, k++) {
      steer[k] = run.input.steer;
      throttle[k] = run.input.throttle;
      brake[k] = run.input.brake;
    }
  }
  const keep = simplify([steer, throttle, brake], tolerance);
  const samples: ReferenceInputSample[] = [];
  for (let i = 0; i < count; i++) {
    if (keep[i] !== 1) continue;
    samples.push({
      time: round(i * step, TIME_DECIMALS),
      steer: round(steer[i] as number, VALUE_DECIMALS),
      throttle: round(throttle[i] as number, VALUE_DECIMALS),
      brake: round(brake[i] as number, VALUE_DECIMALS),
    });
  }
  return samples;
}

/**
 * Which points to keep (1) so that the polyline through them stays within `tolerance` of every
 * point on every channel. The points are evenly spaced; the first and last are always kept.
 * Iterative, so a long run cannot overflow the stack.
 */
function simplify(channels: readonly Float64Array[], tolerance: number): Uint8Array {
  const n = channels[0]?.length ?? 0;
  const keep = new Uint8Array(n);
  if (n === 0) return keep;
  keep[0] = 1;
  keep[n - 1] = 1;
  const stack: [number, number][] = [[0, n - 1]];
  while (stack.length > 0) {
    const [a, b] = stack.pop() as [number, number];
    if (b - a < 2) continue;
    let worst = -1;
    let at = -1;
    for (let i = a + 1; i < b; i++) {
      const u = (i - a) / (b - a);
      for (const c of channels) {
        const ca = c[a] as number;
        const gap = Math.abs((c[i] as number) - (ca + ((c[b] as number) - ca) * u));
        if (gap > worst) {
          worst = gap;
          at = i;
        }
      }
    }
    if (worst > tolerance) {
      keep[at] = 1;
      stack.push([a, at], [at, b]);
    }
  }
  return keep;
}

/**
 * The trace's inputs at run time `time`, s, joined by straight lines between samples as the strip
 * draws them; the first sample's before the trace and the last one's after it. Writes into `out`.
 */
export function referenceInputAt(
  trace: Readonly<ReferenceInputTrace>,
  time: number,
  out: { steer: number; throttle: number; brake: number },
  hint = 0,
): number {
  const s = trace.samples;
  const first = s[0];
  if (first === undefined) {
    out.steer = 0;
    out.throttle = 0;
    out.brake = 0;
    return 0;
  }
  let i = Math.min(Math.max(0, hint), s.length - 1);
  if ((s[i] as ReferenceInputSample).time > time) i = 0;
  while (i + 1 < s.length && (s[i + 1] as ReferenceInputSample).time <= time) i++;
  const a = s[i] as ReferenceInputSample;
  const b = s[i + 1];
  if (b === undefined || time <= a.time) {
    out.steer = a.steer;
    out.throttle = a.throttle;
    out.brake = a.brake;
    return i;
  }
  const u = (time - a.time) / (b.time - a.time);
  out.steer = a.steer + (b.steer - a.steer) * u;
  out.throttle = a.throttle + (b.throttle - a.throttle) * u;
  out.brake = a.brake + (b.brake - a.brake) * u;
  return i;
}

/**
 * Why `value` is not a valid reference trace, or null when it is: a note, and at least two samples
 * in strictly increasing time from 0, each with finite steering in -1..1 and pedals in 0..1.
 */
export function referenceTraceError(value: unknown): string | null {
  if (typeof value !== 'object' || value === null) return 'not an object';
  const { note, samples } = value as Partial<ReferenceInputTrace>;
  if (typeof note !== 'string' || note.trim() === '') return 'no note';
  if (!Array.isArray(samples) || samples.length < 2) return 'fewer than two samples';
  let last = -Infinity;
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i] as Partial<ReferenceInputSample> | null;
    const { time, steer, throttle, brake } = s ?? {};
    const finite = [time, steer, throttle, brake].every(
      (v) => typeof v === 'number' && Number.isFinite(v),
    );
    if (!finite) return `sample ${i}: not four finite numbers`;
    if (i === 0 && time !== 0) return 'the first sample is not at 0 s';
    if ((time as number) <= last) return `sample ${i}: time not increasing`;
    if (Math.abs(steer as number) > 1) return `sample ${i}: steering out of -1..1`;
    for (const p of [throttle, brake] as number[]) {
      if (p < 0 || p > 1) return `sample ${i}: pedal out of 0..1`;
    }
    last = time as number;
  }
  return null;
}
