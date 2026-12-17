import { describe, expect, it } from 'vitest';
import { BRAKE_PRESSURE_FULL_TIME, Brakes, HANDBRAKE_TORQUE_REAR } from './brakes';
import { DT, StraightLineCar } from './testing/straightLineCar';
import { kmhToMetresPerSecond } from './units';
import { SEDAN } from './vehicles/sedan';

const STEPS_TO_FULL = Math.round(BRAKE_PRESSURE_FULL_TIME / DT); // 150

function steps(brakes: Brakes, n: number, pedal: number, before?: () => void): void {
  for (let k = 0; k < n; k++) {
    before?.();
    brakes.update(pedal, false, DT);
  }
}

describe('Brakes', () => {
  it('reaches full pressure in 0.15 s, not before (spec 4.5)', () => {
    expect(BRAKE_PRESSURE_FULL_TIME).toBe(0.15);
    const brakes = new Brakes(SEDAN);
    steps(brakes, STEPS_TO_FULL - 1, 1);
    for (const p of brakes.pressure) expect(p).toBeLessThan(1);
    expect(brakes.pressure[0]).toBeCloseTo((STEPS_TO_FULL - 1) / STEPS_TO_FULL, 9);
    steps(brakes, 1, 1);
    expect(brakes.pressure).toEqual([1, 1, 1, 1]);
  });

  it('releases from full to zero in 0.15 s', () => {
    const brakes = new Brakes(SEDAN);
    steps(brakes, STEPS_TO_FULL, 1);
    steps(brakes, STEPS_TO_FULL - 1, 0);
    for (const p of brakes.pressure) expect(p).toBeGreaterThan(0);
    steps(brakes, 1, 0);
    expect(brakes.pressure).toEqual([0, 0, 0, 0]);
  });

  it('settles on a partial pedal and gives pressure × the largest torque per axle (spec 4.4)', () => {
    const brakes = new Brakes(SEDAN);
    steps(brakes, 200, 0.4);
    expect(brakes.pressure).toEqual([0.4, 0.4, 0.4, 0.4]);
    expect(brakes.torque[0]).toBeCloseTo(0.4 * 1700, 9);
    expect(brakes.torque[1]).toBeCloseTo(0.4 * 1700, 9);
    expect(brakes.torque[2]).toBeCloseTo(0.4 * 750, 9);
    expect(brakes.torque[3]).toBeCloseTo(0.4 * 750, 9);
  });

  it('lets an aid release, hold and build one wheel at the same rate (ABS, TCS, ESC)', () => {
    const brakes = new Brakes(SEDAN);
    steps(brakes, STEPS_TO_FULL, 1);
    // ABS release on FL: target 0, the rate limit applies.
    steps(brakes, 30, 1, () => {
      brakes.clearOverrides();
      brakes.setOverride(0, 0);
    });
    expect(brakes.pressure[0]).toBeCloseTo(1 - 30 / STEPS_TO_FULL, 9);
    expect(brakes.pressure[1]).toBe(1);
    // ABS hold: target = current pressure.
    const held = brakes.pressure[0] ?? NaN;
    steps(brakes, 50, 1, () => {
      brakes.clearOverrides();
      brakes.setOverride(0, brakes.pressure[0] ?? NaN);
    });
    expect(brakes.pressure[0]).toBe(held);
    // Back to the pedal.
    steps(brakes, 1, 1, () => brakes.clearOverrides());
    expect(brakes.pressure[0]).toBeCloseTo(held + 1 / STEPS_TO_FULL, 9);
    // TCS or ESC brakes RR with no pedal.
    const tcs = new Brakes(SEDAN);
    steps(tcs, STEPS_TO_FULL, 0, () => {
      tcs.clearOverrides();
      tcs.setOverride(3, 0.5);
    });
    expect(tcs.pressure).toEqual([0, 0, 0, 0.5]);
    expect(tcs.torque[3]).toBeCloseTo(0.5 * 750, 9);
  });

  it('adds the handbrake to the rear wheels only', () => {
    const brakes = new Brakes(SEDAN);
    brakes.update(0, true, DT);
    expect(brakes.torque).toEqual([0, 0, HANDBRAKE_TORQUE_REAR, HANDBRAKE_TORQUE_REAR]);
  });
});

describe('Full brake on packed snow without ABS', () => {
  const snow = ['packedSnow', 'packedSnow', 'packedSnow', 'packedSnow'] as const;

  // Straight-line harness of ./testing/straightLineCar, with the transient slip of #11.
  it('locks all four wheels within 0.3 s while the car is still moving fast', () => {
    const car = new StraightLineCar(snow, kmhToMetresPerSecond(50));
    car.run(0.3, { throttle: 0, brake: 1, torqueCut: 0 });
    expect(car.drivetrain.spinRate).toEqual([0, 0, 0, 0]);
    expect(car.slip.every((k) => k === -1)).toBe(true);
    expect(car.speed).toBeGreaterThan(kmhToMetresPerSecond(40));
  });

  it('keeps the wheels locked to a stop, never turning one backwards', () => {
    const car = new StraightLineCar(snow, kmhToMetresPerSecond(50));
    let minSpin = Infinity;
    let lockedFrom = -1;
    let t = 0;
    car.run(6, { throttle: 0, brake: 1, torqueCut: 0 }, (c) => {
      t += DT;
      const spins = c.drivetrain.spinRate;
      minSpin = Math.min(minSpin, ...spins);
      const locked = spins.every((w) => w === 0);
      if (locked && lockedFrom < 0) lockedFrom = t;
      if (lockedFrom >= 0) expect(locked).toBe(true);
    });
    expect(minSpin).toBe(0);
    expect(car.speed).toBeLessThan(0.05);
    // At rest the tire carcass gives back the small deflection it held (./slip): no rebound.
    expect(car.speed).toBeGreaterThan(-1e-3);
  });
});
