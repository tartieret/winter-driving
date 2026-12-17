import { describe, expect, it } from 'vitest';
import { decodeReplay } from '../coach/replay';
import { createVehicleState } from '../physics/vehicle';
import type { DriverInput } from '../physics/types';
import { tinyScenario } from '../scenarios/examples/tiny';
import { isFiniteState, isSnapshotStep, ReplayRecorder, snapshotCount } from './recorder';
import { encodeVehicleState, STATE_SLOT_COUNT } from './stateCodec';

const input = (steer: number): DriverInput => ({
  steer,
  throttle: 0.25,
  brake: 0,
  handbrake: false,
  aids: { abs: true, tcs: true, esc: true },
});

const slotsAt = (step: number): Float64Array => {
  const state = createVehicleState();
  state.step = step;
  state.time = step * 0.001;
  state.speed = step * 0.01;
  return new Float64Array(encodeVehicleState(state));
};

describe('snapshot steps', () => {
  it('puts exactly 60 snapshots on each second of 1 ms steps, plus step 0', () => {
    const steps = [];
    for (let k = 0; k <= 1000; k++) if (isSnapshotStep(k)) steps.push(k);
    expect(steps.length).toBe(61);
    expect(steps.slice(0, 5)).toEqual([0, 17, 34, 50, 67]);
    expect(steps[steps.length - 1]).toBe(1000);
    // Gaps of 16 or 17 ms: 60 Hz of simulation time.
    for (let i = 1; i < steps.length; i++) {
      expect((steps[i] as number) - (steps[i - 1] as number)).toBeGreaterThanOrEqual(16);
      expect((steps[i] as number) - (steps[i - 1] as number)).toBeLessThanOrEqual(17);
    }
  });

  it('counts the start, the grid and a last state off the grid', () => {
    expect(snapshotCount(0)).toBe(1);
    expect(snapshotCount(1000)).toBe(61);
    expect(snapshotCount(1001)).toBe(62);
    expect(snapshotCount(10_000)).toBe(601);
  });
});

describe('isFiniteState', () => {
  it('refuses NaN and infinities', () => {
    const slots = new Float64Array(STATE_SLOT_COUNT);
    expect(isFiniteState(slots)).toBe(true);
    slots[40] = Number.NaN;
    expect(isFiniteState(slots)).toBe(false);
    slots[40] = Number.POSITIVE_INFINITY;
    expect(isFiniteState(slots)).toBe(false);
  });
});

describe('ReplayRecorder', () => {
  const header = {
    scenarioId: tinyScenario.id,
    scenarioFormatVersion: tinyScenario.formatVersion,
    physicsStep: 0.001,
    start: tinyScenario.start,
  };

  for (const precision of [4, 8] as const) {
    it(`encodes a record the decoder reads back (precision ${precision}, over a chunk)`, () => {
      const recorder = new ReplayRecorder(header, precision);
      recorder.recordSnapshot(slotsAt(0));
      const steps = 20_001; // more snapshots than one storage chunk holds
      for (let k = 1; k <= steps; k++) {
        recorder.recordInput(input(k < 5000 ? 0 : 0.5));
        if (isSnapshotStep(k) || k === steps) recorder.recordSnapshot(slotsAt(k));
      }
      recorder.recordEvent({ kind: 'skidOnset', time: 3.2, value: 1 });
      const result = decodeReplay(recorder.finish('timeLimit', steps * 0.001));
      if (!result.ok) throw new Error(result.error.message);
      const record = result.record;
      expect(record.snapshots.length).toBe(snapshotCount(steps));
      expect(record.snapshots.map((s) => s.step)).toEqual(
        [...Array(steps + 1).keys()].filter((k) => isSnapshotStep(k) || k === steps),
      );
      expect(record.inputs.map((r) => r.stepCount)).toEqual([4999, steps - 4999]);
      expect(record.end).toEqual({ reason: 'timeLimit', time: steps * 0.001, step: steps });
      expect(record.events).toEqual([{ kind: 'skidOnset', time: 3.2, value: 1 }]);
      const last = record.snapshots[record.snapshots.length - 1];
      expect(last?.speed).toBeCloseTo(steps * 0.01, precision === 8 ? 12 : 2);
    });
  }

  it('refuses a snapshot out of order or ahead of its input', () => {
    const recorder = new ReplayRecorder(header);
    recorder.recordSnapshot(slotsAt(0));
    expect(() => recorder.recordSnapshot(slotsAt(0))).toThrow(RangeError);
    expect(() => recorder.recordSnapshot(slotsAt(1))).toThrow(RangeError);
    recorder.recordInput(input(0));
    expect(() => recorder.recordSnapshot(slotsAt(1))).not.toThrow();
  });
});
