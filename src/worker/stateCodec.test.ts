import { describe, expect, it } from 'vitest';
import type { VehicleState, WheelState } from '../physics/types';
import { SURFACE_IDS } from '../physics/types';
import {
  ABS_PHASES,
  STATE_SLOT_COUNT,
  STATE_SLOTS,
  STATE_SNAPSHOT_BYTES,
  WHEEL_BASE_SLOT,
  WHEEL_SLOTS,
  WHEEL_STRIDE,
  decodeVehicleState,
  encodeVehicleState,
} from './stateCodec';

/** A state where every number differs from every other, so a swapped slot fails the round trip. */
function distinctState(): VehicleState {
  let n = 0;
  const next = () => {
    n += 1;
    return n * 1.25 - 0.1 * (n % 3);
  };
  const vec = () => ({ x: next(), y: -next(), z: next() });
  const wheel = (i: number): WheelState => ({
    steerAngle: next(),
    spinRate: next(),
    spinAngle: next(),
    slipRatio: -next(),
    slipAngle: next(),
    load: next(),
    forceLong: next(),
    forceLat: -next(),
    frictionUse: next(),
    suspensionCompression: next(),
    inContact: i % 2 === 0,
    surface: SURFACE_IDS[i % SURFACE_IDS.length] ?? 'dryAsphalt',
    brakeTorque: next(),
    driveTorque: next(),
  });
  return {
    time: 12.345,
    step: 12345,
    position: vec(),
    orientation: { x: 0.1, y: -0.2, z: 0.3, w: 0.927 },
    velocityWorld: vec(),
    angularVelocityWorld: vec(),
    velocity: vec(),
    angularVelocity: vec(),
    acceleration: vec(),
    speed: next(),
    heading: -next(),
    bodySlipAngle: next(),
    roll: next(),
    pitch: -next(),
    yawRateTarget: next(),
    steeringWheelAngle: next(),
    roadWheelAngle: next(),
    wheels: [wheel(0), wheel(1), wheel(2), wheel(3)],
    frontFrictionUse: next(),
    rearFrictionUse: next(),
    powertrain: { engineRpm: next(), engineTorque: -next(), gear: 3, clutch: next() },
    aids: {
      abs: {
        enabled: true,
        active: false,
        wheels: [true, false, false, true],
        phase: ['off', 'build', 'hold', 'release'],
      },
      tcs: { enabled: false, active: true, wheels: [false, true, true, false], torqueCut: next() },
      esc: {
        enabled: true,
        active: true,
        wheels: [false, false, true, true],
        torqueCut: next(),
        frictionEstimate: next(),
      },
    },
    input: {
      steer: -0.25,
      throttle: 0.5,
      brake: 0.75,
      handbrake: true,
      aids: { abs: true, tcs: false, esc: true },
    },
    collision: true,
  };
}

describe('state codec layout', () => {
  it('gives every slot exactly one field', () => {
    const groupsOfFour: readonly number[] = [
      STATE_SLOTS.absWheels,
      STATE_SLOTS.absPhase,
      STATE_SLOTS.tcsWheels,
      STATE_SLOTS.escWheels,
    ];
    const slots: number[] = [];
    for (const slot of Object.values(STATE_SLOTS)) {
      if (groupsOfFour.includes(slot)) slots.push(slot, slot + 1, slot + 2, slot + 3);
      else slots.push(slot);
    }
    for (let wheel = 0; wheel < 4; wheel += 1) {
      for (const slot of Object.values(WHEEL_SLOTS)) {
        slots.push(WHEEL_BASE_SLOT + wheel * WHEEL_STRIDE + slot);
      }
    }
    expect(Object.keys(WHEEL_SLOTS)).toHaveLength(WHEEL_STRIDE);
    expect([...slots].sort((a, b) => a - b)).toEqual(
      Array.from({ length: STATE_SLOT_COUNT }, (_, i) => i),
    );
    expect(STATE_SNAPSHOT_BYTES).toBe(STATE_SLOT_COUNT * 8);
  });

  it('writes every slot', () => {
    const buffer = new ArrayBuffer(STATE_SNAPSHOT_BYTES);
    new Float64Array(buffer).fill(Number.NaN);
    encodeVehicleState(distinctState(), buffer);
    expect(Array.from(new Float64Array(buffer)).filter(Number.isNaN)).toEqual([]);
  });

  it('stores fields at their documented slots', () => {
    const state = distinctState();
    const f = new Float64Array(encodeVehicleState(state));
    expect(f[STATE_SLOTS.time]).toBe(12.345);
    expect(f[STATE_SLOTS.step]).toBe(12345);
    expect(f[STATE_SLOTS.orientationW]).toBe(0.927);
    expect(f[STATE_SLOTS.gear]).toBe(3);
    expect(f[STATE_SLOTS.collision]).toBe(1);
    expect(f[STATE_SLOTS.inputSteer]).toBe(-0.25);
    expect(f[STATE_SLOTS.inputTcs]).toBe(0);
    expect(f[STATE_SLOTS.absPhase + 3]).toBe(ABS_PHASES.indexOf('release'));
    const rr = WHEEL_BASE_SLOT + 3 * WHEEL_STRIDE;
    expect(f[rr + WHEEL_SLOTS.load]).toBe(state.wheels[3].load);
    expect(f[rr + WHEEL_SLOTS.surface]).toBe(SURFACE_IDS.indexOf(state.wheels[3].surface));
    expect(f[rr + WHEEL_SLOTS.inContact]).toBe(0);
  });
});

