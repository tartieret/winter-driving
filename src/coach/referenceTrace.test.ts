import { describe, expect, it } from 'vitest';
import type { DriverInput } from '../physics/types';
import {
  REFERENCE_TRACE_TOLERANCE,
  referenceInputAt,
  referenceSamplesFromRecord,
  referenceTraceError,
} from './referenceTrace';
import type { InputRun, ReplayRecord } from './replay';
import type { ReferenceInputTrace } from './telemetry';

const AIDS = { abs: true, tcs: true, esc: true };
const input = (steer: number, throttle: number, brake: number): DriverInput => ({
  steer,
  throttle,
  brake,
  handbrake: false,
  aids: AIDS,
});

/** A record of `runs` at a 1 ms step (only what the trace reads). */
const recordOf = (runs: InputRun[]): Pick<ReplayRecord, 'header' | 'inputs'> => ({
  header: { physicsStep: 0.001 } as ReplayRecord['header'],
  inputs: runs,
});

/** One run per step for `steps` steps of `f(t)`. */
const stepsOf = (steps: number, f: (t: number) => DriverInput): InputRun[] =>
  Array.from({ length: steps }, (_, k) => ({ stepCount: 1, input: f(k * 0.001) }));

describe('reference trace from a run (issue #51)', () => {
  it('keeps a step change as two samples one step apart, and a held input as its ends', () => {
    const samples = referenceSamplesFromRecord(
      recordOf([
        { stepCount: 2000, input: input(0, 0.12, 0) },
        { stepCount: 3000, input: input(0, 0, 1) },
      ]),
    );
    expect(samples).toEqual([
      { time: 0, steer: 0, throttle: 0.12, brake: 0 },
      { time: 1.999, steer: 0, throttle: 0.12, brake: 0 },
      { time: 2, steer: 0, throttle: 0, brake: 1 },
      { time: 4.999, steer: 0, throttle: 0, brake: 1 },
    ]);
  });

  it('stays within the tolerance of every step, with far fewer samples', () => {
    const f = (t: number) => input(0.3 * Math.sin(2 * t), Math.min(1, t / 3), t > 4 ? 0.5 : 0);
    const runs = stepsOf(6000, f);
    const trace: ReferenceInputTrace = {
      note: 'test',
      samples: referenceSamplesFromRecord(recordOf(runs)),
    };
    expect(trace.samples.length).toBeLessThan(200);
    const out = { steer: 0, throttle: 0, brake: 0 };
    let hint = 0;
    let worst = 0;
    runs.forEach((run, k) => {
      hint = referenceInputAt(trace, k * 0.001, out, hint);
      worst = Math.max(
        worst,
        Math.abs(out.steer - run.input.steer),
        Math.abs(out.throttle - run.input.throttle),
        Math.abs(out.brake - run.input.brake),
      );
    });
    // The tolerance, plus the stored rounding (1e-4).
    expect(worst).toBeLessThanOrEqual(REFERENCE_TRACE_TOLERANCE + 1e-4);
    expect(referenceTraceError(trace)).toBeNull();
  });

  it('returns no samples for a record without inputs', () => {
    expect(referenceSamplesFromRecord(recordOf([]))).toEqual([]);
  });
});

describe('reading a reference trace back', () => {
  const trace: ReferenceInputTrace = {
    note: 'test',
    samples: [
      { time: 0, steer: 0, throttle: 0, brake: 0 },
      { time: 1, steer: 1, throttle: 0.5, brake: 0 },
      { time: 2, steer: -1, throttle: 0, brake: 1 },
    ],
  };
  const at = (t: number, hint = 0) => {
    const out = { steer: NaN, throttle: NaN, brake: NaN };
    referenceInputAt(trace, t, out, hint);
    return out;
  };

  it('joins the samples by straight lines, as the strip draws them', () => {
    expect(at(0.5)).toEqual({ steer: 0.5, throttle: 0.25, brake: 0 });
    expect(at(1.5)).toEqual({ steer: 0, throttle: 0.25, brake: 0.5 });
    expect(at(1)).toEqual({ steer: 1, throttle: 0.5, brake: 0 });
  });

  it('holds the first sample before the trace and the last after it, whatever the hint', () => {
    expect(at(-1)).toEqual({ steer: 0, throttle: 0, brake: 0 });
    expect(at(5)).toEqual({ steer: -1, throttle: 0, brake: 1 });
    expect(at(0.5, 2)).toEqual({ steer: 0.5, throttle: 0.25, brake: 0 });
    const out = { steer: 1, throttle: 1, brake: 1 };
    referenceInputAt({ note: 'empty', samples: [] }, 1, out);
    expect(out).toEqual({ steer: 0, throttle: 0, brake: 0 });
  });
});

describe('checking a reference trace', () => {
  const ok = {
    note: 'n',
    samples: [
      { time: 0, steer: 0, throttle: 0, brake: 0 },
      { time: 1, steer: 0, throttle: 0, brake: 0 },
    ],
  };
  const withSample = (i: number, change: object) => ({
    ...ok,
    samples: ok.samples.map((s, k) => (k === i ? { ...s, ...change } : s)),
  });

  it('accepts a valid trace and names what is wrong with an invalid one', () => {
    expect(referenceTraceError(ok)).toBeNull();
    expect(referenceTraceError(null)).toMatch(/object/);
    expect(referenceTraceError({ ...ok, note: ' ' })).toMatch(/note/);
    expect(referenceTraceError({ ...ok, samples: ok.samples.slice(1) })).toMatch(/two/);
    expect(referenceTraceError(withSample(0, { time: 0.5 }))).toMatch(/0 s/);
    expect(referenceTraceError(withSample(1, { time: 0 }))).toMatch(/increasing/);
    expect(referenceTraceError(withSample(1, { steer: 1.5 }))).toMatch(/steering/);
    expect(referenceTraceError(withSample(1, { brake: -0.1 }))).toMatch(/pedal/);
    expect(referenceTraceError(withSample(1, { throttle: NaN }))).toMatch(/finite/);
  });
});
