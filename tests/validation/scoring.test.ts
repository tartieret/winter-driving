/**
 * The run score (src/coach/score.ts, docs/spec.md, section 8.4, W12) on runs of the real vehicle
 * model, recorded the way the worker records them (quantised input every step, 60 Hz snapshots,
 * through `ReplayRecorder`), then decoded and scored from the record alone. Not a validation
 * target of spec 11: these tests check that the score ranks the model's own runs as the official
 * technique asks (ICBC Learn to Drive Smart: ease off, look and steer where you want to go; press
 * and hold with ABS, do not pump), and that correct technique outranks survival (issue #46).
 *
 * The manoeuvres are those of coachEvents.test.ts: a rear-wheel skid from a sharp turn on dry
 * asphalt at 90 km/h with no throttle, and an ABS stop on packed snow from 60 km/h.
 */

import { describe, expect, it } from 'vitest';
import { decodeReplay, quantiseInput, type ReplayRecord } from '../../src/coach/replay';
import { scoreRun, type ScoreBreakdown } from '../../src/coach/score';
import { createDriverAids } from '../../src/physics/aids/driverAids';
import type { AidSwitches, SurfaceId } from '../../src/physics/types';
import { kmhToMetresPerSecond } from '../../src/physics/units';
import { createVehicle, settleVehicle, stepVehicle, VEHICLE_STEP } from '../../src/physics/vehicle';
import { SEDAN } from '../../src/physics/vehicles/sedan';
import { tinyScenario } from '../../src/scenarios/examples/tiny';
import {
  SCENARIO_FORMAT_VERSION,
  type Scenario,
  type TechniqueCheckId,
} from '../../src/scenarios/types';
import { encodeInto, isSnapshotStep, ReplayRecorder } from '../../src/worker/recorder';
import { STATE_SLOT_COUNT } from '../../src/worker/stateCodec';
import { AIDS_OFF, AIDS_ON, flatPad, neutralInput, timeline, type Phase } from './harness';

/** Runs a manoeuvre on a flat pad, records it as the worker does, and decodes the record. */
function recordRun(
  surface: SurfaceId,
  speedKmh: number,
  phases: Phase[],
  aids: AidSwitches,
  duration: number,
): ReplayRecord {
  const world = flatPad(surface);
  const speed = kmhToMetresPerSecond(speedKmh);
  const vehicle = createVehicle(SEDAN, { ...world.start, speed }, createDriverAids(SEDAN));
  settleVehicle(vehicle, world.ground);
  const recorder = new ReplayRecorder({
    scenarioId: 'scoring-test',
    scenarioFormatVersion: SCENARIO_FORMAT_VERSION,
    physicsStep: VEHICLE_STEP,
    start: {
      road: 'main',
      station: 0,
      offset: 0,
      relativeHeading: 0,
      speed,
      gear: 3,
      aids,
      driverMayChangeAids: false,
    },
  });
  const slots = new Float64Array(STATE_SLOT_COUNT);
  recorder.recordSnapshot(encodeInto(vehicle.state, slots));
  const source = timeline(phases, aids);
  source.reset();
  const raw = neutralInput();
  const steps = Math.round(duration / VEHICLE_STEP);
  let state = vehicle.state;
  for (let k = 1; k <= steps; k++) {
    source.sample(state, raw);
    const input = quantiseInput(raw);
    recorder.recordInput(input);
    state = stepVehicle(vehicle, input, VEHICLE_STEP, world.ground);
    if (isSnapshotStep(state.step) || k === steps) {
      recorder.recordSnapshot(encodeInto(state, slots));
    }
  }
  const decoded = decodeReplay(recorder.finish('timeLimit', state.time));
  if (!decoded.ok) throw new Error(decoded.error.message);
  return decoded.record;
}

/**
 * A drill on a straight road from the origin facing world -Z, as the flat pad's start: the safe
 * speed applies over its first 200 m.
 */
