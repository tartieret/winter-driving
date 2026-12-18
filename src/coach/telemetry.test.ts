import { describe, expect, it } from 'vitest';
import type { VehicleState } from '../physics/types';
import { circleDriveState } from '../render/devStream';
import { GENERIC_SEDAN_DIMENSIONS } from '../render/sedan';
import type { CoachEvent } from './events';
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
    expect(c.yawRateTarget[0]).toBeCloseTo(0.4, 6);
    expect([...c.abs]).toEqual([0, 1, 0]);
    expect([...c.tcs]).toEqual([0, 0, 0]);
    expect([...c.esc]).toEqual([1, 1, 1]);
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
