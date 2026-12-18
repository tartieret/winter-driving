import { describe, expect, it } from 'vitest';
import { encodeVehicleState } from '../../worker/stateCodec';
import { FlatGround } from '../ground';
import type { DriverInput, SurfaceId } from '../types';
import { degreesToRadians, kmhToMetresPerSecond, radiansToDegrees } from '../units';
import {
  createVehicle,
  createVehicleState,
  settleVehicle,
  stepVehicle,
  VEHICLE_STEP,
  type Vehicle,
} from '../vehicle';
import { SEDAN } from '../vehicles/sedan';
import { Abs, ABS_MIN_SPEED } from './abs';
import { createDriverAids, type CompositeDriverAids } from './driverAids';

const DT = VEHICLE_STEP;
const ORIGIN = { x: 0, y: SEDAN.cgHeight, z: 0 };
/** Steering input for 90° at the steering wheel (spec 11 V4, V5): 90° / (15 × 35°). */
const STEER_90_DEG = degreesToRadians(90) / (SEDAN.steeringRatio * SEDAN.maxRoadWheelAngle);
/** A wheel counts as locked when it turns slower than a tenth of the car's forward speed. */
const LOCKED_SHARE = 0.1;

function input(abs: boolean, partial: Partial<DriverInput> = {}): DriverInput {
  return {
    steer: 0,
    throttle: 0,
    brake: 1,
    handbrake: false,
    aids: { abs, tcs: false, esc: false },
    ...partial,
  };
}

/** A settled sedan with the car's aids, rolling forward at `speedKmh`. */
function car(surface: SurfaceId, speedKmh: number) {
  const ground = new FlatGround(0, surface);
  const aids = createDriverAids(SEDAN);
  const vehicle = createVehicle(
    SEDAN,
    { position: ORIGIN, heading: 0, speed: kmhToMetresPerSecond(speedKmh) },
    aids,
  );
  settleVehicle(vehicle, ground);
  return { ground, aids, vehicle };
}

interface StopResult {
  /** Path length from the first brake step to rest, m. */
  distance: number;
  /** Per wheel: the longest time it stayed locked while the car ran above `ABS_MIN_SPEED`, s. */
  longestLock: number[];
  /**
   * Per wheel: ABS cycles per second, Hz: releases after the first over the time from the first
   * release to the last (0 with fewer than two releases).
   */
  cycleRate: number[];
  /** Per wheel: which ABS phases were seen. */
  phases: Set<string>[];
  /** Largest gap between the ABS reference speed and the true speed above 3 m/s, share of it. */
  /** Largest |reference − true speed| above 3 m/s with ABS on, m/s. */
  referenceError: number;
  vehicle: Vehicle;
  aids: CompositeDriverAids;
}

/** Full brake from `speedKmh` to rest, in a straight line unless `steer` says otherwise. */
function stop(surface: SurfaceId, speedKmh: number, abs: boolean): StopResult {
  const { ground, aids, vehicle } = car(surface, speedKmh);
  const inp = input(abs);
  const s = vehicle.state;
  const lock = [0, 0, 0, 0];
  const longestLock = [0, 0, 0, 0];
  const firstRelease = [0, 0, 0, 0];
  const lastRelease = [0, 0, 0, 0];
  const seen = [0, 0, 0, 0];
  const phases = [0, 1, 2, 3].map(() => new Set<string>());
  let distance = 0;
  let referenceError = 0;
  while (s.speed > 0.01 && s.time < 20) {
    stepVehicle(vehicle, inp, DT, ground);
    distance += s.speed * DT;
    const vx = s.velocity.x;
    for (let i = 0; i < 4; i++) {
      const w = s.wheels[i as 0];
      const locked = vx > ABS_MIN_SPEED && w.spinRate * SEDAN.rollingRadius < LOCKED_SHARE * vx;
      lock[i] = locked ? (lock[i] ?? 0) + DT : 0;
      longestLock[i] = Math.max(longestLock[i] ?? 0, lock[i] ?? 0);
      const releases = aids.abs.releases[i] ?? 0;
      if (releases > (seen[i] ?? 0)) {
        if (seen[i] === 0) firstRelease[i] = s.time;
        lastRelease[i] = s.time;
        seen[i] = releases;
      }
      phases[i]?.add(s.aids.abs.phase[i as 0]);
    }
    if (abs && vx > 3) {
      referenceError = Math.max(referenceError, Math.abs(aids.abs.referenceSpeed - vx));
    }
  }
  const cycleRate = seen.map((n, i) =>
    n > 1 ? (n - 1) / ((lastRelease[i] ?? 0) - (firstRelease[i] ?? 0)) : 0,
  );
  return { distance, longestLock, cycleRate, phases, referenceError, vehicle, aids };
}

