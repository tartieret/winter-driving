import { describe, expect, it } from 'vitest';
import { createDriverAids } from '../physics/aids/driverAids';
import type { VehicleState } from '../physics/types';
import { kmhToMetresPerSecond } from '../physics/units';
import { createVehicle, settleVehicle, stepVehicle, VEHICLE_STEP } from '../physics/vehicle';
import { SEDAN } from '../physics/vehicles/sedan';
import { circleDriveState } from '../render/devStream';
import { GENERIC_SEDAN_DIMENSIONS } from '../render/sedan';
import { cloneVehicleState } from '../render/interpolation';
import { isSnapshotStep } from '../worker/recorder';
import { AIDS_ON, flatPad, neutralInput, timeline } from '../../tests/validation/harness';
import { bicycleModelOf, bicycleYawRate, CoachEventDetector, type CoachEvent } from './events';
import {
  maxOf,
  symmetricRange,
  telemetryChannels,
  telemetryMarkers,
  timeTickStep,
} from './telemetry';

function state(i: number): VehicleState {
  const s = circleDriveState(i / 60, Math.round((i * 1000) / 60), GENERIC_SEDAN_DIMENSIONS);
  s.input = { ...s.input, steer: 0.1 * i, throttle: 0.2, brake: 0.3 };
  s.wheels[0].slipAngle = 0.1;
  s.wheels[1].slipAngle = 0.3;
  s.wheels[2].slipAngle = -0.2;
  s.wheels[3].slipAngle = 0;
  s.angularVelocity = { x: 0, y: 0, z: 0.5 };
  s.velocity = { ...s.velocity, x: 12 };
  s.roadWheelAngle = 0.1;
  s.yawRateTarget = 0.4;
  s.aids = {
    ...s.aids,
    abs: { ...s.aids.abs, active: i === 1 },
    esc: { ...s.aids.esc, active: true },
  };
  return s;
}

describe('telemetryChannels', () => {
  it('reads every channel from the snapshots', () => {
    const snaps = [state(0), state(1), state(2)];
    const c = telemetryChannels(snaps);
    expect([...c.time]).toEqual(snaps.map((s) => s.time));
    expect(c.speed[1]).toBeCloseTo(snaps[1]?.speed ?? NaN, 5);
    expect(c.steer[2]).toBeCloseTo(0.2, 6);
    expect(c.throttle[0]).toBeCloseTo(0.2, 6);
    expect(c.brake[0]).toBeCloseTo(0.3, 6);
    // Front: mean of FL and FR; rear: mean of RL and RR.
    expect(c.slipFront[0]).toBeCloseTo(0.2, 6);
    expect(c.slipRear[0]).toBeCloseTo(-0.1, 6);
    expect(c.yawRate[0]).toBeCloseTo(0.5, 6);
    // Target: the bicycle model's, uncapped (the coach's); ESC's capped one as recorded.
    const model = bicycleModelOf();
    const target = bicycleYawRate(12, 0.1, model.wheelbase, model.understeerGradient);
    expect(target).toBeGreaterThan(0.4);
    expect(c.yawRateTarget[0]).toBeCloseTo(target, 6);
    expect(c.yawRateTargetEsc[0]).toBeCloseTo(0.4, 6);
    expect([...c.abs]).toEqual([0, 1, 0]);
    expect([...c.tcs]).toEqual([0, 0, 0]);
    expect([...c.esc]).toEqual([1, 1, 1]);
  });
});

/**
 * A front-wheel skid of the model with every aid on, as in the drills: packed snow, 60 km/h, steering
 * 0.15 (about 80 degrees of steering wheel) ramped in over 0.2 s at 0.5 s with light throttle. The
 * fronts plough, and ESC's friction estimate falls to what they find. Sampled at 60 Hz as the
 * worker records it.
 */