describe('state codec round trip', () => {
  it('decodes to a deep-equal state', () => {
    const state = distinctState();
    const buffer = encodeVehicleState(state);
    expect(buffer.byteLength).toBe(STATE_SNAPSHOT_BYTES);
    expect(decodeVehicleState(buffer)).toEqual(state);
  });

  it('keeps the sign of zero, infinities and every surface and ABS phase', () => {
    for (const surface of SURFACE_IDS) {
      for (const phase of ABS_PHASES) {
        const base = distinctState();
        const state: VehicleState = {
          ...base,
          heading: -0,
          speed: 0,
          powertrain: { ...base.powertrain, engineTorque: Number.NEGATIVE_INFINITY },
          wheels: [
            { ...base.wheels[0], surface },
            base.wheels[1],
            base.wheels[2],
            { ...base.wheels[3], surface },
          ],
          aids: { ...base.aids, abs: { ...base.aids.abs, phase: [phase, phase, phase, phase] } },
        };
        expect(decodeVehicleState(encodeVehicleState(state))).toEqual(state);
      }
    }
  });

  it('writes and reads at a byte offset without touching the neighbours', () => {
    const first = distinctState();
    const second = { ...distinctState(), time: 99, step: 99000 };
    const buffer = new ArrayBuffer(8 + 2 * STATE_SNAPSHOT_BYTES + 8);
    const f = new Float64Array(buffer);
    f.fill(7);
    expect(encodeVehicleState(first, buffer, 8)).toBe(buffer);
    encodeVehicleState(second, buffer, 8 + STATE_SNAPSHOT_BYTES);
    expect(f[0]).toBe(7);
    expect(f[f.length - 1]).toBe(7);
    expect(decodeVehicleState(buffer, 8)).toEqual(first);
    expect(decodeVehicleState(buffer, 8 + STATE_SNAPSHOT_BYTES)).toEqual(second);
  });

  it('survives a transfer through structuredClone', () => {
    const state = distinctState();
    const buffer = encodeVehicleState(state);
    const moved = structuredClone(buffer, { transfer: [buffer] });
    expect(buffer.byteLength).toBe(0);
    expect(decodeVehicleState(moved)).toEqual(state);
  });
});

describe('state codec errors', () => {
  it('rejects a short buffer or a bad offset', () => {
    const state = distinctState();
    expect(() => encodeVehicleState(state, new ArrayBuffer(STATE_SNAPSHOT_BYTES - 8))).toThrow(
      RangeError,
    );
    expect(() => encodeVehicleState(state, new ArrayBuffer(STATE_SNAPSHOT_BYTES + 8), 16)).toThrow(
      RangeError,
    );
    expect(() => encodeVehicleState(state, new ArrayBuffer(STATE_SNAPSHOT_BYTES + 8), 4)).toThrow(
      RangeError,
    );
    expect(() => encodeVehicleState(state, new ArrayBuffer(STATE_SNAPSHOT_BYTES), -8)).toThrow(
      RangeError,
    );
    expect(() => decodeVehicleState(new ArrayBuffer(16))).toThrow(RangeError);
  });

  it('rejects unknown surface and ABS phase values and codes', () => {
    const base = distinctState();
    const badSurface = {
      ...base,
      wheels: [
        { ...base.wheels[0], surface: 'ice' },
        base.wheels[1],
        base.wheels[2],
        base.wheels[3],
      ],
    } as unknown as VehicleState;
    expect(() => encodeVehicleState(badSurface)).toThrow(/surface/);
    const badPhase = {
      ...base,
      aids: { ...base.aids, abs: { ...base.aids.abs, phase: ['off', 'off', 'off', 'pump'] } },
    } as unknown as VehicleState;
    expect(() => encodeVehicleState(badPhase)).toThrow(/ABS phase/);

    const buffer = encodeVehicleState(base);
    const f = new Float64Array(buffer);
    f[WHEEL_BASE_SLOT + WHEEL_SLOTS.surface] = SURFACE_IDS.length;
    expect(() => decodeVehicleState(buffer)).toThrow(/surface code/);
    f[WHEEL_BASE_SLOT + WHEEL_SLOTS.surface] = 0;
    f[STATE_SLOTS.absPhase] = 0.5;
    expect(() => decodeVehicleState(buffer)).toThrow(/ABS phase code/);
  });
});