/**
 * Heading change, rad, over `seconds` after a 90° steering input given `steerAt` seconds into a
 * full-brake stop from 50 km/h.
 */
function steerDuringStop(surface: SurfaceId, abs: boolean, steerAt: number, seconds: number) {
  const { ground, vehicle } = car(surface, 50);
  const inp = input(abs);
  const s = vehicle.state;
  while (s.time < steerAt - DT / 2) stepVehicle(vehicle, inp, DT, ground);
  const heading0 = s.heading;
  const speed0 = s.speed;
  inp.steer = STEER_90_DEG;
  while (s.time < steerAt + seconds - DT / 2) stepVehicle(vehicle, inp, DT, ground);
  return { headingChange: s.heading - heading0, speed0 };
}

describe('ABS on the assembled sedan (spec 4.5)', () => {
  describe('full brake on packed snow from 50 km/h', () => {
    const on = stop('packedSnow', 50, true);
    const off = stop('packedSnow', 50, false);

    it('cycles at 5 to 15 Hz on every wheel and never keeps a wheel locked for more than 0.2 s', () => {
      for (let i = 0; i < 4; i++) {
        expect(on.cycleRate[i], `wheel ${i}`).toBeGreaterThanOrEqual(5);
        expect(on.cycleRate[i], `wheel ${i}`).toBeLessThanOrEqual(15);
        expect(on.longestLock[i], `wheel ${i}`).toBeLessThanOrEqual(0.2);
        expect([...(on.phases[i] ?? [])].sort(), `wheel ${i}`).toEqual(
          ['build', 'hold', 'off', 'release'].sort(),
        );
      }
    });

    it('locks every wheel with ABS off (same input)', () => {
      for (let i = 0; i < 4; i++) expect(off.longestLock[i], `wheel ${i}`).toBeGreaterThan(2);
      expect(off.aids.abs.releases).toEqual([0, 0, 0, 0]);
    });

    it('tracks the car’s speed from the wheels alone, within 1.5 m/s above 3 m/s', () => {
      // The reference is built from the wheel speeds and brake pressures only (./abs). On snow it
      // runs low by up to about 1.3 m/s: the wheels never spin all the way back up to the car's
      // speed between cycles, so select-high sees the car slower than it is, a known limit of
      // estimating the speed from the wheels alone. A low reference reads the slip as smaller
      // than it is, so the wheels run a little deeper before a release (R18).
      expect(on.referenceError).toBeLessThan(1.5);
    });
  });

  describe('full brake on dry asphalt from 50 km/h', () => {
    const on = stop('dryAsphalt', 50, true);
    const off = stop('dryAsphalt', 50, false);

    it('keeps the rear wheels rolling, cycling at 5 to 15 Hz, where they lock without ABS', () => {
      // The front brakes cannot lock the front wheels on dry asphalt (spec 4.4: 1700 N·m), so ABS
      // has only the rear wheels to regulate there.
      for (const i of [2, 3]) {
        expect(off.longestLock[i], `wheel ${i}`).toBeGreaterThan(1);
        expect(on.longestLock[i], `wheel ${i}`).toBeLessThanOrEqual(0.2);
        expect(on.cycleRate[i], `wheel ${i}`).toBeGreaterThanOrEqual(5);
        expect(on.cycleRate[i], `wheel ${i}`).toBeLessThanOrEqual(15);
      }
      for (const i of [0, 1]) expect(on.longestLock[i], `wheel ${i}`).toBe(0);
    });

    it('tracks the car’s speed from the wheels alone, within 1 m/s above 3 m/s', () => {
      expect(on.referenceError).toBeLessThan(1);
    });
  });

  describe('full brake from 100 km/h', () => {
    it('on packed snow: cycles at 5 to 15 Hz on every wheel, no wheel locked over 0.2 s', () => {
      const on = stop('packedSnow', 100, true);
      for (let i = 0; i < 4; i++) {
        expect(on.cycleRate[i], `wheel ${i}`).toBeGreaterThanOrEqual(5);
        expect(on.cycleRate[i], `wheel ${i}`).toBeLessThanOrEqual(15);
        expect(on.longestLock[i], `wheel ${i}`).toBeLessThanOrEqual(0.2);
      }
    });

    it('on dry asphalt: the rear wheels cycle at 5 to 15 Hz, no wheel locked over 0.2 s', () => {
      const on = stop('dryAsphalt', 100, true);
      for (const i of [2, 3]) {
        expect(on.cycleRate[i], `wheel ${i}`).toBeGreaterThanOrEqual(5);
        expect(on.cycleRate[i], `wheel ${i}`).toBeLessThanOrEqual(15);
      }
      for (let i = 0; i < 4; i++) expect(on.longestLock[i], `wheel ${i}`).toBeLessThanOrEqual(0.2);
    });
  });

  describe('keeps the steering effective during the stop (spec 11 V4, V5; not gated here)', () => {
    it('on packed snow: a steering input mid-stop turns the car, where locked wheels barely do', () => {
      const on = steerDuringStop('packedSnow', true, 1, 1);
      const off = steerDuringStop('packedSnow', false, 1, 1);
      expect(on.speed0).toBeGreaterThan(9);
      expect(radiansToDegrees(on.headingChange)).toBeGreaterThan(5);
      expect(on.headingChange).toBeGreaterThan(2.5 * off.headingChange);
    });

    it('on dry asphalt: the same, against locked rear wheels', () => {
      const on = steerDuringStop('dryAsphalt', true, 0.5, 1);
      const off = steerDuringStop('dryAsphalt', false, 0.5, 1);
      expect(on.headingChange).toBeGreaterThan(1.5 * off.headingChange);
    });
  });

  it('prints the 50 to 0 km/h stopping distances (preview for #22, not gating)', () => {
    const lines: string[] = [];
    for (const surface of ['packedSnow', 'dryAsphalt'] as const) {
      for (const abs of [true, false]) {
        const r = stop(surface, 50, abs);
        expect(Number.isFinite(r.distance)).toBe(true);
        lines.push(`${surface} ABS ${abs ? 'on ' : 'off'}: ${r.distance.toFixed(2)} m`);
      }
    }
    // Vitest's default reporter hides console output from passing tests; stdout is shown.
    process.stdout.write(`50 to 0 km/h full brake:\n  ${lines.join('\n  ')}\n`);
  });

  describe('edge cases', () => {
    /** Sensors with the given wheel speeds, m/s, for driving `Abs` directly. */
    function sensors(speeds: number[], throttle = 0, brake = 0) {
      return {
        dt: DT,
        input: input(true, { throttle, brake }),
        wheelSpin: speeds.map((v) => v / SEDAN.rollingRadius),
        slipRatio: [0, 0, 0, 0],
        slipAngle: [0, 0, 0, 0],
        brakePressure: [0, 0, 0, 0],
        forwardSpeed: 0,
        lateralSpeed: 0,
        yawRate: 0,
        lateralAcceleration: 0,
        longitudinalAcceleration: 0,
        steeringWheelAngle: 0,
        roadWheelAngle: 0,
        yawRateTarget: 0,
      };
    }

    it('reads wheel speed without its direction, so it works when the car slides backward', () => {
      // Production wheel speed sensors do not report the direction of rotation.
      const abs = new Abs(SEDAN);
      for (let k = 0; k < 10; k++) abs.observe(sensors([-10, -10, -10, -10]));
      expect(abs.referenceSpeed).toBeCloseTo(10, 6);
    });

    it('under throttle, takes the car’s speed from the undriven wheels, not a spinning one', () => {
      const abs = new Abs(SEDAN);
      const spinning = sensors([3, 3, 3, 3], 1);
      for (let k = 0; k < 2000; k++) {
        const v = 3 + Math.min(k * DT * 10, 7);
        spinning.wheelSpin[0] = v / SEDAN.rollingRadius;
        spinning.wheelSpin[1] = v / SEDAN.rollingRadius;
        abs.observe(spinning);
      }
      expect(abs.referenceSpeed).toBeCloseTo(3, 1);
    });

    it('after a lift-off, ignores a driven wheel still spinning until it is back to road speed', () => {
      const abs = new Abs(SEDAN);
      for (let k = 0; k < 100; k++) abs.observe(sensors([20, 20, 10, 10], 1));
      expect(abs.referenceSpeed).toBeCloseTo(10, 6);
      const lifted = sensors([18, 18, 10, 10], 0, 1);
      for (let k = 0; k < 10; k++) abs.observe(lifted);
      expect(abs.referenceSpeed).toBeCloseTo(10, 6);
      const settled = sensors([10.5, 10.5, 10, 10], 0, 1);
      abs.observe(settled);
      expect(abs.referenceSpeed).toBeCloseTo(10.5, 6);
    });

    /**
     * Slips the ABS reads with every wheel rolling freely in a turn at 10 m/s and yaw rate `r`,
     * forward or backward (`sign` -1), pedal down.
     */
    function slipsInTurn(r: number, sign: number): number[] {
      const abs = new Abs(SEDAN);
      const left = [10 - (r * SEDAN.trackFront) / 2, 10 - (r * SEDAN.trackRear) / 2];
      const right = [10 + (r * SEDAN.trackFront) / 2, 10 + (r * SEDAN.trackRear) / 2];
      // Forward, a left turn (r > 0) slows the left wheels; backward, the right ones.
      const speeds =
        sign > 0 ? [left[0], right[0], left[1], right[1]] : [right[0], left[0], right[1], left[1]];
      const turning = {
        ...sensors(
          speeds.map((v) => sign * (v ?? 0)),
          0,
          1,
        ),
        yawRate: r,
      };
      const state = createVehicleState().aids;
      for (let k = 0; k < 10; k++)
        abs.update(turning, [1, 1, 1, 1], [Infinity, Infinity, Infinity, Infinity], state);
      return abs.slip;
    }

    it('in a turn, reads the inner wheels’ slower rolling as half slip at most, forward or backward', () => {
      // The sensors cannot tell which side is inner when the car may be sliding backward, so the
      // ECU splits the geometric spread r·t: every wheel reads within ±r·t/2 of its true slip.
      for (const sign of [1, -1]) {
        const slips = slipsInTurn(0.5, sign);
        const bound = (0.5 * SEDAN.trackFront) / 2 / 10 + 1e-9;
        for (let i = 0; i < 4; i++) {
          expect(
            Math.abs(slips[i] ?? 1),
            `wheel ${i}, ${sign > 0 ? 'forward' : 'backward'}`,
          ).toBeLessThanOrEqual(bound);
        }
      }
    });

    it('with a reference far too high, builds pressure on unbraked wheels within 50 ms', () => {
      const abs = new Abs(SEDAN);
      for (let k = 0; k < 10; k++) abs.observe(sensors([10, 10, 10, 10]));
      const state = createVehicleState().aids;
      const slow = sensors([4, 4, 4, 4], 0, 1);
      const demand = [1, 1, 1, 1];
      const limits = [Infinity, Infinity, Infinity, Infinity];
      for (let k = 0; k < 50; k++) abs.update(slow, demand, limits, state);
      expect(abs.referenceSpeed).toBeLessThan(4.5);
      for (let i = 0; i < 4; i++) expect(abs.target[i], `wheel ${i}`).toBeGreaterThan(0);
    });

    it('stays out of gentle braking on snow and on dry asphalt', () => {
      for (const surface of ['packedSnow', 'dryAsphalt'] as const) {
        for (const brake of [0.05, 0.1, 0.3]) {
          const { ground, vehicle } = car(surface, 70);
          const inp = input(true, { brake });
          while (vehicle.state.speed > 2) {
            stepVehicle(vehicle, inp, DT, ground);
            expect(vehicle.state.aids.abs.active, `${surface} at ${brake}`).toBe(false);
          }
        }
      }
    });

    it('placing the car again clears the ABS activity it reports', () => {
      const { ground, vehicle } = car('packedSnow', 50);
      const inp = input(true);
      for (let k = 0; k < 1000; k++) stepVehicle(vehicle, inp, DT, ground);
      expect(vehicle.state.aids.abs.active).toBe(true);
      vehicle.place({ position: ORIGIN, heading: 0, speed: 0 });
      expect(vehicle.state.aids.abs.active).toBe(false);
      expect(vehicle.state.aids.abs.phase).toEqual(['off', 'off', 'off', 'off']);
    });

    it('switched on 2 s into a locked-wheel skid, takes over at once', () => {
      const { ground, vehicle } = car('packedSnow', 50);
      const inp = input(false);
      for (let k = 0; k < 2000; k++) stepVehicle(vehicle, inp, DT, ground);
      for (const w of vehicle.state.wheels) expect(w.spinRate).toBe(0);
      inp.aids.abs = true;
      for (let k = 0; k < 20; k++) stepVehicle(vehicle, inp, DT, ground);
      expect(vehicle.state.aids.abs.wheels).toEqual([true, true, true, true]);
      for (let k = 0; k < 500; k++) stepVehicle(vehicle, inp, DT, ground);
      for (const w of vehicle.state.wheels) expect(w.spinRate).toBeGreaterThan(0);
    });
  });

  describe('off means off', () => {
    it('with ABS off, never overrides a brake and reports no activity', () => {
      const { ground, vehicle } = car('packedSnow', 50);
      const inp = input(false);
      for (let k = 0; k < 3000; k++) {
        stepVehicle(vehicle, inp, DT, ground);
        expect(vehicle.brakes.overridden).toEqual([false, false, false, false]);
        const abs = vehicle.state.aids.abs;
        expect(abs.active).toBe(false);
        expect(abs.wheels).toEqual([false, false, false, false]);
        expect(abs.phase).toEqual(['off', 'off', 'off', 'off']);
      }
    });

    it('switched off mid-stop, hands every wheel back to the pedal at once', () => {
      const { ground, vehicle } = car('packedSnow', 50);
      const inp = input(true);
      for (let k = 0; k < 1000; k++) stepVehicle(vehicle, inp, DT, ground);
      expect(vehicle.state.aids.abs.active).toBe(true);
      inp.aids.abs = false;
      stepVehicle(vehicle, inp, DT, ground);
      expect(vehicle.brakes.overridden).toEqual([false, false, false, false]);
      expect(vehicle.state.aids.abs.active).toBe(false);
      for (let k = 0; k < 1000; k++) stepVehicle(vehicle, inp, DT, ground);
      for (const w of vehicle.state.wheels) expect(w.spinRate).toBe(0);
    });

    it('lets go of every wheel when the driver releases the pedal', () => {
      const { ground, vehicle } = car('packedSnow', 50);
      const inp = input(true);
      for (let k = 0; k < 1000; k++) stepVehicle(vehicle, inp, DT, ground);
      inp.brake = 0;
      stepVehicle(vehicle, inp, DT, ground);
      expect(vehicle.brakes.overridden).toEqual([false, false, false, false]);
      expect(vehicle.state.aids.abs.phase).toEqual(['off', 'off', 'off', 'off']);
    });
  });

  it('is deterministic: the same stop twice gives bit-identical states', () => {
    const run = () => {
      const { ground, vehicle } = car('packedSnow', 50);
      const inp = input(true, { steer: STEER_90_DEG });
      const snapshots: Float64Array[] = [];
      for (let k = 0; k < 4000; k++) {
        stepVehicle(vehicle, inp, DT, ground);
        if (k % 500 === 0) snapshots.push(new Float64Array(encodeVehicleState(vehicle.state)));
      }
      return snapshots;
    };
    expect(run()).toEqual(run());
  });

  it('reuses its arrays every step (no allocation in the step)', () => {
    const { ground, aids, vehicle } = car('packedSnow', 50);
    const objects = () => [
      aids.abs.wheelSpeed,
      aids.abs.wheelAcceleration,
      aids.abs.target,
      aids.abs.regulating,
      aids.abs.releases,
      aids.demand,
      vehicle.state.aids,
      vehicle.state.aids.abs.wheels,
      vehicle.state.aids.abs.phase,
    ];
    const before = objects();
    const inp = input(true);
    for (let k = 0; k < 2000; k++) stepVehicle(vehicle, inp, DT, ground);
    objects().forEach((o, i) => expect(o).toBe(before[i]));
  });
});
