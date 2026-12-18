/**
 * Lift-off oversteer on snow, ESC off and on (docs/spec.md, section 11, V8 and V9; issue #23).
 *
 * The manoeuvre: packed snow, the 100 m circle at 0.25 g, held by the closed-loop test driver
 * (./harness/driver.ts, tests only) until the car is steady. At `LIFT_AT` the driver lets go of
 * the loop and holds the steering wheel still (the fixed-steer convention of ISO 9816), lifts the
 * throttle and applies the brake at 0.3, both moving over 0.1 s (`releaseRamp`): V8's "throttle
 * lifted in 0.1 s or brake 0.3 applied", read as both at once. ABS on, TCS off.
 *
 * - **V8**, ESC off: the body slip angle exceeds 5° within 2 s of the lift. Basis: weight transfer
 *   onto the front axle, ICBC's rear-wheel skid; the thresholds are derived (spec 11). Not met
 *   with the sourced snow tire shape (`it.fails`, owner-review R26).
 * - **V9**, ESC on: the body slip angle stays under 3° and ESC brakes the outer front wheel.
 *   Source: Transport Canada, "Electronic Stability Control" (against oversteer, ESC brakes the
 *   outer front wheel).
 *
 * The lift comes once the car is steady on the circle (checked before the lift): lifting while the
 * driver still corrects its line measures that correction, not the car (owner-review R26).
 * A brake sweep (the lift alone, then brake 0.2 to 0.5) checks that ESC never leaves the car with
 * more body slip than without it.
 */

import { describe, expect, it } from 'vitest';
import { createDriverAids } from '../../src/physics/aids/driverAids';
import type { Esc } from '../../src/physics/aids/esc';
import type { VehicleState } from '../../src/physics/types';
import { GRAVITY, radiansToDegrees } from '../../src/physics/units';
import { SEDAN } from '../../src/physics/vehicles/sedan';
import {
  circlePad,
  type CirclePath,
  indexAt,
  maxAbs,
  maxBodySlip,
  movingAverage,
  pathDriver,
  runManoeuvre,
  timeline,
} from './harness';

const FL = 0;
const FR = 1;
const RL = 2;
const RR = 3;

const RADIUS = 100;
const LATERAL_G = 0.25;
/** Lift time, s: the test driver has settled the car on the circle by then. */
const LIFT_AT = 15;
/** V8's lift and brake application time, s. */
const LIFT_TIME = 0.1;
const BRAKE = 0.3;

const PROBES = {
  escFL: (s: Readonly<VehicleState>) => Number(s.aids.esc.wheels[FL]),
  escFR: (s: Readonly<VehicleState>) => Number(s.aids.esc.wheels[FR]),
  escRL: (s: Readonly<VehicleState>) => Number(s.aids.esc.wheels[RL]),
  escRR: (s: Readonly<VehicleState>) => Number(s.aids.esc.wheels[RR]),
  brakeRL: (s: Readonly<VehicleState>) => s.wheels[RL].brakeTorque,
  mu: (s: Readonly<VehicleState>) => s.aids.esc.frictionEstimate,
};

/** Seconds a 0/1 channel is on from `from`, s. */
function onTime(values: readonly number[], t: readonly number[], from = 0): number {
  let total = 0;
  for (let i = 1; i < t.length; i++) {
    if ((t[i] ?? 0) > from && values[i] === 1) total += (t[i] ?? 0) - (t[i - 1] ?? 0);
  }
  return total;
}

/** The lift-off run with ESC on or off, and the `brake` applied at the lift. */
function liftOff(esc: boolean, brake = BRAKE) {
  const speed = Math.sqrt(LATERAL_G * GRAVITY * RADIUS);
  const world = circlePad('packedSnow', RADIUS);
  const path = world.path as CirclePath;
  const base = timeline([{ at: LIFT_AT, set: { throttle: 0, brake } }], {
    abs: true,
    tcs: false,
    esc,
  });
  const input = pathDriver({
    path,
    base,
    speed: () => speed,
    release: (s) => s.time >= LIFT_AT,
    releaseRamp: LIFT_TIME,
  });
  const aids = createDriverAids(SEDAN);
  const run = runManoeuvre({
    world,
    input,
    speed,
    aids,
    duration: LIFT_AT + 4,
    probes: PROBES,
  });
  const tr = run.trace;
  // The steady state before the lift: lateral acceleration (0.5 s average) and radial error.
  const smoothed = movingAverage(tr, tr.aLat, 0.5);
  const before = indexAt(tr, LIFT_AT - 0.5);
  const radial = tr.x.map((x, i) => path.distance({ x, y: 0, z: tr.z[i] ?? 0 }) - path.radius);
  return {
    trace: tr,
    esc: aids.esc as Esc,
    lateralG: Math.abs(smoothed[before] ?? 0) / GRAVITY,
    radialError: maxAbs(tr, radial, LIFT_AT - 3, LIFT_AT),
    slipWithin2s: radiansToDegrees(maxBodySlip(tr, LIFT_AT, LIFT_AT + 2)),
    slipAfter: radiansToDegrees(maxBodySlip(tr, LIFT_AT)),
  };
}

