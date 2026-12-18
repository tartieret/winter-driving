/**
 * Lift-off oversteer on snow, ESC off and on (docs/spec.md, section 11, V8 and V9; issue #23).
 *
 * The manoeuvre: packed snow, the 100 m circle at 0.25 g, held by the closed-loop test driver
 * (./harness/driver.ts, tests only) until the car is steady. At the lift time the driver lets go
 * of the loop and holds the steering wheel still (the fixed-steer convention of ISO 9816), lifts
 * the throttle and, in the braked runs, applies the brake, both moving over 0.1 s
 * (`releaseRamp`). ABS on, TCS off. The lift alone (V8) comes at `V8_LIFT_AT`, with a control run
 * that holds the throttle; the braked runs (V8's sweep, V9) at `LIFT_AT`.
 *
 * - **V8**, ESC off (restated, decisions W18): ISO 9816's method adapted to packed snow (the
 *   standard runs on a dry surface from about 4 m/s²). The lift alone makes the car tuck in, in its
 *   characteristic values: yaw velocity ratio at t0 + 1 s above 1 and the body slip growing in the
 *   tail-out direction (t0 + 1 s values averaged over ±0.1 s, steady values over t0 - 1.3 s to
 *   t0 - 0.3 s, ISO 9816). Adding the brake (ISO 7975, braking in a turn) moves the tail more
 *   than the lift alone. Basis: weight transfer onto the front axle, ICBC's rear-wheel skid. No
 *   magnitude is asserted: no lift-off measurement on packed snow was found (W18).
 * - **V9**, ESC on: the body slip angle stays under 3° and ESC brakes the outer front wheel.
 *   Source: Transport Canada, "Electronic Stability Control" (against oversteer, ESC brakes the
 *   outer front wheel).
 *
 * The lift comes once the car is steady on the circle (checked before the lift): lifting while the
 * driver still corrects its line measures that correction, not the car (owner-review R27).
 * A brake sweep (the lift alone, then brake 0.2 to 0.5) checks that braking moves the tail more
 * than the lift alone (V8) and that ESC never leaves the car with more body slip than without it.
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
  indexRange,
  type InputSource,
  type Trace,
} from './harness';

const FL = 0;
const FR = 1;
const RL = 2;
const RR = 3;

const RADIUS = 100;
const LATERAL_G = 0.25;
/** Lift time, s: the test driver has settled the car on the circle by then. */
const LIFT_AT = 15;
/**
 * V8's lift-alone time, s: later, so the closed-loop driver has stopped drifting (by 15 s the body
 * slip still moves by about 0.06° across ISO's steady window, half the lift's effect; PR #110).
 */
const V8_LIFT_AT = 25;
/** V8's lift and brake application time, s. */
const LIFT_TIME = 0.1;
const BRAKE = 0.3;

/** Mean of `values` over [from, to], s. */
function meanOver(trace: Trace, values: readonly number[], from: number, to: number): number {
  const [a, b] = indexRange(trace, from, to);
  let sum = 0;
  for (let i = a; i < b; i++) sum += values[i] ?? 0;
  return sum / (b - a);
}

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

/**
 * ISO 9816's characteristic values at t_n = t0 + 1 s (ISO 9816:2006, 9.4): steady values averaged
 * over t0 - 1.3 s to t0 - 0.3 s, values at t_n averaged over t_n ± 0.1 s. The yaw velocity ratio
 * divides the yaw rate at t_n by the reference yaw rate v(t_n) / R0, R0 the steady path radius.
 * `tailOutWithin2s` is the largest body slip with the tail-out sign (opposite to the yaw rate)
 * over ISO's observation period up to t0 + 2 s, degrees.
 */
function iso9816(tr: Trace, liftAt: number) {
  const yawSteady = meanOver(tr, tr.yawRate, liftAt - 1.3, liftAt - 0.3);
  const radius0 = meanOver(tr, tr.vLong, liftAt - 1.3, liftAt - 0.3) / yawSteady;
  const yawAt1s = meanOver(tr, tr.yawRate, liftAt + 0.9, liftAt + 1.1);
  const vAt1s = meanOver(tr, tr.vLong, liftAt + 0.9, liftAt + 1.1);
  const tailOut = -Math.sign(yawSteady);
  const [a, b] = indexRange(tr, liftAt, liftAt + 2);
  let tailOutWithin2s = 0;
  for (let i = a; i < b; i++)
    tailOutWithin2s = Math.max(tailOutWithin2s, tailOut * (tr.bodySlip[i] ?? 0));
  return {
    yawSteady,
    slipSteady: radiansToDegrees(meanOver(tr, tr.bodySlip, liftAt - 1.3, liftAt - 0.3)),
    slipAt1s: radiansToDegrees(meanOver(tr, tr.bodySlip, liftAt + 0.9, liftAt + 1.1)),
    yawRatioAt1s: yawAt1s / (vAt1s / radius0),
    tailOutWithin2s: radiansToDegrees(tailOutWithin2s),
  };
}

/**
 * The lift-off run with ESC on or off, and the `brake` applied at the lift at `liftAt`, s. With
 * `hold`, the control run: the driver lets go of the loop and holds the steering at `liftAt` as in
 * the lift, but keeps the throttle at its last value and does not brake.
 */
