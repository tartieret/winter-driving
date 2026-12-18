/**
 * Spec 11 V10: hill start on packed snow, 8 % grade, from rest.
 *
 * Target (docs/spec.md, section 11, V10): gentle throttle (0.3) with TCS on moves off; full
 * throttle with TCS off spins the front wheels past 0.3 slip and accelerates less than the gentle
 * throttle. Basis: concept drill 4, and the derived condition for pulling away at all,
 * tan θ ≤ μ·(front load share) (0.08 ≤ 0.38 × 0.61 = 0.23 on snow, spec 4.3 and 4.4).
 *
 * The second half of the target does not hold with the current snow tire: the Magic Formula
 * curve of spec 4.3 (B 5, C 2, E 1) keeps about 91 % of its peak force at full spin, so a spinning
 * tire still pulls nearly as hard as one near its peak, and full throttle gains speed faster than
 * 0.3. That test is marked as failing (`it.fails`), so it turns red when a tire calibration makes
 * it pass; it belongs to the tire calibration (spec 4.2, 4.3), not to TCS (owner-review R15, R20).
 */

import { describe, expect, it } from 'vitest';
import { createDriverAids } from '../../src/physics/aids/driverAids';
import type { AidSwitches } from '../../src/physics/types';
import { SEDAN } from '../../src/physics/vehicles/sedan';
import { displacementFrom, grade, maxAbs, runManoeuvre, timeline, type RunResult } from './harness';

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

  // Known gap, see the module doc: the snow tire keeps about 91 % of its peak at full spin.
  it.fails('full throttle with TCS off accelerates less than gentle throttle', () => {
    expect(fullOff.acceleration).toBeLessThan(gentleOn.acceleration);
  });

  it('full throttle with TCS on holds the front slip under 0.25 after the first second', () => {
    expect(fullOn.tcsActed).toBe(true);
    expect(fullOn.maxFrontSlip).toBeLessThan(0.25);
    expect(fullOn.distance).toBeGreaterThan(5);
  });
});
