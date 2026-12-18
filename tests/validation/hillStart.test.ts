/**
 * Spec 11 V10: hill start on packed snow, 8 % grade, from rest.
 *
 * Target (docs/spec.md, section 11, V10): gentle throttle (0.3) with TCS on moves off; full
 * throttle with TCS off spins the front wheels past 0.3 slip and accelerates less than the gentle
 * throttle. Basis: concept drill 4, and the derived condition for pulling away at all,
 * tan θ ≤ μ·(front load share) (0.08 ≤ 0.38 × 0.61 = 0.23 on snow, spec 4.3 and 4.4).
 *
 * The "lower acceleration" half of the target does not hold, and the published measurements say
 * it should not be forced: the snow tire's Magic Formula curve (spec 4.3, B 5, C 2, E 1) keeps
 * about 91 % of its peak force at full spin, and measured drive and brake slip curves of winter
 * tires on packed snow are flat or still rising past the peak, not falling:
 * - S. A. Shoop, "Three Approaches to Winter Traction Testing", CRREL Report 93-9, 1993
 *   (https://apps.dtic.mil/sti/pdfs/ADA276484.pdf): on medium-packed snow "the snow tire shows no
 *   initial peak and maintained a high traction coefficient (even increasing slightly)" at high
 *   slip (figure 3); the snow test sections gave "gently decreasing" and "relatively flat" curves
 *   (figures 5d, 5e).
 * - J. Svendenius, Validation of the Brush Model towards VTI-measurement data recorded in Arjeplog
 *   2006, Lund University, TFRT-7617, 2007 (https://lup.lub.lu.se/search/files/4590032/8627412.pdf),
 *   section 2.3: for winter and studded tires on snow there is "no particular force peak".
 * A spinning tire on packed snow therefore still pulls about as hard as one at its peak, so full
 * throttle climbs at least as fast as gentle throttle, in the model as on the road. That test stays
 * marked as failing (`it.fails`), so it turns red if a calibration ever bends the snow curve to
 * pass it. Owner-review R26 and decision W17 propose restating V10's second half from these sources
 * (pending owner review): spinning the front wheels costs steering, which is what ICBC warns about
 * ("Accelerate gently. Sudden starts can send a vehicle into a skid or cause the wheels to spin.",
 * Learn to Drive Smart, chapter 8, https://icbc.com/assets/en/78p0sfcDF4A7jbd0zXgpB3/drivers8.pdf).
 * The last test measures that proposed restatement.
 */

import { describe, expect, it } from 'vitest';
import { createDriverAids } from '../../src/physics/aids/driverAids';
import type { AidSwitches } from '../../src/physics/types';
import { SEDAN } from '../../src/physics/vehicles/sedan';
import {
  displacementFrom,
  grade,
  headingChange,
  maxAbs,
  runManoeuvre,
  steerForRoadWheelAngle,
  timeline,
  type RunResult,
} from './harness';

/** Run length, s: long enough for the car to settle into its climb. */
const DURATION = 8;

function hillStart(throttle: number, tcs: boolean): RunResult {
  const aids: AidSwitches = { abs: true, tcs, esc: false };
  return runManoeuvre({
    world: grade('packedSnow', 0.08),
    input: timeline([{ at: 0, set: { throttle } }], aids),
    aids: createDriverAids(SEDAN),
    duration: DURATION,
    recordEvery: 10,
    probes: {
      // The larger tire slip ratio κ' of the two front (driven) wheels.
      frontSlip: (s) => Math.max(s.wheels[0].slipRatio, s.wheels[1].slipRatio),
      tcsActive: (s) => (s.aids.tcs.active ? 1 : 0),
    },
  });
}

interface Measured {
  /** Uphill progress after `DURATION`, m. */
  distance: number;
  /** Mean acceleration over the run, m/s² (speed at the end over the run time). */
  acceleration: number;
  /** Largest front slip ratio after the first second. */
  maxFrontSlip: number;
  /** Whether TCS acted at any time. */
  tcsActed: boolean;
}

function measure(run: RunResult): Measured {
  const t = run.trace;
  const front = t.extra.frontSlip ?? [];
  return {
    distance: displacementFrom(t).forward,
    acceleration: (t.vLong[t.vLong.length - 1] ?? 0) / DURATION,
    maxFrontSlip: maxAbs(t, front, 1),
    tcsActed: maxAbs(t, t.extra.tcsActive ?? []) > 0,
  };
}

