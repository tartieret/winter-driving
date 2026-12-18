/**
 * Reference input traces (issue #51; src/coach/referenceTrace.ts): written from the runs of the
 * drill tests' correct-technique drivers, and driven again through the model.
 *
 * The drill tests (tests/validation/*Drill*.test.ts) each hold a `reference trace` test that runs
 * only with `WRITE_REFERENCE_TRACES=1` (scripts/generate-reference-traces.sh): it drives the drill
 * with the test's own correct-technique driver, at the production step, and writes the run's
 * inputs, simplified, to src/scenarios/referenceTraces/<drill>.<part>.json.
 *
 * TEST CODE, NEVER SHIPPED.
 */

import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { referenceInputAt, referenceSamplesFromRecord } from '../../../src/coach/referenceTrace';
import type { ReplayRecord } from '../../../src/coach/replay';
import type { ReferenceInputTrace } from '../../../src/coach/telemetry';
import type { AidSwitches, DriverInput } from '../../../src/physics/types';
import type { InputSource } from './inputs';

/** Whether this run of the tests writes the reference traces (`WRITE_REFERENCE_TRACES=1`). */
export const WRITE_REFERENCE_TRACES = process.env.WRITE_REFERENCE_TRACES === '1';

/**
 * Who recorded the traces and how: the note stored with each (owner review; issue #51). Not a
 * person: a scripted driver of the test suite, on synthetic analog input (continuous steering and
 * pedals, as a gamepad or wheel gives, not keyboard ramps).
 */
export const REFERENCE_TRACE_NOTE =
  'Scripted correct-technique driver of the validation tests (not a person), synthetic analog ' +
  'input, run through the vehicle model at the 1 ms production step; to be re-recorded by a ' +
  'skid-course driver in the beta (#57).';

/** The file a drill part's trace is stored in. */
export function referenceTracePath(drillId: string, partId: string): string {
  return fileURLToPath(
    new URL(`../../../src/scenarios/referenceTraces/${drillId}.${partId}.json`, import.meta.url),
  );
}

/** The reference trace of a recorded run. */
export function referenceTraceOf(
  record: Pick<ReplayRecord, 'header' | 'inputs'>,
): ReferenceInputTrace {
  return { note: REFERENCE_TRACE_NOTE, samples: referenceSamplesFromRecord(record) };
}

/** Writes the reference trace of `record` for part `partId` of drill `drillId`; returns its size. */
export function writeReferenceTrace(drillId: string, partId: string, record: ReplayRecord): number {
  const trace = referenceTraceOf(record);
  // One sample per line: small diffs when a trace is recorded again.
  const lines = trace.samples.map((s) => `    ${JSON.stringify(s)}`);
  const text = `{\n  "note": ${JSON.stringify(trace.note)},\n  "samples": [\n${lines.join(',\n')}\n  ]\n}\n`;
  writeFileSync(referenceTracePath(drillId, partId), text);
  process.stdout.write(
    `reference trace ${drillId}.${partId}: ${trace.samples.length} samples, ${text.length} bytes\n`,
  );
  return text.length;
}

/**
 * A driver that plays `trace` back (open loop: the inputs as a function of run time only), with
 * the part's aid switches and no handbrake.
 */
export function referenceTraceInput(
  trace: Readonly<ReferenceInputTrace>,
  aids: Readonly<AidSwitches>,
): InputSource {
  let hint = 0;
  return {
    reset() {
      hint = 0;
    },
    sample(state, out: DriverInput) {
      hint = referenceInputAt(trace, state.time, out, hint);
      out.handbrake = false;
      Object.assign(out.aids, aids);
    },
  };
}

/**
 * Fastest steering movement of a reference driver, steering units (-1..1) per second. With the
 * sedan's 15:1 ratio and 35 deg of road-wheel lock (src/physics/vehicles/sedan.ts), 2/s is about
 * 1050 deg/s at the steering wheel: a fast, practised hand-over-hand movement (centre to full lock
 * in 0.5 s, lock to lock in 1 s), well under one full steering range in 0.3 s. A scripted driver
 * that changes control law can otherwise move the wheel tens of degrees in one 1 ms step, which no
 * hands do and which the strip would show as part of the technique (PR #144 review).
 */
export const REFERENCE_STEER_RATE = 2;

/**
 * `source` with its steering moved toward the value it asks for at most `rate` per second (the
 * pedals and aids unchanged): a person's hands on the wheel.
 */
export function steerRateLimited(source: InputSource, rate = REFERENCE_STEER_RATE): InputSource {
  let steer = 0;
  let time = 0;
  return {
    reset() {
      steer = 0;
      time = 0;
      source.reset();
    },
    sample(state, out: DriverInput) {
      source.sample(state, out);
      const max = rate * Math.max(0, state.time - time);
      steer += Math.max(-max, Math.min(max, out.steer - steer));
      out.steer = steer;
      time = state.time;
    },
  };
}
