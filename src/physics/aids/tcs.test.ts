import { describe, expect, it } from 'vitest';
import { encodeVehicleState } from '../../worker/stateCodec';
import { FlatGround, PlaneGround, type GroundHit, type GroundQuery } from '../ground';
import type { DriverInput, Vec3, VehicleState } from '../types';
import { createVehicle, settleVehicle, stepVehicle, VEHICLE_STEP, type Vehicle } from '../vehicle';
import { SEDAN } from '../vehicles/sedan';
import { createDriverAids, type CompositeDriverAids } from './driverAids';
import { Tcs, TCS_SLIP_THRESHOLD } from './tcs';

const ORIGIN = { x: 0, y: SEDAN.cgHeight, z: 0 };
const FL = 0;
const FR = 1;
/** The 8 % grade of spec 11 V10, rise over run. */
const GRADE = 0.08;

/** Level ground with dry asphalt under the car's left wheels and packed snow under its right. */
class SplitGround extends FlatGround {
  override castRay(origin: Vec3, dir: Vec3, maxDistance: number, out: GroundHit): boolean {
    const hit = super.castRay(origin, dir, maxDistance, out);
    // The car starts facing world -Z: its left is world -X.
    if (hit) out.surface = out.point.x < 0 ? 'dryAsphalt' : 'packedSnow';
    return hit;
  }
}

function input(tcs: boolean, partial: Partial<DriverInput> = {}, abs = true): DriverInput {
  return {
    steer: 0,
    throttle: 1,
    brake: 0,
    handbrake: false,
    aids: { abs, tcs, esc: false },
    ...partial,
  };
}

function snowGrade(): GroundQuery {
  return PlaneGround.withGrade(GRADE, 'packedSnow');
}

/** A sedan with the car's aids, settled at rest (or rolling at `speed`) on `ground`. */
function car(ground: GroundQuery, speed = 0): { vehicle: Vehicle; aids: CompositeDriverAids } {
  const aids = createDriverAids(SEDAN);
  const vehicle = createVehicle(SEDAN, { position: ORIGIN, heading: 0, speed }, aids);
  settleVehicle(vehicle, ground);
  return { vehicle, aids };
}

interface Run {
  vehicle: Vehicle;
  aids: CompositeDriverAids;
  /** Largest tire slip ratio κ' of either front wheel after `from` seconds. */
  maxFrontSlip: number;
  /** Mean of the larger front slip ratio after `from` seconds. */
  meanFrontSlip: number;
  /** Largest TCS engine torque cut seen. */
  maxCut: number;
  /** Total variation of the torque cut after `from`, sampled every 10 ms. */
  cutVariation: number;
  /** Whether the TCS state ever reported activity. */
  everActive: boolean;
  /** Per front wheel, whether TCS ever braked it. */
  braked: [boolean, boolean];
  /** Per front wheel, the brake torque integrated over the run while TCS braked it, N·m·s. */
  brakeImpulse: [number, number];
}

/** Steps `vehicle` for `duration` seconds at `dt` with a fixed input and records what TCS did. */
function drive(
  ground: GroundQuery,
  inp: DriverInput | ((t: number) => DriverInput),
  duration: number,
  options: { dt?: number; from?: number; speed?: number } = {},
): Run {
  const dt = options.dt ?? VEHICLE_STEP;
  const from = options.from ?? 1;
  const { vehicle, aids } = car(ground, options.speed);
  const steps = Math.round(duration / dt);
  const sampleEvery = Math.round(0.01 / dt);
  let maxFrontSlip = -Infinity;
  let slipSum = 0;
  let slipCount = 0;
  let maxCut = 0;
  let cutVariation = 0;
  let lastCut = Number.NaN;
  let everActive = false;
  const braked: [boolean, boolean] = [false, false];
  const brakeImpulse: [number, number] = [0, 0];
  for (let k = 1; k <= steps; k++) {
    const t = k * dt;
    const s: VehicleState = stepVehicle(
      vehicle,
      typeof inp === 'function' ? inp(t) : inp,
      dt,
      ground,
    );
    const tcs = s.aids.tcs;
    everActive ||= tcs.active;
    maxCut = Math.max(maxCut, tcs.torqueCut);
    braked[0] ||= tcs.wheels[FL];
    braked[1] ||= tcs.wheels[FR];
    if (tcs.wheels[FL]) brakeImpulse[0] += s.wheels[FL].brakeTorque * dt;
    if (tcs.wheels[FR]) brakeImpulse[1] += s.wheels[FR].brakeTorque * dt;
    if (t > from) {
      const kappa = Math.max(s.wheels[FL].slipRatio, s.wheels[FR].slipRatio);
      maxFrontSlip = Math.max(maxFrontSlip, kappa);
      slipSum += kappa;
      slipCount++;
      if (k % sampleEvery === 0) {
        if (!Number.isNaN(lastCut)) cutVariation += Math.abs(tcs.torqueCut - lastCut);
        lastCut = tcs.torqueCut;
      }
    }
  }
  return {
    vehicle,
    aids,
    maxFrontSlip,
    meanFrontSlip: slipSum / Math.max(slipCount, 1),
    maxCut,
    cutVariation,
    everActive,
    braked,
    brakeImpulse,
  };
}

