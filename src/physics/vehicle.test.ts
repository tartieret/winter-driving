import { describe, expect, it } from 'vitest';
import { decodeVehicleState, encodeVehicleState } from '../worker/stateCodec';
import type { AidsBrakeCommand, AidsSensors, DriverAids } from './aids/hook';
import { FlatGround, PlaneGround, type GroundQuery } from './ground';
import type { AidsState, DriverInput, VehicleState } from './types';
import { kmhToMetresPerSecond } from './units';
import {
  createVehicle,
  settleVehicle,
  stepVehicle,
  understeerGradient,
  VEHICLE_STEP,
  type Vehicle,
} from './vehicle';
import { deriveChassis } from './vehicles/params';
import { SEDAN } from './vehicles/sedan';

const DT = VEHICLE_STEP;
const ORIGIN = { x: 0, y: SEDAN.cgHeight, z: 0 };

function input(partial: Partial<DriverInput> = {}): DriverInput {
  return {
    steer: 0,
    throttle: 0,
    brake: 0,
    handbrake: false,
    aids: { abs: false, tcs: false, esc: false },
    ...partial,
  };
}

/** A settled sedan at the origin, facing world -Z. */
function settled(ground: GroundQuery, speed = 0, brake = 0, aids?: DriverAids): Vehicle {
  const v = createVehicle(SEDAN, { position: ORIGIN, heading: 0, speed }, aids);
  settleVehicle(v, ground, { brake });
  return v;
}

/** Every number in the state, in a fixed order (through the snapshot codec). */
function snapshot(state: VehicleState): Float64Array {
  return new Float64Array(encodeVehicleState(state));
}

/**
 * The 60 s scripted drive: pull away at full throttle, brake hard (ABS off: no aids yet), turn
 * left and right at part throttle, a step steer at speed, then brake to a stop while turning.
 */
function scriptedInput(t: number, out: DriverInput): DriverInput {
  out.steer = 0;
  out.throttle = 0;
  out.brake = 0;
  if (t < 12) out.throttle = 1;
  else if (t < 15) out.brake = 0.6;
  else if (t < 25) {
    out.throttle = 0.4;
    out.steer = 0.3 * Math.sin((2 * Math.PI * (t - 15)) / 5);
  } else if (t < 35) out.throttle = 0.8;
  else if (t < 45) {
    out.throttle = 0.3;
    out.steer = t < 40 ? 0.15 : -0.15;
  } else if (t < 50) out.brake = 0.3;
  else {
    out.brake = 1;
    out.steer = 0.4;
  }
  return out;
}

