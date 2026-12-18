/**
 * The coach event detectors (src/coach/events.ts, docs/spec.md, section 8.2) on runs of the real
 * vehicle model, recorded the way the worker records them (src/worker/loop.ts): the quantised
 * input of every step and the 60 Hz snapshots, through `ReplayRecorder`. Not a validation target
 * of spec 11: these tests check that the detectors find, on the model's own skids, what they find
 * on the synthetic traces of src/coach/events.test.ts, and that a replay finds the same events as
 * the live run.
 *
 * The manoeuvres are scripted with the validation harness. Rear-wheel skids use a sharp turn on dry
 * asphalt at 90 km/h with no throttle: the sedan's rear lets go within a second (on packed snow
 * the lift-off rotation of the current model is too small to make a skid).
 */

import { describe, expect, it } from 'vitest';
import { CoachEventDetector, detectEvents, type CoachEvent } from '../../src/coach/events';
import { decodeReplay, quantiseInput, type SnapshotPrecision } from '../../src/coach/replay';
import { createDriverAids } from '../../src/physics/aids/driverAids';
import type { AidSwitches, SurfaceId } from '../../src/physics/types';
import { kmhToMetresPerSecond, radiansToDegrees } from '../../src/physics/units';
import { createVehicle, settleVehicle, stepVehicle, VEHICLE_STEP } from '../../src/physics/vehicle';
import { SEDAN } from '../../src/physics/vehicles/sedan';
import { SCENARIO_FORMAT_VERSION } from '../../src/scenarios/types';
import { encodeInto, isSnapshotStep, ReplayRecorder } from '../../src/worker/recorder';
import { STATE_SLOT_COUNT } from '../../src/worker/stateCodec';
import { AIDS_OFF, AIDS_ON, flatPad, neutralInput, timeline, type Phase } from './harness';

interface Run {
  /** Events found live, step by step, as the run went. */
  live: CoachEvent[];
  /** Events found afterwards from the encoded and decoded record. */
  replay: CoachEvent[];
}

/** Runs a manoeuvre, recording it as the worker does, with a live detector alongside. */
function recordRun(
  surface: SurfaceId,
  speedKmh: number,
  phases: Phase[],
  aids: AidSwitches,
  duration: number,
  precision: SnapshotPrecision = 8,
): Run {
  const world = flatPad(surface);
  const speed = kmhToMetresPerSecond(speedKmh);
  const vehicle = createVehicle(SEDAN, { ...world.start, speed }, createDriverAids(SEDAN));
  settleVehicle(vehicle, world.ground);
  const recorder = new ReplayRecorder(
    {
      scenarioId: 'coach-events-test',
      scenarioFormatVersion: SCENARIO_FORMAT_VERSION,
      physicsStep: VEHICLE_STEP,
      start: {
        road: 'pad',
        station: 0,
        offset: 0,
        relativeHeading: 0,
        speed,
        gear: 3,
        aids,
        driverMayChangeAids: false,
      },
    },
    precision,
  );
  const slots = new Float64Array(STATE_SLOT_COUNT);
  const live = new CoachEventDetector(VEHICLE_STEP);
  recorder.recordSnapshot(encodeInto(vehicle.state, slots));
  live.addSnapshot(vehicle.state);

  const source = timeline(phases, aids);
  source.reset();
  const raw = neutralInput();
  const steps = Math.round(duration / VEHICLE_STEP);
  let state = vehicle.state;
  for (let k = 1; k <= steps; k++) {
    source.sample(state, raw);
    // The worker feeds the quantised input to the physics and records that same value.
    const input = quantiseInput(raw);
    recorder.recordInput(input);
    live.addInput(input);
    state = stepVehicle(vehicle, input, VEHICLE_STEP, world.ground);
    if (isSnapshotStep(state.step) || k === steps) {
      recorder.recordSnapshot(encodeInto(state, slots));
      live.addSnapshot(state);
    }
  }
  const decoded = decodeReplay(recorder.finish('timeLimit', state.time));
  if (!decoded.ok) throw new Error(decoded.error.message);
  return { live: live.events, replay: detectEvents(decoded.record) };
}

const kinds = (list: readonly CoachEvent[]) => list.map((e) => e.kind);
const ofKind = <K extends CoachEvent['kind']>(list: readonly CoachEvent[], kind: K) =>
  list.filter((e): e is Extract<CoachEvent, { kind: K }> => e.kind === kind);