function report(name: string, m: Measured): void {
  process.stdout.write(
    `V10 ${name}: ${m.distance.toFixed(1)} m in ${DURATION} s, mean acceleration ` +
      `${m.acceleration.toFixed(3)} m/s², max front slip after 1 s ${m.maxFrontSlip.toFixed(3)}, ` +
      `TCS ${m.tcsActed ? 'acted' : 'idle'}\n`,
  );
}

/** Road-wheel angle of the proposed steering check, rad: 5°, a gentle lane-keeping input. */
const STEER_ANGLE = (5 * Math.PI) / 180;
/** When the steering goes in, s: the car is climbing, with the wheels spinning if they will. */
const STEER_AT = 3;
/** Length of the steering run, s. */
const STEER_DURATION = 6;
/**
 * Proposed bound (owner-review R26, W17, pending owner review): with the front wheels spinning, the
 * same steering turns the car by under this share of what it does with the wheels gripping.
 */
const SPIN_STEER_SHARE = 0.85;

/** Heading change, rad, from `STEER_AT` to the end, after a 5° road-wheel steer during a climb. */
function climbTurn(throttle: number, tcs: boolean): number {
  const aids: AidSwitches = { abs: true, tcs, esc: false };
  const run = runManoeuvre({
    world: grade('packedSnow', 0.08),
    input: timeline(
      [
        { at: 0, set: { throttle } },
        { at: STEER_AT, set: { steer: steerForRoadWheelAngle(STEER_ANGLE) }, ramp: 0.2 },
      ],
      aids,
    ),
    aids: createDriverAids(SEDAN),
    duration: STEER_DURATION,
    recordEvery: 10,
  });
  return headingChange(run.trace, STEER_AT);
}

describe('V10: hill start, packed snow, 8 % grade (spec 11)', () => {
  const gentleOn = measure(hillStart(0.3, true));
  const fullOff = measure(hillStart(1, false));
  const fullOn = measure(hillStart(1, true));
  report('gentle throttle 0.3, TCS on', gentleOn);
  report('full throttle, TCS off', fullOff);
  report('full throttle, TCS on', fullOn);

  it('gentle throttle (0.3) with TCS on moves off', () => {
    expect(gentleOn.distance).toBeGreaterThan(5);
    expect(gentleOn.acceleration).toBeGreaterThan(0);
  });

  it('full throttle with TCS off spins the front wheels past 0.3 slip', () => {
    expect(fullOff.maxFrontSlip).toBeGreaterThan(0.3);
    expect(fullOff.tcsActed).toBe(false);
  });

  // Not met, and the sources say it should not be (module doc; owner-review R26, W17): measured
  // drive-slip curves of winter tires on packed snow are flat or rising past the peak (Shoop,
  // CRREL 93-9, 1993, figures 3, 5d, 5e; Svendenius 2007, section 2.3).
  it.fails('full throttle with TCS off accelerates less than gentle throttle', () => {
    expect(fullOff.acceleration).toBeLessThan(gentleOn.acceleration);
  });

  // Proposed restatement of V10's second half (owner-review R26, W17, pending owner review): a
  // spinning front tire spends its grip driving and has little left to steer with (combined slip,
  // friction ellipse, spec 4.2; Pacejka, Tire and Vehicle Dynamics, 3rd ed., chapter 4), the skid
  // risk ICBC names (module doc). Measured with the steering at 5° from 3 s, ESC off.
  it('proposed: full throttle with TCS off turns less for the same steering (R26)', () => {
    const turnGentle = climbTurn(0.3, true);
    const turnSpin = climbTurn(1, false);
    const turnFullTcs = climbTurn(1, true);
    const deg = (r: number) => ((r * 180) / Math.PI).toFixed(1);
    process.stdout.write(
      `V10 proposed steering check, 5° road wheel from ${STEER_AT} s: gentle TCS on ` +
        `${deg(turnGentle)}°, full TCS off ${deg(turnSpin)}°, full TCS on ${deg(turnFullTcs)}°\n`,
    );
    expect(turnSpin).toBeLessThan(SPIN_STEER_SHARE * turnGentle);
    expect(turnSpin).toBeLessThan(SPIN_STEER_SHARE * turnFullTcs);
  });

  it('full throttle with TCS on holds the front slip under 0.25 after the first second', () => {
    expect(fullOn.tcsActed).toBe(true);
    expect(fullOn.maxFrontSlip).toBeLessThan(0.25);
    expect(fullOn.distance).toBeGreaterThan(5);
  });
});