describe('TCS (spec 4.5)', () => {
  describe('full throttle from rest on snow', () => {
    for (const [name, ground] of [
      ['8 % grade', snowGrade],
      ['level', () => new FlatGround(0, 'packedSnow')],
    ] as const) {
      for (const dt of [VEHICLE_STEP, 2 * VEHICLE_STEP]) {
        it(`TCS on: front slip stays under 0.25 after the first second (${name}, ${dt * 1000} ms)`, () => {
          const run = drive(ground(), input(true), 6, { dt });
          process.stdout.write(
            `TCS on, full throttle, snow ${name}, ${dt * 1000} ms: max front slip after 1 s ` +
              `${run.maxFrontSlip.toFixed(3)}, speed at 6 s ${run.vehicle.state.speed.toFixed(2)} m/s\n`,
          );
          expect(run.maxFrontSlip).toBeLessThan(0.25);
          expect(run.everActive).toBe(true);
          expect(run.maxCut).toBeGreaterThan(0.3);
          // It still pulls away.
          expect(run.vehicle.state.velocity.x).toBeGreaterThan(3);
        });

        it(`TCS off: the same input spins the front wheels past 0.3 slip (${name}, ${dt * 1000} ms)`, () => {
          const run = drive(ground(), input(false), 6, { dt });
          expect(run.maxFrontSlip).toBeGreaterThan(0.3);
          expect(run.meanFrontSlip).toBeGreaterThan(0.3);
          expect(run.everActive).toBe(false);
          expect(run.maxCut).toBe(0);
        });
      }
    }

    it('holds the slip at the threshold without oscillating, alike at 1 ms and 2 ms', () => {
      const fine = drive(snowGrade(), input(true), 6, { dt: VEHICLE_STEP, from: 1.5 });
      const coarse = drive(snowGrade(), input(true), 6, { dt: 2 * VEHICLE_STEP, from: 1.5 });
      for (const run of [fine, coarse]) {
        // The cut settles and then drifts slowly: an oscillation would add up variation fast.
        expect(run.cutVariation).toBeLessThan(0.1);
        expect(run.meanFrontSlip).toBeGreaterThan(TCS_SLIP_THRESHOLD - 0.03);
        expect(run.meanFrontSlip).toBeLessThan(TCS_SLIP_THRESHOLD + 0.03);
      }
      expect(Math.abs(fine.vehicle.state.speed - coarse.vehicle.state.speed)).toBeLessThan(0.2);
    });

    it('stays out of a gentle launch (0.3 pedal up the 8 % grade)', () => {
      const run = drive(snowGrade(), input(true, { throttle: 0.3 }), 6, { from: 0 });
      expect(run.everActive).toBe(false);
      expect(run.vehicle.state.velocity.x).toBeGreaterThan(2);
    });
  });

  describe('split surface (dry left, snow right)', () => {
    for (const abs of [true, false]) {
      it(`brakes the spinning wheel only, and pulls away faster than without TCS (ABS ${abs ? 'on' : 'off'})`, () => {
        // 2.5 s: the car then still has its left wheels on the dry side (it yaws toward the snow).
        const on = drive(new SplitGround(), input(true, {}, abs), 2.5);
        const off = drive(new SplitGround(), input(false, {}, abs), 2.5);
        expect(on.vehicle.state.position.x).toBeLessThan(0.5);
        // Mostly the snow wheel: the dry one only for some 40 ms, when both flare at the launch.
        expect(on.braked[1]).toBe(true);
        expect(on.brakeImpulse[1]).toBeGreaterThan(8 * on.brakeImpulse[0]);
        expect(on.maxFrontSlip).toBeLessThan(0.25);
        expect(off.maxFrontSlip).toBeGreaterThan(1);
        process.stdout.write(
          `Split surface, full throttle, ABS ${abs ? 'on' : 'off'}: speed at 2.5 s ` +
            `${on.vehicle.state.speed.toFixed(2)} m/s with TCS, ${off.vehicle.state.speed.toFixed(2)} without\n`,
        );
        expect(on.vehicle.state.speed).toBeGreaterThan(1.2 * off.vehicle.state.speed);
      });
    }

    it('brakes the snow wheel at part throttle too, with no torque cut while the dry wheel grips', () => {
      const run = drive(new SplitGround(), input(true, { throttle: 0.5 }), 2.5, { from: 0 });
      expect(run.braked).toEqual([false, true]);
      expect(run.maxCut).toBe(0);
    });
  });

  describe('off means off', () => {
    it('with TCS switched off: no activity, no cut, no brake on the front wheels', () => {
      const { vehicle } = car(snowGrade());
      const inp = input(false);
      for (let k = 0; k < 3000; k++) {
        const s = stepVehicle(vehicle, inp, VEHICLE_STEP, snowGrade());
        expect(s.aids.tcs.active).toBe(false);
        expect(s.aids.tcs.torqueCut).toBe(0);
        expect(s.aids.tcs.wheels).toEqual([false, false, false, false]);
        expect(vehicle.brakes.overridden[FL] || vehicle.brakes.overridden[FR]).toBe(false);
      }
    });

    it('switched off mid-intervention: the cut and the brake requests go at once', () => {
      const ground = new SplitGround();
      const { vehicle, aids } = car(ground);
      for (let k = 0; k < 1500; k++) stepVehicle(vehicle, input(true), VEHICLE_STEP, ground);
      expect(vehicle.state.aids.tcs.active).toBe(true);
      const s = stepVehicle(vehicle, input(false), VEHICLE_STEP, ground);
      expect(s.aids.tcs.enabled).toBe(false);
      expect(s.aids.tcs.active).toBe(false);
      expect(s.aids.tcs.torqueCut).toBe(0);
      expect(vehicle.brakes.overridden).toEqual([false, false, false, false]);
      expect((aids.tcs as Tcs).torqueCut).toBe(0);
    });
  });

  it('lifting the throttle ends the intervention, and the brake releases at the hydraulic rate', () => {
    const ground = new SplitGround();
    const { vehicle } = car(ground);
    for (let k = 0; k < 1500; k++) stepVehicle(vehicle, input(true), VEHICLE_STEP, ground);
    const before = vehicle.brakes.pressure[FR] ?? 0;
    expect(before).toBeGreaterThan(0.2);
    const s = stepVehicle(vehicle, input(true, { throttle: 0 }), VEHICLE_STEP, ground);
    expect(s.aids.tcs.active).toBe(false);
    expect(s.aids.tcs.torqueCut).toBe(0);
    // Full to zero takes 0.15 s (spec 4.5): one step releases 1/150 of full pressure.
    const after = vehicle.brakes.pressure[FR] ?? 0;
    expect(after).toBeLessThan(before);
    expect(before - after).toBeLessThanOrEqual(VEHICLE_STEP / 0.15 + 1e-9);
  });

  it('does not take the outer front wheel in a tight turn for a spinning one (dry, full lock)', () => {
    const run = drive(
      new FlatGround(0, 'dryAsphalt'),
      input(true, { throttle: 0.3, steer: 1 }),
      8,
      {
        from: 0,
        speed: 2,
      },
    );
    expect(run.everActive).toBe(false);
  });

  it('does not intervene on dry asphalt at part throttle in a steady curve', () => {
    const run = drive(
      new FlatGround(0, 'dryAsphalt'),
      input(true, { throttle: 0.4, steer: 0.1 }),
      8,
      {
        from: 0,
        speed: 15,
      },
    );
    expect(run.everActive).toBe(false);
  });

  it('is deterministic: the same launch twice gives bit-identical states', () => {
    const once = () => {
      const ground = new SplitGround();
      const { vehicle } = car(ground);
      const snapshots: Float64Array[] = [];
      for (let k = 0; k < 3000; k++) {
        stepVehicle(vehicle, input(true), VEHICLE_STEP, ground);
        if (k % 500 === 0) snapshots.push(new Float64Array(encodeVehicleState(vehicle.state)));
      }
      return snapshots;
    };
    expect(once()).toEqual(once());
  });

  it('reuses its arrays every step (no allocation in the step)', () => {
    const ground = new SplitGround();
    const { vehicle, aids } = car(ground);
    const tcs = aids.tcs as Tcs;
    const objects = () => [
      tcs.wheelSpeed,
      tcs.slip,
      tcs.referenceSpeed,
      tcs.brakePressure,
      vehicle.state.aids.tcs,
      vehicle.state.aids.tcs.wheels,
    ];
    const before = objects();
    for (let k = 0; k < 2000; k++) stepVehicle(vehicle, input(true), VEHICLE_STEP, ground);
    objects().forEach((o, i) => expect(o).toBe(before[i]));
  });

  it('is the car’s TCS in createDriverAids', () => {
    expect(createDriverAids(SEDAN).tcs).toBeInstanceOf(Tcs);
  });
});