function print(name: string, events: readonly CoachEvent[]): void {
  const text = events
    .map((e) => {
      const detail =
        e.kind === 'skidOnset'
          ? `${e.type}, direction ${e.direction}`
          : e.kind === 'reaction'
            ? `${e.correct ? 'correct' : 'wrong'}, after ${e.reactionTime.toFixed(3)} s`
            : e.kind === 'recovery'
              ? `peak slip ${radiansToDegrees(e.peakBodySlipAngle).toFixed(1)}°`
              : e.kind === 'overcorrection'
                ? `${e.sinceRecovery.toFixed(2)} s after recovery`
                : `${e.reapplies} reapplications`;
      return `  ${e.time.toFixed(3)} s ${e.kind} (${detail})`;
    })
    .join('\n');
  process.stdout.write(`coach events, ${name}:\n${text || '  none'}\n`);
}

/** A sharp left turn at 0.5 s (steer 0.1, about 52° of steering wheel), dry, 90 km/h. */
const TURN: Phase = { at: 0.5, set: { steer: 0.1 }, ramp: 0.15 };

describe('coach events on recorded runs of the model (spec 8.2)', () => {
  it('rear-wheel skid, prompt measured counter-steer: correct reaction, recovery, no overcorrection', () => {
    const run = recordRun(
      'dryAsphalt',
      90,
      [TURN, { at: 1.4, set: { steer: -0.08 } }, { at: 1.8, set: { steer: 0 }, ramp: 0.2 }],
      AIDS_OFF,
      4,
    );
    print('rear skid, measured counter-steer', run.replay);
    expect(kinds(run.replay)).toEqual(['skidOnset', 'reaction', 'recovery']);
    expect(run.replay[0]).toMatchObject({ type: 'rear', direction: 1 });
    expect(ofKind(run.replay, 'reaction')[0]).toMatchObject({ correct: true });
    expect(run.live).toEqual(run.replay);
  });

  it('rear-wheel skid, counter-steer held too long: overcorrection after recovery', () => {
    const run = recordRun(
      'dryAsphalt',
      90,
      [TURN, { at: 1.4, set: { steer: -0.12 } }, { at: 2.1, set: { steer: 0 }, ramp: 0.2 }],
      AIDS_OFF,
      4,
    );
    print('rear skid, counter-steer held too long', run.replay);
    const over = ofKind(run.replay, 'overcorrection');
    expect(over).toHaveLength(1);
    expect(over[0]?.sinceRecovery).toBeGreaterThan(0);
    expect(over[0]?.sinceRecovery).toBeLessThanOrEqual(3);
    expect(ofKind(run.replay, 'skidOnset').map((e) => e.direction)).toEqual([1, -1]);
    expect(run.live).toEqual(run.replay);
  });

  it('rear-wheel skid, late and over-large counter-steer: fishtail to the other side', () => {
    const run = recordRun(
      'dryAsphalt',
      90,
      [
        { ...TURN, set: { steer: 0.12 } },
        { at: 1.4, set: { steer: -0.25 }, ramp: 0.15 },
        { at: 2.2, set: { steer: 0 }, ramp: 0.3 },
      ],
      AIDS_OFF,
      3,
    );
    print('rear skid, late over-large counter-steer', run.replay);
    const reaction = ofKind(run.replay, 'reaction')[0];
    expect(reaction?.correct).toBe(true);
    expect(reaction?.reactionTime).toBeGreaterThan(0.15);
    const over = ofKind(run.replay, 'overcorrection');
    expect(over).toHaveLength(1);
    expect(over[0]).toMatchObject({ previousSkid: 0, skid: 1 });
    expect(run.live).toEqual(run.replay);
  });

  it('rear-wheel skid, steering further into the turn: wrong reaction', () => {
    const run = recordRun('dryAsphalt', 90, [TURN, { at: 1.4, set: { steer: 0.2 } }], AIDS_OFF, 2);
    print('rear skid, more steering', run.replay);
    expect(ofKind(run.replay, 'reaction')[0]).toMatchObject({ correct: false });
    expect(run.live).toEqual(run.replay);
  });

  /** Packed snow, 50 km/h, ABS off: full brakes at 0.5 s, steering 0.2 at 1 s; locked fronts plough. */
  const LOCKED_TURN: Phase[] = [
    { at: 0.5, set: { brake: 1 } },
    { at: 1.0, set: { steer: 0.2 } },
  ];

  it('front-wheel skid on locked wheels, brake released: correct reaction and recovery', () => {
    const run = recordRun(
      'packedSnow',
      50,
      [...LOCKED_TURN, { at: 1.8, set: { brake: 0 } }],
      AIDS_OFF,
      3,
    );
    print('front skid, brake released', run.replay);
    expect(kinds(run.replay)).toEqual(['skidOnset', 'reaction', 'recovery']);
    expect(run.replay[0]).toMatchObject({ type: 'front', direction: 1 });
    expect(ofKind(run.replay, 'reaction')[0]?.changes).toEqual([{ channel: 'brake', delta: -1 }]);
    expect(ofKind(run.replay, 'reaction')[0]?.correct).toBe(true);
    expect(run.live).toEqual(run.replay);
  });

  it('front-wheel skid on locked wheels on dry asphalt (friction use fallen past the peak)', () => {
    const run = recordRun(
      'dryAsphalt',
      50,
      [...LOCKED_TURN, { at: 1.6, set: { brake: 0, steer: 0.03 }, ramp: 0.2 }],
      AIDS_OFF,
      3,
    );
    print('front skid on dry asphalt, brake released', run.replay);
    expect(kinds(run.replay)).toEqual(['skidOnset', 'reaction', 'recovery']);
    expect(run.replay[0]).toMatchObject({ type: 'front', direction: 1 });
    expect(ofKind(run.replay, 'reaction')[0]).toMatchObject({ first: true, correct: true });
    expect(run.live).toEqual(run.replay);
  });

  it('front-wheel skid, more lock then unwinding: wrong first move, then the first correct one', () => {
    const run = recordRun(
      'packedSnow',
      50,
      [...LOCKED_TURN, { at: 1.5, set: { steer: 0.4 } }, { at: 2, set: { steer: 0.1 } }],
      AIDS_OFF,
      3,
    );
    print('front skid, more lock then unwinding', run.replay);
    const reactions = ofKind(run.replay, 'reaction');
    expect(reactions.map((r) => [r.first, r.correct])).toEqual([
      [true, false],
      [false, true],
    ]);
    expect(reactions[1]?.time).toBeCloseTo(2.001, 6);
    expect(run.live).toEqual(run.replay);
  });

  it('front-wheel skid on locked wheels, more lock added: wrong reaction, no recovery', () => {
    const run = recordRun(
      'packedSnow',
      50,
      [...LOCKED_TURN, { at: 1.8, set: { steer: 0.4 } }],
      AIDS_OFF,
      3,
    );
    print('front skid, more lock', run.replay);
    expect(kinds(run.replay)).toEqual(['skidOnset', 'reaction']);
    expect(ofKind(run.replay, 'reaction')[0]?.correct).toBe(false);
    expect(run.live).toEqual(run.replay);
  });

  /** Full brakes at 0.3 s, released and reapplied three times, 0.3 s off, 0.4 s on. */
  const PUMPING: Phase[] = [
    { at: 0.3, set: { brake: 1 } },
    { at: 0.8, set: { brake: 0 } },
    { at: 1.1, set: { brake: 1 } },
    { at: 1.5, set: { brake: 0 } },
    { at: 1.8, set: { brake: 1 } },
    { at: 2.2, set: { brake: 0 } },
    { at: 2.5, set: { brake: 1 } },
  ];

  it('pumping the brake with ABS on: pumping', () => {
    const run = recordRun('packedSnow', 60, PUMPING, AIDS_ON, 4);
    print('pumping, ABS on', run.replay);
    expect(kinds(run.replay)).toEqual(['pumping']);
    // The second reapplication, at 1.8 s.
    expect(run.replay[0]?.time).toBeCloseTo(1.8, 2);
    expect(run.live).toEqual(run.replay);
  });

  it('pumping the brake with ABS off: no event (the technique without ABS)', () => {
    const run = recordRun('packedSnow', 60, PUMPING, AIDS_OFF, 4);
    print('pumping, ABS off', run.replay);
    expect(run.replay).toEqual([]);
    expect(run.live).toEqual(run.replay);
  });

  it('press and hold with ABS on: no event', () => {
    const run = recordRun('packedSnow', 60, [{ at: 0.3, set: { brake: 1 } }], AIDS_ON, 6);
    print('press and hold, ABS on', run.replay);
    expect(run.replay).toEqual([]);
  });

  it('finds the same events from a single-precision record', () => {
    const phases = [TURN, { at: 1.4, set: { steer: -0.12 } }, { at: 2.1, set: { steer: 0 } }];
    const exact = recordRun('dryAsphalt', 90, phases, AIDS_OFF, 4, 8);
    const single = recordRun('dryAsphalt', 90, phases, AIDS_OFF, 4, 4);
    const outline = (list: readonly CoachEvent[]) => list.map((e) => [e.kind, e.step]);
    expect(outline(single.replay)).toEqual(outline(exact.replay));
  });
});