describe('lift-off oversteer on snow, 100 m at 0.25 g (spec 11 V8, V9)', () => {
  const off = liftOff(false);
  const on = liftOff(true);

  it('lifts from a steady state: 0.25 g on the circle', () => {
    for (const run of [off, on]) {
      expect(run.lateralG).toBeGreaterThan(LATERAL_G - 0.01);
      expect(run.lateralG).toBeLessThan(LATERAL_G + 0.01);
      expect(run.radialError).toBeLessThan(0.1);
    }
  });

  // Not met (owner-review R26): with the sourced snow tire shape (C 1.3, peak 10°; Shoop and
  // Coutermarsh, SAE 2006-01-1627) the lift and the brake at 0.3 give 3.7° within 2 s, the lift
  // alone 1.5°. V8's thresholds are derived, not sourced (spec 11); R26 asks the owner to restate
  // V8 from sources. `it.fails` until then: it turns red if the model starts meeting it.
  it.fails('V8, ESC off: the body slip angle exceeds 5° within 2 s (not met, R26)', () => {
    const liftAlone = liftOff(false, 0);
    process.stdout.write(
      `V8 lift + brake ${BRAKE} in ${LIFT_TIME} s from ${off.lateralG.toFixed(3)} g, ESC off: ` +
        `body slip ${off.slipWithin2s.toFixed(2)}° within 2 s (the lift alone: ` +
        `${liftAlone.slipWithin2s.toFixed(2)}°)\n`,
    );
    expect(off.slipWithin2s).toBeGreaterThan(5);
  });

  it('V9, ESC on: the body slip angle stays under 3°, with ESC braking the outer front wheel', () => {
    const t = on.trace.t;
    const x = on.trace.extra;
    const outerFront = onTime(x.escFR ?? [], t, LIFT_AT);
    const innerFront = onTime(x.escFL ?? [], t, LIFT_AT);
    const outerRear = onTime(x.escRR ?? [], t, LIFT_AT);
    const innerRear = onTime(x.escRL ?? [], t, LIFT_AT);
    const pedalTorque = BRAKE * SEDAN.brakeTorqueMaxRear;
    const innerRearTorque = maxAbs(on.trace, x.brakeRL ?? [], LIFT_AT);
    process.stdout.write(
      `V9 lift + brake ${BRAKE}, ESC on: body slip ${on.slipAfter.toFixed(2)}° (ESC off ` +
        `${off.slipWithin2s.toFixed(2)}°); ESC brakes the outer (right) front ` +
        `${outerFront.toFixed(3)} s and releases the inner (left) rear ${innerRear.toFixed(3)} s; ` +
        `inner front ${innerFront.toFixed(3)} s, outer rear ${outerRear.toFixed(3)} s\n`,
    );
    expect(on.slipAfter).toBeLessThan(3);
    // A left circle: the outer front wheel is the right one.
    expect(outerFront).toBeGreaterThan(0.05);
    expect(innerFront).toBe(0);
    expect(outerRear).toBe(0);
    // The inner rear is only ever released: never braked harder than the driver's pedal.
    expect(innerRearTorque).toBeLessThanOrEqual(pedalTorque * (1 + 1e-9));
  });

  it('brake sweep: ESC on never ends with more body slip than ESC off', () => {
    // The lift alone and the lift with each brake level; the largest body slip after the lift.
    // ESC acts while the test driver settles the car before the lift, so the two runs reach the
    // lift a few hundredths of a degree apart; where ESC does not act after the lift the two
    // passive runs may then differ by a few hundredths too, hence `SPREAD` (degrees).
    const SPREAD = 0.05;
    const rows: string[] = [];
    for (const brake of [0, 0.2, 0.3, 0.4, 0.5]) {
      const a = brake === BRAKE ? off : liftOff(false, brake);
      const b = brake === BRAKE ? on : liftOff(true, brake);
      const outerFront = onTime(b.trace.extra.escFR ?? [], b.trace.t, LIFT_AT);
      rows.push(
        `brake ${brake.toFixed(1)}: ESC off ${a.slipAfter.toFixed(2)}° (within 2 s ` +
          `${a.slipWithin2s.toFixed(2)}°), ESC on ${b.slipAfter.toFixed(2)}° (outer front ` +
          `${outerFront.toFixed(3)} s)`,
      );
      expect(b.slipAfter).toBeLessThanOrEqual(a.slipAfter + SPREAD);
    }
    process.stdout.write(`lift-off brake sweep on snow:\n  ${rows.join('\n  ')}\n`);
  });

  it('ESC measures the snow: its friction estimate comes down near the grip the car uses', () => {
    const lowest = Math.min(...(on.trace.extra.mu ?? []));
    process.stdout.write(`lift-off on snow: lowest friction estimate ${lowest.toFixed(3)}\n`);
    expect(lowest).toBeLessThan(0.45);
    expect(lowest).toBeGreaterThan(0.2);
  });
});