function drill(safeSpeedKmh: number, checks: TechniqueCheckId[]): Scenario {
  return {
    ...tinyScenario,
    roads: [
      {
        id: 'main',
        start: { position: { x: 0, y: 0, z: 0 }, heading: 0 },
        segments: [{ kind: 'straight', length: 400, grade: 0, bank: 0, width: 7 }],
        surface: 'packedSnow',
      },
    ],
    surfacePatches: [],
    objects: [],
    markers: [],
    scoring: {
      safeSpeed: kmhToMetresPerSecond(safeSpeedKmh),
      safeSpeedZone: { road: 'main', stationStart: 0, stationEnd: 200 },
      techniqueChecks: checks,
      referenceTraceId: null,
    },
  };
}

function print(name: string, score: ScoreBreakdown | null): void {
  const parts = score?.components.map((c) => `${c.id} ${c.points.toFixed(1)}/${c.weight}`);
  const checks = score?.techniqueChecks.map((c) => `${c.id} ${c.score.toFixed(2)}`);
  process.stdout.write(
    `score, ${name}: ${score?.total.toFixed(1)}\n  ${parts?.join(', ')}\n  ${checks?.join(', ')}\n`,
  );
}

const fraction = (score: ScoreBreakdown | null, id: string) =>
  score?.components.find((c) => c.id === id)?.fraction ?? NaN;

/** A sharp left turn at 0.5 s (steer 0.1, about 52° of steering wheel), dry, 90 km/h. */
const TURN: Phase = { at: 0.5, set: { steer: 0.1 }, ramp: 0.15 };

describe('score on recorded runs of the model (spec 8.4)', () => {
  const rearSkid = drill(90, [
    'easeOffInSkid',
    'brakeReleasedInRearSkid',
    'steerTowardIntendedPath',
    'straightenAsCarRecovers',
  ]);
  const counterSteer = recordRun(
    'dryAsphalt',
    90,
    [TURN, { at: 1.4, set: { steer: -0.08 } }, { at: 1.8, set: { steer: 0 }, ramp: 0.2 }],
    AIDS_OFF,
    4,
  );
  // Panic: more steering into the turn and the brake slammed on.
  const panic = recordRun(
    'dryAsphalt',
    90,
    [TURN, { at: 1.4, set: { steer: 0.2, brake: 1 } }],
    AIDS_OFF,
    4,
  );

  it('rear-wheel skid: a measured counter-steer outscores steering into the skid and braking', () => {
    const good = scoreRun(rearSkid, counterSteer, 'completed');
    const bad = scoreRun(rearSkid, panic, 'completed');
    print('rear skid, measured counter-steer', good);
    print('rear skid, steering into it and braking', bad);
    expect(good?.skids.length).toBeGreaterThan(0);
    expect(fraction(good, 'technique')).toBe(1);
    expect(fraction(good, 'reactionTime')).toBeGreaterThan(0.9);
    expect(fraction(bad, 'technique')).toBeLessThan(0.5);
    expect(fraction(bad, 'reactionTime')).toBe(0);
    expect(good?.total).toBeGreaterThan((bad?.total ?? 0) + 30);
  });

  it('correct technique that leaves the road outscores a panic run that stays on (issue #46)', () => {
    const correct = scoreRun(rearSkid, counterSteer, 'failed');
    const lucky = scoreRun(rearSkid, panic, 'completed');
    expect(correct?.total).toBeGreaterThan(lucky?.total ?? Infinity);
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
  const absStop = drill(60, ['pressAndHoldWithAbs', 'noAbsPumping']);

  it('ABS stop on packed snow: press and hold outscores pumping, and stops shorter', () => {
    const hold = recordRun('packedSnow', 60, [{ at: 0.3, set: { brake: 1 } }], AIDS_ON, 8);
    const pump = recordRun('packedSnow', 60, PUMPING, AIDS_ON, 8);
    const held = scoreRun(absStop, hold, 'completed');
    const pumped = scoreRun(absStop, pump, 'completed');
    print('ABS stop, press and hold', held);
    print('ABS stop, pumping', pumped);
    expect(fraction(held, 'technique')).toBe(1);
    expect(fraction(pumped, 'technique')).toBeLessThan(0.5);
    expect(held?.total).toBeGreaterThan((pumped?.total ?? 0) + 15);
    expect(held?.stoppingDistance).not.toBeNull();
    expect(held?.stoppingDistance).toBeLessThan(pumped?.stoppingDistance ?? 0);
  });
});
