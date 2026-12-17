import { describe, expect, it } from 'vitest';
import { FlatGround } from '../ground';
import type { DriverInput } from '../types';
import { kmhToMetresPerSecond } from '../units';
import { createVehicle, settleVehicle, stepVehicle, VEHICLE_STEP } from '../vehicle';
import { SEDAN } from '../vehicles/sedan';
import { createDriverAids, NO_REQUEST, type BrakeAid, type BrakeRequest } from './driverAids';

const DT = VEHICLE_STEP;
const RL = 2;

/** A stand-in for ESC (#17): fills a fixed request and counts its calls. */
class FakeAid implements BrakeAid {
  updates = 0;
  resets = 0;
  constructor(private readonly fill: (out: BrakeRequest) => void) {}
  reset(): void {
    this.resets++;
  }
  update(_s: unknown, _state: unknown, out: BrakeRequest): void {
    this.updates++;
    this.fill(out);
  }
}

function input(abs: boolean, esc: boolean, brake: number): DriverInput {
  return { steer: 0, throttle: 0, brake, handbrake: false, aids: { abs, tcs: false, esc } };
}

function rolling(esc: BrakeAid, speedKmh = 50) {
  const ground = new FlatGround(0, 'packedSnow');
  const aids = createDriverAids(SEDAN, { esc });
  const vehicle = createVehicle(
    SEDAN,
    {
      position: { x: 0, y: SEDAN.cgHeight, z: 0 },
      heading: 0,
      speed: kmhToMetresPerSecond(speedKmh),
    },
    aids,
  );
  settleVehicle(vehicle, ground);
  return { ground, aids, vehicle };
}

/** Longest time the rear-left wheel stays locked above 2 m/s over `steps`, s. */
function longestRearLeftLock(abs: boolean, esc: BrakeAid, steps: number): number {
  const { ground, vehicle } = rolling(esc);
  const inp = input(abs, true, 0);
  const s = vehicle.state;
  let lock = 0;
  let longest = 0;
  for (let k = 0; k < steps; k++) {
    stepVehicle(vehicle, inp, DT, ground);
    const v = s.wheels[RL].spinRate * SEDAN.rollingRadius;
    lock = s.velocity.x > 2 && v < 0.1 * s.velocity.x ? lock + DT : 0;
    longest = Math.max(longest, lock);
  }
  return longest;
}

describe('CompositeDriverAids: brake requests of TCS and ESC (hook conflict rule)', () => {
  const fullOnRearLeft = () =>
    new FakeAid((out) => {
      out.pressure[RL] = 1;
    });

  it('ABS regulates a wheel an aid brakes with the pedal up, which locks with ABS off', () => {
    expect(longestRearLeftLock(true, fullOnRearLeft(), 2000)).toBeLessThanOrEqual(0.2);
    expect(longestRearLeftLock(false, fullOnRearLeft(), 2000)).toBeGreaterThan(1);
  });

  it('applies the request only on the wheel asked for', () => {
    const { ground, vehicle, aids } = rolling(fullOnRearLeft());
    for (let k = 0; k < 300; k++) stepVehicle(vehicle, input(false, true, 0), DT, ground);
    expect(aids.demand).toEqual([0, 0, 1, 0]);
    expect(vehicle.brakes.overridden).toEqual([false, false, true, false]);
    expect(vehicle.brakes.pressure[RL]).toBeCloseTo(1, 6);
    expect(vehicle.brakes.pressure[0]).toBe(0);
  });

  it('a ceiling wins over the pedal and over every request', () => {
    const esc = new FakeAid((out) => {
      out.pressure[0] = 1;
      out.ceiling[0] = 0.25;
    });
    const { ground, vehicle, aids } = rolling(esc);
    for (let k = 0; k < 300; k++) stepVehicle(vehicle, input(false, true, 1), DT, ground);
    expect(aids.demand[0]).toBe(0.25);
    expect(vehicle.brakes.pressure[0]).toBeCloseTo(0.25, 6);
    expect(vehicle.brakes.pressure[1]).toBeCloseTo(1, 6);
  });

  it('a lower slip limit makes ABS release a wheel earlier', () => {
    const releases = (limit: number) => {
      const esc = new FakeAid((out) => {
        out.absSlipLimit[0] = limit;
      });
      const { ground, vehicle, aids } = rolling(esc);
      for (let k = 0; k < 2000; k++) stepVehicle(vehicle, input(true, true, 1), DT, ground);
      return aids.abs.releases[0] ?? 0;
    };
    expect(releases(0.05)).toBeGreaterThan(releases(NO_REQUEST));
  });

  it('ESC reads the ABS phases of the previous step', () => {
    let sawAbs = false;
    const esc: BrakeAid = {
      reset(): void {},
      update(_s, state): void {
        sawAbs ||= state.abs.phase.some((p) => p !== 'off');
      },
    };
    const { ground, vehicle } = rolling(esc);
    for (let k = 0; k < 1000; k++) stepVehicle(vehicle, input(true, true, 1), DT, ground);
    expect(vehicle.state.aids.abs.active).toBe(true);
    expect(sawAbs).toBe(true);
  });

  it('a switched-off aid is reset and never updated, and asks for nothing', () => {
    const esc = fullOnRearLeft();
    const { ground, vehicle } = rolling(esc);
    for (let k = 0; k < 300; k++) {
      stepVehicle(vehicle, input(false, false, 0), DT, ground);
      expect(vehicle.brakes.overridden).toEqual([false, false, false, false]);
    }
    expect(esc.updates).toBe(0);
    expect(esc.resets).toBeGreaterThanOrEqual(300);
    expect(vehicle.brakes.pressure).toEqual([0, 0, 0, 0]);
  });
});
