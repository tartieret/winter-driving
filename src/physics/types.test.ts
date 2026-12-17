import { describe, expect, it } from 'vitest';
import type { DriverInput, VehicleState, WheelState } from './types';
import { SURFACE_IDS, VEHICLE_AXES_AT_IDENTITY, WHEEL_IDS, WHEEL_INDEX } from './types';

// Compile-time contract check: one valid example of each type. If a field is added, removed or
// retyped, this file stops compiling (npm run typecheck).

const input: DriverInput = {
  steer: 0.1,
  throttle: 0,
  brake: 1,
  handbrake: false,
  aids: { abs: true, tcs: true, esc: true },
};

const wheel: WheelState = {
  steerAngle: 0.0116,
  spinRate: 42.1,
  spinAngle: 1.2,
  slipRatio: -0.12,
  slipAngle: 0.01,
  load: 4300,
  forceLong: -1600,
  forceLat: 40,
  frictionUse: 0.97,
  suspensionCompression: 0.08,
  inContact: true,
  surface: 'packedSnow',
  brakeTorque: 1200,
  driveTorque: 0,
};

const wheels = [wheel, wheel, { ...wheel, steerAngle: 0 }, { ...wheel, steerAngle: 0 }] as const;

const state: VehicleState = {
  time: 1.5,
  step: 1500,
  position: { x: 0, y: 0.55, z: -20 },
  orientation: { x: 0, y: 0, z: 0, w: 1 },
  velocityWorld: { x: 0, y: 0, z: -13.9 },
  angularVelocityWorld: { x: 0, y: 0, z: 0 },
  velocity: { x: 13.9, y: 0, z: 0 },
  angularVelocity: { x: 0, y: 0, z: 0 },
  acceleration: { x: -3.6, y: 0, z: 0 },
  speed: 13.9,
  heading: 0,
  bodySlipAngle: 0,
  roll: 0,
  pitch: 0.01,
  yawRateTarget: 0,
  steeringWheelAngle: 0.18,
  roadWheelAngle: 0.0116,
  wheels,
  frontFrictionUse: 0.97,
  rearFrictionUse: 0.97,
  powertrain: { engineRpm: 900, engineTorque: 0, gear: 1, clutch: 0 },
  aids: {
    abs: {
      enabled: true,
      active: true,
      wheels: [true, true, true, true],
      phase: ['build', 'hold', 'release', 'build'],
    },
    tcs: { enabled: true, active: false, wheels: [false, false, false, false], torqueCut: 0 },
    esc: {
      enabled: true,
      active: false,
      wheels: [false, false, false, false],
      torqueCut: 0,
      frictionEstimate: 0.38,
    },
  },
  input,
  collision: false,
};

describe('vehicle state contract', () => {
  it('builds a valid example of each type', () => {
    expect(state.wheels).toHaveLength(4);
    expect(state.input.aids.abs).toBe(true);
  });

  it('orders wheels FL, FR, RL, RR', () => {
    expect(WHEEL_IDS).toEqual(['FL', 'FR', 'RL', 'RR']);
    for (const [i, id] of WHEEL_IDS.entries()) expect(WHEEL_INDEX[id]).toBe(i);
  });
});

describe('frame conventions', () => {
  it('maps the vehicle axes at identity to a right-handed set facing world -Z', () => {
    const { forward: f, left: l, up: u } = VEHICLE_AXES_AT_IDENTITY;
    expect(f).toEqual({ x: 0, y: 0, z: -1 });
    expect(u).toEqual({ x: 0, y: 1, z: 0 });
    const cross = {
      x: f.y * l.z - f.z * l.y,
      y: f.z * l.x - f.x * l.z,
      z: f.x * l.y - f.y * l.x,
    };
    expect(cross).toEqual(u);
  });

  it('keeps the surface codes stable', () => {
    expect(SURFACE_IDS).toEqual(['dryAsphalt', 'packedSnow']);
  });
});
