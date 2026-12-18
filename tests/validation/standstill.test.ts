/**
 * Spec 11 V12: a braked car stands still on a snowy grade.
 *
 * Target (docs/spec.md, section 11, V12): packed snow, 8 % grade, brake pedal 0.5 held for 60 s;
 * the car drifts under 1 cm and its speed stays under 1 mm/s throughout. Basis: numerics. A real
 * car with its brake held on a grade it can hold does not creep, so any creep would come from the
 * integration, not from the physics. The car holds the slope with friction to spare: 0.08 of its
 * weight against a friction limit near 0.38 (spec 4.3).
 *
 * The run starts from the settled start (owner-review R11 and R15): the tires are preloaded with
 * the slope's load and every wheel braked, so the target holds from the first step. Every step is
 * recorded, so "throughout" means every 1 ms sample.
 *
 * The production step is 1 ms (spec 5) and the target is checked there. The same run at 2 ms is
 * printed for information only: the model is never run at 2 ms in the app.
 */

import { describe, expect, it } from 'vitest';
import { createDriverAids } from '../../src/physics/aids/driverAids';
import type { AidSwitches } from '../../src/physics/types';
import { VEHICLE_STEP } from '../../src/physics/vehicle';
import { SEDAN } from '../../src/physics/vehicles/sedan';
import { AIDS_OFF, AIDS_ON, drift, grade, runManoeuvre, timeline } from './harness';

/** Held time, s (spec 11 V12). */
const DURATION = 60;
/** Brake pedal held, 0..1 (spec 11 V12). */
const BRAKE = 0.5;
/** Largest drift allowed, m: 1 cm (spec 11 V12). */
const MAX_DRIFT = 0.01;
/** Largest speed allowed, m/s: 1 mm/s (spec 11 V12). */
const MAX_SPEED = 0.001;

interface Held {
  /** Largest distance from the start, m. */
  maxDisplacement: number;
  /** Largest speed, m/s. */
  maxSpeed: number;
  /** Samples recorded: one per step, plus the start. */
  samples: number;
}

function hold(aids: Readonly<AidSwitches>, dt: number): Held {
  const run = runManoeuvre({
    world: grade('packedSnow', 0.08),
    input: timeline([{ at: 0, set: { brake: BRAKE } }], aids),
    aids: createDriverAids(SEDAN),
    startBrake: BRAKE,
    duration: DURATION,
    dt,
  });
  return { ...drift(run.trace), samples: run.trace.t.length };
}

function report(name: string, r: Held): void {
  process.stdout.write(
    `V12 ${name}: drift ${(r.maxDisplacement * 1000).toFixed(4)} mm, ` +
      `max speed ${(r.maxSpeed * 1000).toFixed(4)} mm/s over ${DURATION} s\n`,
  );
}

describe('V12: standstill, packed snow, 8 % grade, brake 0.5 held 60 s (spec 11)', () => {
  const on = hold(AIDS_ON, VEHICLE_STEP);
  const off = hold(AIDS_OFF, VEHICLE_STEP);
  report('aids on, 1 ms', on);
  report('aids off, 1 ms', off);
  // Information only (see the module doc).
  report('aids on, 2 ms (not the production step)', hold(AIDS_ON, 2 * VEHICLE_STEP));

  it('drifts under 1 cm and stays under 1 mm/s throughout, aids on, at 1 ms', () => {
    // Every step is recorded, so "throughout" covers each 1 ms of the run.
    expect(on.samples).toBe(Math.round(DURATION / VEHICLE_STEP) + 1);
    expect(on.maxDisplacement).toBeLessThan(MAX_DRIFT);
    expect(on.maxSpeed).toBeLessThan(MAX_SPEED);
  });

  it('drifts under 1 cm and stays under 1 mm/s throughout, aids off, at 1 ms', () => {
    // Every step is recorded, so "throughout" covers each 1 ms of the run.
    expect(off.samples).toBe(Math.round(DURATION / VEHICLE_STEP) + 1);
    expect(off.maxDisplacement).toBeLessThan(MAX_DRIFT);
    expect(off.maxSpeed).toBeLessThan(MAX_SPEED);
  });
});