describe('the assembled sedan', () => {
  describe('settles at rest on the ground', () => {
    it('at its static ride height and loads on flat ground', () => {
      const v = settled(new FlatGround());
      const chassis = deriveChassis(SEDAN);
      const s = v.state;
      expect(s.position.y).toBeCloseTo(SEDAN.cgHeight, 6);
      expect(Math.abs(s.pitch)).toBeLessThan(1e-9);
      expect(Math.abs(s.roll)).toBeLessThan(1e-9);
      for (let i = 0; i < 4; i++) {
        expect(s.wheels[i as 0].load).toBeCloseTo(chassis.corners[i as 0].staticLoad, 3);
        expect(s.wheels[i as 0].inContact).toBe(true);
      }
      expect(s.time).toBe(0);
      expect(s.step).toBe(0);
      expect(s.speed).toBe(0);
    });

    it('with its tires taking the slope’s pull on an 8 % grade, every wheel braked', () => {
      const v = settled(PlaneGround.withGrade(0.08, 'packedSnow'), 0, 0.5);
      const s = v.state;
      const pull = SEDAN.mass * 9.81 * Math.sin(Math.atan(0.08));
      const held = s.wheels.reduce((sum, w) => sum + w.forceLong, 0);
      expect(held / pull).toBeCloseTo(1, 2);
      // Facing uphill: the car is pitched nose up by the grade (ISO: + nose down).
      expect(s.pitch).toBeCloseTo(-Math.atan(0.08), 2);
      expect(s.input.brake).toBe(0.5);
    });
  });

  it('does not creep at a standstill on flat ground (10 s, no pedals)', () => {
    for (const surface of ['dryAsphalt', 'packedSnow'] as const) {
      const v = settled(new FlatGround(0, surface));
      const start = { ...v.state.position };
      let maxSpeed = 0;
      const idle = input();
      for (let k = 0; k < 10_000; k++) {
        stepVehicle(v, idle, DT, new FlatGround(0, surface));
        maxSpeed = Math.max(maxSpeed, v.state.speed);
      }
      const p = v.state.position;
      expect(maxSpeed, surface).toBeLessThan(1e-6);
      expect(Math.hypot(p.x - start.x, p.z - start.z), surface).toBeLessThan(1e-6);
      expect(v.state.powertrain.engineRpm).toBeGreaterThan(SEDAN.idleRpm - 20);
    }
  });

  it('holds still on an 8 % snow grade with the brake at 0.5 for 60 s (spec 11 V12)', () => {
    // Spec 11 V12: drift under 1 cm, speed under 1 mm/s throughout. The settled start preloads the
    // tires (owner-review R11); the suspension and the load changes run as in any drive.
    const ground = PlaneGround.withGrade(0.08, 'packedSnow');
    const v = settled(ground, 0, 0.5);
    const start = { ...v.state.position };
    const hold = input({ brake: 0.5 });
    let maxSpeed = 0;
    let maxDrift = 0;
    for (let k = 0; k < 60_000; k++) {
      stepVehicle(v, hold, DT, ground);
      const p = v.state.position;
      maxSpeed = Math.max(maxSpeed, v.state.speed);
      maxDrift = Math.max(maxDrift, Math.hypot(p.x - start.x, p.y - start.y, p.z - start.z));
    }
    expect(maxDrift).toBeLessThan(0.01);
    expect(maxSpeed).toBeLessThan(0.001);
  });

  for (const surface of ['dryAsphalt', 'packedSnow'] as const) {
    it(`drives 60 s of accelerating, braking and turning on ${surface} without NaN or blow-up`, () => {
      const ground = new FlatGround(0, surface);
      const v = settled(ground);
      const inp = input();
      const chassis = deriveChassis(SEDAN);
      let maxSpeed = 0;
      let maxRoll = 0;
      let maxPitch = 0;
      let maxLoadRatio = 0;
      let maxRpm = 0;
      let minHeight = Infinity;
      let maxHeight = -Infinity;
      let speedAt12 = 0;
      let speedAt15 = 0;
      let headingAt35 = 0;
      let headingAt40 = 0;
      for (let k = 0; k < 60_000; k++) {
        const s = stepVehicle(v, scriptedInput(k * DT, inp), DT, ground);
        const numbers = snapshot(s);
        for (let j = 0; j < numbers.length; j++) {
          if (!Number.isFinite(numbers[j])) throw new Error(`non-finite slot ${j} at step ${k}`);
        }
        maxSpeed = Math.max(maxSpeed, s.speed);
        maxRoll = Math.max(maxRoll, Math.abs(s.roll));
        maxPitch = Math.max(maxPitch, Math.abs(s.pitch));
        maxRpm = Math.max(maxRpm, s.powertrain.engineRpm);
        minHeight = Math.min(minHeight, s.position.y);
        maxHeight = Math.max(maxHeight, s.position.y);
        for (let i = 0; i < 4; i++) {
          const ratio = s.wheels[i as 0].load / chassis.corners[i as 0].staticLoad;
          maxLoadRatio = Math.max(maxLoadRatio, ratio);
        }
        if (k === 11_999) speedAt12 = s.speed;
        if (k === 14_999) speedAt15 = s.speed;
        if (k === 34_999) headingAt35 = s.heading;
        if (k === 39_999) headingAt40 = s.heading;
      }
      // It accelerated, braked and turned.
      expect(speedAt12).toBeGreaterThan(surface === 'dryAsphalt' ? 25 : 12);
      expect(speedAt15).toBeLessThan(speedAt12 - 5);
      expect(Math.abs(headingAt40 - headingAt35)).toBeGreaterThan(0.5);
      expect(v.state.speed).toBeLessThan(0.5);
      // Bounded.
      expect(maxSpeed).toBeLessThan(60);
      expect(maxRoll).toBeLessThan(0.15);
      expect(maxPitch).toBeLessThan(0.1);
      expect(maxLoadRatio).toBeLessThan(3);
      expect(maxRpm).toBeLessThanOrEqual(SEDAN.revLimitRpm);
      expect(maxHeight - minHeight).toBeLessThan(0.15);
    });
  }

  it('gives bit-identical states for the same start and inputs (spec 11 V11, 60 s)', () => {
    const run = () => {
      const ground = new FlatGround(0, 'packedSnow');
      const v = settled(ground);
      const inp = input();
      const trace = new Float64Array(60);
      for (let k = 0; k < 60_000; k++) {
        stepVehicle(v, scriptedInput(k * DT, inp), DT, ground);
        if (k % 1000 === 999) trace[(k - 999) / 1000] = v.state.position.x + v.state.heading;
      }
      return { final: snapshot(v.state), trace };
    };
    const a = run();
    const b = run();
    expect(Array.from(b.final)).toEqual(Array.from(a.final));
    expect(Array.from(b.trace)).toEqual(Array.from(a.trace));
  });

  it('records a state the snapshot codec round-trips exactly', () => {
    const ground = new FlatGround(0, 'packedSnow');
    const v = settled(ground);
    const inp = input();
    for (let k = 0; k < 20_000; k++) stepVehicle(v, scriptedInput(k * DT, inp), DT, ground);
    const decoded = decodeVehicleState(encodeVehicleState(v.state));
    expect(decoded).toEqual(v.state);
  });

  it('updates one state object in place (the step allocates no state)', () => {
    const ground = new FlatGround();
    const v = settled(ground);
    const state = v.state;
    const wheels = state.wheels;
    const out = stepVehicle(v, input({ throttle: 1 }), DT, ground);
    expect(out).toBe(state);
    expect(out.wheels).toBe(wheels);
    expect(out.step).toBe(1);
    expect(out.time).toBeCloseTo(DT, 15);
  });

  describe('step steer on dry asphalt', () => {
    /** Steady state at a speed (a test driver holds it with the throttle) and a steering input. */
    function steady(speedKmh: number, steer: number) {
      const ground = new FlatGround();
      const target = kmhToMetresPerSecond(speedKmh);
      const v = settled(ground, target);
      const inp = input({ steer });
      for (let k = 0; k < 8000; k++) {
        inp.throttle = Math.min(Math.max(0.2 + 0.5 * (target - v.state.velocity.x), 0), 1);
        stepVehicle(v, inp, DT, ground);
      }
      const s = v.state;
      return { yawRate: s.angularVelocity.z, ay: s.velocity.x * s.angularVelocity.z, s };
    }

    it('turns the way the wheel is turned (ISO 8855: + steer, + yaw rate, left)', () => {
      const left = steady(60, 0.05);
      const right = steady(60, -0.05);
      expect(left.yawRate).toBeGreaterThan(0.05);
      expect(right.yawRate).toBeLessThan(-0.05);
      expect(left.yawRate / -right.yawRate).toBeCloseTo(1, 3);
      // The car leans out of the turn: + roll is right side down (ISO 8855).
      expect(left.s.roll).toBeGreaterThan(0);
      expect(left.s.yawRateTarget).toBeGreaterThan(0);
    });

    it('understeers: the steer needed beyond the Ackermann angle L/R grows with lateral acceleration', () => {
      // Constant steering, two speeds: δ - L/R against ay; the slope is the understeer gradient
      // (Milliken, Race Car Vehicle Dynamics, chapter 5). Spec 11 V7 expects a positive gradient on
      // the FWD sedan with 61 % front load.
      const steer = 0.04;
      const delta = steer * SEDAN.maxRoadWheelAngle;
      const points = [40, 70, 90].map((kmh) => {
        const r = steady(kmh, steer);
        const radius = r.s.velocity.x / r.yawRate;
        return { ay: r.ay, excess: delta - SEDAN.wheelbase / radius };
      });
      const [a, b, c] = points as [(typeof points)[0], (typeof points)[0], (typeof points)[0]];
      expect(c.ay).toBeGreaterThan(b.ay);
      expect(b.ay).toBeGreaterThan(a.ay);
      expect((b.excess - a.excess) / (b.ay - a.ay)).toBeGreaterThan(0);
      expect((c.excess - b.excess) / (c.ay - b.ay)).toBeGreaterThan(0);
      // The linear bicycle model the yaw rate target uses is neutral with these tires (R15).
      expect(Math.abs(understeerGradient(deriveChassis(SEDAN)))).toBeLessThan(1e-12);
    });
  });

  describe('aids hook', () => {
    it('lets an aid set a wheel’s brake pressure and cut engine torque, and reports activity', () => {
      let seen: Readonly<AidsSensors> | undefined;
      const aids: DriverAids = {
        reset() {},
        update(sensors: Readonly<AidsSensors>, brakes: AidsBrakeCommand, state: AidsState) {
          seen = sensors;
          if (!state.tcs.enabled) return;
          brakes.setOverride(0, 1);
          state.tcs.active = true;
          state.tcs.torqueCut = 1;
        },
      };
      const ground = new FlatGround();
      const off = settled(ground, 10, 0, aids);
      const on = settled(ground, 10, 0, aids);
      for (let k = 0; k < 500; k++) {
        stepVehicle(off, input({ throttle: 1 }), DT, ground);
        stepVehicle(
          on,
          input({ throttle: 1, aids: { abs: false, tcs: true, esc: false } }),
          DT,
          ground,
        );
      }
      expect(on.state.aids.tcs.enabled).toBe(true);
      expect(on.state.aids.tcs.active).toBe(true);
      expect(off.state.aids.tcs.enabled).toBe(false);
      // Pressure builds at its finite rate on the commanded wheel only.
      expect(on.state.wheels[0].brakeTorque).toBeCloseTo(SEDAN.brakeTorqueMaxFront, 6);
      expect(on.state.wheels[1].brakeTorque).toBe(0);
      expect(off.state.wheels[0].brakeTorque).toBe(0);
      // A full cut removes the combustion torque.
      expect(on.state.powertrain.engineTorque).toBeLessThanOrEqual(0);
      expect(off.state.powertrain.engineTorque).toBeGreaterThan(50);
      expect(on.state.speed).toBeLessThan(off.state.speed);
      // The sensors carry the car's own readings.
      expect(seen?.forwardSpeed).toBeCloseTo(on.state.velocity.x, 1);
      expect(seen?.wheelSpin).toHaveLength(4);
      expect(seen?.input.aids.tcs).toBe(true);
    });

    it('gives the aids the lateral speed each step, for ESC’s body slip rule', () => {
      // A slide on snow (hard steer at 60 km/h, a turn that slides): the sensors read the velocity
      // at the start of each step, which is the state the previous step published.
      let lateral = Number.NaN;
      let forward = Number.NaN;
      const aids: DriverAids = {
        reset() {},
        update(sensors: Readonly<AidsSensors>) {
          lateral = sensors.lateralSpeed;
          forward = sensors.forwardSpeed;
        },
      };
      const ground = new FlatGround(0, 'packedSnow');
      const v = settled(ground, kmhToMetresPerSecond(60), 0, aids);
      let largest = 0;
      for (let k = 0; k < 3000; k++) {
        const before = { x: v.state.velocity.x, y: v.state.velocity.y };
        stepVehicle(v, input({ steer: 0.5 }), DT, ground);
        expect(lateral).toBe(before.y);
        expect(forward).toBe(before.x);
        largest = Math.max(largest, Math.abs(Math.atan2(lateral, Math.abs(forward))));
      }
      // The estimate gives the body slip angle the state reports, so ESC can test it (spec 4.5).
      expect(largest).toBeGreaterThan((2 * Math.PI) / 180);
      expect(Math.atan2(v.state.velocity.y, Math.abs(v.state.velocity.x))).toBeCloseTo(
        v.state.bodySlipAngle,
        12,
      );
    });

    it('does nothing by default (`NO_AIDS`, without `createDriverAids`)', () => {
      const ground = new FlatGround(0, 'packedSnow');
      const v = settled(ground, 20);
      const all = { abs: true, tcs: true, esc: true };
      for (let k = 0; k < 2000; k++) stepVehicle(v, input({ brake: 1, aids: all }), DT, ground);
      const a = v.state.aids;
      expect([a.abs.enabled, a.tcs.enabled, a.esc.enabled]).toEqual([true, true, true]);
      expect([a.abs.active, a.tcs.active, a.esc.active]).toEqual([false, false, false]);
      // No ABS: the wheels lock on snow.
      expect(v.state.wheels[0].slipRatio).toBeLessThan(-0.9);
    });
  });

  it('prints the mean cost of one step (benchmark, not gating; spec 5 budget 0.1 ms)', () => {
    const ground = new FlatGround(0, 'packedSnow');
    const v = settled(ground);
    const inp = input();
    const steps = 30_000;
    // Warm up the JIT, then time.
    for (let k = 0; k < 5000; k++) stepVehicle(v, scriptedInput(k * DT, inp), DT, ground);
    // The clock times the test from outside the physics; the model never reads it.
    // eslint-disable-next-line no-restricted-globals
    const t0 = performance.now();
    for (let k = 0; k < steps; k++) stepVehicle(v, scriptedInput(5 + k * DT, inp), DT, ground);
    // eslint-disable-next-line no-restricted-globals
    const perStep = (performance.now() - t0) / steps;
    // Vitest's default reporter hides console output from passing tests; stdout is shown.
    process.stdout.write(`vehicle step: ${(perStep * 1000).toFixed(1)} µs per step on average\n`);
    expect(perStep).toBeGreaterThan(0);
  });
});