function liftOff(esc: boolean, brake = BRAKE, { liftAt = LIFT_AT, hold = false } = {}) {
  const speed = Math.sqrt(LATERAL_G * GRAVITY * RADIUS);
  const world = circlePad('packedSnow', RADIUS);
  const path = world.path as CirclePath;
  const base = timeline(hold ? [] : [{ at: liftAt, set: { throttle: 0, brake } }], {
    abs: true,
    tcs: false,
    esc,
  });
  const driver = pathDriver({
    path,
    base,
    speed: () => speed,
    release: (s) => s.time >= liftAt,
    releaseRamp: LIFT_TIME,
  });
  let held = 0;
  const input: InputSource = {
    reset: () => driver.reset(),
    sample(state, out) {
      driver.sample(state, out);
      if (!hold) return;
      if (state.time < liftAt) held = out.throttle;
      else {
        out.throttle = held;
        out.brake = 0;
      }
    },
  };
  const aids = createDriverAids(SEDAN);
  const run = runManoeuvre({
    world,
    input,
    speed,
    aids,
    duration: liftAt + 4,
    probes: PROBES,
  });
  const tr = run.trace;
  // The steady state before the lift: lateral acceleration (0.5 s average) and radial error.
  const smoothed = movingAverage(tr, tr.aLat, 0.5);
  const before = indexAt(tr, liftAt - 0.5);
  const radial = tr.x.map((x, i) => path.distance({ x, y: 0, z: tr.z[i] ?? 0 }) - path.radius);
  return {
    trace: tr,
    esc: aids.esc as Esc,
    lateralG: Math.abs(smoothed[before] ?? 0) / GRAVITY,
    radialError: maxAbs(tr, radial, liftAt - 3, liftAt),
    slipWithin2s: radiansToDegrees(maxBodySlip(tr, liftAt, liftAt + 2)),
    ...iso9816(tr, liftAt),
    slipAfter: radiansToDegrees(maxBodySlip(tr, liftAt)),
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

  it('V8, ESC off: the lift alone tucks the car in (ISO 9816), against a held-throttle control', () => {
    const opts = { liftAt: V8_LIFT_AT };
    const lift = liftOff(false, 0, opts);
    const control = liftOff(false, 0, { ...opts, hold: true });
    const growth = (r: typeof lift) => Math.abs(r.slipAt1s) - Math.abs(r.slipSteady);
    process.stdout.write(
      `V8 lift in ${LIFT_TIME} s at ${V8_LIFT_AT} s from ${lift.lateralG.toFixed(3)} g, ESC off: ` +
        `yaw velocity ratio at 1 s ${lift.yawRatioAt1s.toFixed(3)} (held throttle ` +
        `${control.yawRatioAt1s.toFixed(3)}), body slip ${lift.slipSteady.toFixed(2)}° -> ` +
        `${lift.slipAt1s.toFixed(2)}° at 1 s (held throttle ${control.slipSteady.toFixed(2)}° -> ` +
        `${control.slipAt1s.toFixed(2)}°)\n`,
    );
    // ISO 9816's steady state before the lift (path radius within 2 m), here far tighter.
    for (const r of [lift, control]) {
      expect(r.radialError).toBeLessThan(0.1);
      expect(Math.abs(r.lateralG - LATERAL_G)).toBeLessThan(0.01);
    }
    expect(lift.yawRatioAt1s).toBeGreaterThan(1);
    // Tail-out: the body slip has the sign opposite to the yaw rate, and grows.
    expect(Math.sign(lift.slipSteady)).toBe(-Math.sign(lift.yawSteady));
    expect(Math.sign(lift.slipAt1s)).toBe(Math.sign(lift.slipSteady));
    expect(growth(lift)).toBeGreaterThan(0);
    // The lift, not the test driver's drift or the release of the loop, does it: both values move
    // more than with the throttle held.
    expect(lift.yawRatioAt1s).toBeGreaterThan(control.yawRatioAt1s);
    expect(growth(lift)).toBeGreaterThan(growth(control));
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

  it('brake sweep: braking moves the tail more than the lift alone (V8), and ESC on never ends with more body slip than ESC off (V9)', () => {
    // The lift alone and the lift with each brake level; the largest body slip after the lift.
    // ESC acts while the test driver settles the car before the lift, so the two runs reach the
    // lift a few hundredths of a degree apart; where ESC does not act after the lift the two
    // passive runs may then differ by a few hundredths too, hence `SPREAD` (degrees).
    const SPREAD = 0.05;
    const rows: string[] = [];
    const liftAlone = liftOff(false, 0).tailOutWithin2s;
    for (const brake of [0, 0.2, 0.3, 0.4, 0.5]) {
      const a = brake === BRAKE ? off : liftOff(false, brake);
      const b = brake === BRAKE ? on : liftOff(true, brake);
      const outerFront = onTime(b.trace.extra.escFR ?? [], b.trace.t, LIFT_AT);
      rows.push(
        `brake ${brake.toFixed(1)}: ESC off ${a.slipAfter.toFixed(2)}° (within 2 s ` +
          `${a.slipWithin2s.toFixed(2)}°, tail-out ${a.tailOutWithin2s.toFixed(2)}°), ESC on ${b.slipAfter.toFixed(2)}° (outer front ` +
          `${outerFront.toFixed(3)} s)`,
      );
      expect(b.slipAfter).toBeLessThanOrEqual(a.slipAfter + SPREAD);
      // V8 (ISO 7975): any brake added to the lift moves the tail out more than the lift alone,
      // over ISO's 2 s observation period.
      if (brake > 0) expect(a.tailOutWithin2s).toBeGreaterThan(liftAlone);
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