function frontSkidRun(): { snapshots: VehicleState[]; events: CoachEvent[] } {
  const world = flatPad('packedSnow');
  const speed = kmhToMetresPerSecond(60);
  const vehicle = createVehicle(SEDAN, { ...world.start, speed }, createDriverAids(SEDAN));
  settleVehicle(vehicle, world.ground);
  const source = timeline([{ at: 0.5, set: { steer: 0.15, throttle: 0.2 }, ramp: 0.2 }], AIDS_ON);
  source.reset();
  const detector = new CoachEventDetector(VEHICLE_STEP);
  const input = neutralInput();
  let state = vehicle.state;
  const snapshots = [cloneVehicleState(state)];
  detector.addSnapshot(state);
  for (let k = 1; k <= 2500; k++) {
    source.sample(state, input);
    detector.addInput(input);
    state = stepVehicle(vehicle, input, VEHICLE_STEP, world.ground);
    if (isSnapshotStep(state.step)) {
      snapshots.push(cloneVehicleState(state));
      detector.addSnapshot(state);
    }
  }
  return { snapshots, events: detector.events };
}

describe('yaw rate target in a front-wheel skid (review of PR #141)', () => {
  it('shows the actual yaw rate under the target the skid marker uses', () => {
    const run = frontSkidRun();
    const onset = run.events.find((e) => e.kind === 'skidOnset');
    expect(onset).toMatchObject({ type: 'front' });
    const c = telemetryChannels(run.snapshots);
    // Half a second into the plough, when ESC's friction estimate has fallen (0.3 s time constant).
    const i = c.time.findIndex((t) => t >= (onset?.time ?? NaN) + 0.5);
    expect(i).toBeGreaterThan(0);
    const actual = c.yawRate[i] as number;
    const target = c.yawRateTarget[i] as number;
    const esc = c.yawRateTargetEsc[i] as number;
    process.stdout.write(
      `front skid, 0.5 s after onset: yaw rate ${actual.toFixed(3)}, target ${target.toFixed(3)}, ESC target ${esc.toFixed(3)} rad/s\n`,
    );
    // The row shows the plough: actual at least 20 % under the target (the marker's own rule).
    expect(target).toBeGreaterThan(0);
    expect(actual).toBeLessThan(0.8 * target);
    // ESC's capped target sits nearer the actual yaw rate: drawn alone, it would hide the plough.
    expect(Math.abs(esc - actual)).toBeLessThan(Math.abs(target - actual));
  });
});

describe('telemetryMarkers', () => {
  it('marks the coach events and the hits in time order', () => {
    const events: CoachEvent[] = [
      { kind: 'skidOnset', time: 1, step: 1000, skid: 0, type: 'rear', direction: 1 },
      {
        kind: 'reaction',
        time: 1.4,
        step: 1400,
        skid: 0,
        reactionTime: 0.4,
        first: true,
        changes: [],
        correct: false,
      },
      { kind: 'recovery', time: 2, step: 2000, skid: 0, duration: 1, peakBodySlipAngle: 0.2 },
      { kind: 'skidOnset', time: 2.5, step: 2500, skid: 1, type: 'rear', direction: -1 },
      {
        kind: 'overcorrection',
        time: 2.5,
        step: 2500,
        skid: 1,
        previousSkid: 0,
        sinceRecovery: 0.5,
      },
      { kind: 'pumping', time: 3, step: 3000, reapplies: 2 },
    ];
    expect(telemetryMarkers(events, [{ time: 1.2 }])).toEqual([
      { time: 1, kind: 'skid' },
      { time: 1.2, kind: 'hit' },
      { time: 1.4, kind: 'reaction', correct: false },
      { time: 2, kind: 'recovery' },
      // The overcorrection's own skid onset is shown as the overcorrection only.
      { time: 2.5, kind: 'overcorrection' },
      { time: 3, kind: 'pumping' },
    ]);
  });
});

describe('scales', () => {
  it('keeps a floor under quiet traces', () => {
    expect(symmetricRange(3, [0.1, -0.2])).toBe(3);
    expect(symmetricRange(3, [1, -5], [4])).toBe(5);
    expect(maxOf(10, [3, 12, 7])).toBe(12);
    expect(maxOf(10, [3])).toBe(10);
  });

  it('picks round time ticks', () => {
    expect(timeTickStep(90)).toBe(20);
    expect(timeTickStep(12)).toBe(2);
    expect(timeTickStep(5)).toBe(1);
    expect(timeTickStep(0)).toBe(1);
  });
});
