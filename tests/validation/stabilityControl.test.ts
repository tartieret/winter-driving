/**
 * Electronic stability control in scripted runs (docs/spec.md, section 4.5; issue #17). ESC itself is `src/physics/aids/esc.ts`; its unit tests are next to it.
 *
 * - **Lift-off oversteer on snow** (V8 and V9) is in ./liftOff.test.ts.
 * - **Sine with dwell** on dry asphalt at 80 km/h: the steering of Canada's and the United States'
 *   ESC standard (CMVSS 126, which adopts FMVSS No. 126, S7.9: a 0.7 Hz sine with a 500 ms dwell
 *   at its second peak). Its stability criteria (S5.2.1, S5.2.2): one second after the steering
 *   ends, the yaw rate is at most 35 % of its peak after the second reversal, and at most 20 %
 *   1.75 s after; its responsiveness criterion (S5.2.3): the car has moved at least 1.83 m sideways
 *   1.07 s after the steering starts. Amplitudes of 90°, 180° and 270° at the steering wheel (the
 *   standard goes up to 6.5 times the angle for 0.3 g, at most 270°; here 0.3 g takes about 14°).
 * - **A mislabelled surface:** a road labelled dry asphalt that grips like packed snow. ESC must
 *   behave as on snow (nothing in the car reads the label to find μ) and its friction estimate
 *   must come down to the snow's grip (issue #17, "never reads the true surface friction").
 * - **Normal driving:** steady cornering below the limit, on dry and on snow, never wakes ESC.
 */

import { describe, expect, it } from 'vitest';
import { createDriverAids } from '../../src/physics/aids/driverAids';
import { SURFACES, type SurfaceParams } from '../../src/physics/surfaces';
import type { AidSwitches, DriverInput, SurfaceId, VehicleState } from '../../src/physics/types';
import { GRAVITY, kmhToMetresPerSecond } from '../../src/physics/units';
import { SEDAN } from '../../src/physics/vehicles/sedan';
import {
  circlePad,
  flatPad,
  indexAt,
  pathDriver,
  runManoeuvre,
  steerForSteeringWheelDeg,
  timeline,
  type InputSource,
} from './harness';

const FL = 0;
const FR = 1;
const RL = 2;
const RR = 3;

const switches = (esc: boolean): AidSwitches => ({ abs: true, tcs: false, esc });

/** Probes: ESC's activity per wheel, its torque cut and its friction estimate. */
const ESC_PROBES = {
  escFL: (s: Readonly<VehicleState>) => Number(s.aids.esc.wheels[FL]),
  escFR: (s: Readonly<VehicleState>) => Number(s.aids.esc.wheels[FR]),
  escRL: (s: Readonly<VehicleState>) => Number(s.aids.esc.wheels[RL]),
  escRR: (s: Readonly<VehicleState>) => Number(s.aids.esc.wheels[RR]),
  escActive: (s: Readonly<VehicleState>) => Number(s.aids.esc.active),
  mu: (s: Readonly<VehicleState>) => s.aids.esc.frictionEstimate,
};

/** Seconds a 0/1 channel is on from `from`, s (one sample per step). */
function onTime(values: readonly number[], t: readonly number[], from = 0): number {
  let total = 0;
  for (let i = 1; i < t.length; i++) {
    if ((t[i] ?? 0) > from && values[i] === 1) total += (t[i] ?? 0) - (t[i - 1] ?? 0);
  }
  return total;
}

/** Steering wheel sine with dwell (FMVSS No. 126, S7.9), starting at `start`, s. */
function sineWithDwell(amplitudeDeg: number, esc: boolean, start: number): InputSource {
  const frequency = 0.7;
  const period = 1 / frequency;
  const amplitude = steerForSteeringWheelDeg(amplitudeDeg);
  const aids = switches(esc);
  return {
    reset(): void {},
    sample(state: Readonly<VehicleState>, out: DriverInput): void {
      const t = state.time - start;
      let steer = 0;
      if (t >= 0 && t < 0.75 * period) steer = amplitude * Math.sin(2 * Math.PI * frequency * t);
      else if (t >= 0.75 * period && t < 0.75 * period + 0.5) steer = -amplitude;
      else if (t >= 0.75 * period + 0.5 && t < period + 0.5)
        steer = amplitude * Math.sin(2 * Math.PI * frequency * (t - 0.5));
      out.steer = steer;
      out.throttle = 0;
      out.brake = 0;
      out.handbrake = false;
      out.aids.abs = aids.abs;
      out.aids.tcs = aids.tcs;
      out.aids.esc = aids.esc;
    },
  };
}

const SINE_START = 1;
/** End of the sine with dwell's steering, s. */
const SINE_END = SINE_START + 1 / 0.7 + 0.5;

/** A sine with dwell from 80 km/h, ESC on (`esc`), on `surface`. */
function sineWithDwellRun(surface: SurfaceId, amplitudeDeg: number, esc = true) {
  return runManoeuvre({
    world: flatPad(surface),
    input: sineWithDwell(amplitudeDeg, esc, SINE_START),
    speed: kmhToMetresPerSecond(80),
    aids: createDriverAids(SEDAN),
    duration: SINE_END + 1.8,
    probes: ESC_PROBES,
  });
}

describe('ESC in a sine with dwell on dry asphalt, 80 km/h (CMVSS 126, FMVSS No. 126)', () => {
  const start = SINE_START;
  const steeringEnd = SINE_END;

  function sineRun(amplitudeDeg: number, esc: boolean) {
    const run = sineWithDwellRun('dryAsphalt', amplitudeDeg, esc);
    const tr = run.trace;
    // Peak yaw rate after the second steering reversal (to the right, negative).
    let peak = 0;
    for (let i = indexAt(tr, start + 0.5 / 0.7); i < indexAt(tr, steeringEnd); i++) {
      peak = Math.max(peak, -(tr.yawRate[i] ?? 0));
    }
    const at = (time: number) => -(tr.yawRate[indexAt(tr, time)] ?? 0) / peak;
    // The car starts facing world -Z with its left toward -X.
    const lateral = -(tr.x[indexAt(tr, start + 1.07)] ?? 0) + (tr.x[0] ?? 0);
    return {
      run,
      ratio1: at(steeringEnd + 1),
      ratio175: at(steeringEnd + 1.75),
      lateral,
      outerFrontLeft: onTime(tr.extra.escFL ?? [], tr.t, steeringEnd - 0.5),
    };
  }

  for (const amplitude of [90, 180, 270]) {
    it(`${amplitude}° at the steering wheel: spins with ESC off, meets the standard with ESC on`, () => {
      const off = sineRun(amplitude, false);
      const on = sineRun(amplitude, true);
      process.stdout.write(
        `sine with dwell ${amplitude}°: yaw rate at +1 s ${(off.ratio1 * 100).toFixed(0)} % ` +
          `(ESC off), ${(on.ratio1 * 100).toFixed(0)} % (ESC on); at +1.75 s ` +
          `${(on.ratio175 * 100).toFixed(0)} % (ESC on); lateral at 1.07 s ` +
          `${on.lateral.toFixed(2)} m; left front braked ${on.outerFrontLeft.toFixed(2)} s ` +
          `around the end of the dwell\n`,
      );
      expect(off.ratio1).toBeGreaterThan(0.35);
      expect(Math.abs(on.ratio1)).toBeLessThanOrEqual(0.35);
      expect(Math.abs(on.ratio175)).toBeLessThanOrEqual(0.2);
      expect(on.lateral).toBeGreaterThanOrEqual(1.83);
      // The last turn is to the right: against its oversteer ESC brakes the outer (left) front.
      expect(on.outerFrontLeft).toBeGreaterThan(0.1);
    });
  }
});

describe('ESC never reads the surface', () => {
  it('on a road labelled packed snow that grips like dry asphalt, it does exactly what it does on dry', () => {
    const dryRun = sineWithDwellRun('dryAsphalt', 180);
    const snow = SURFACES.packedSnow as SurfaceParams;
    const saved = { ...snow };
    let mislabelled: ReturnType<typeof sineWithDwellRun>;
    try {
      Object.assign(snow, SURFACES.dryAsphalt);
      mislabelled = sineWithDwellRun('packedSnow', 180);
    } finally {
      Object.assign(snow, saved);
    }
    expect(mislabelled.trace.extra).toEqual(dryRun.trace.extra);
    expect(mislabelled.trace.yawRate).toEqual(dryRun.trace.yawRate);
    // ESC acted, and its estimate never fell near the labelled surface's friction (0.38).
    expect(onTime(dryRun.trace.extra.escActive ?? [], dryRun.trace.t)).toBeGreaterThan(0.5);
    const lowest = Math.min(...(mislabelled.trace.extra.mu ?? []));
    process.stdout.write(`mislabelled road: lowest friction estimate ${lowest.toFixed(3)}\n`);
    expect(lowest).toBeGreaterThan(0.6);
    // And the label put back: real snow gives a different run.
    const real = sineWithDwellRun('packedSnow', 180);
    expect(real.trace.yawRate).not.toEqual(dryRun.trace.yawRate);
  });
});

describe('ESC leaves normal driving alone', () => {
  const cases: [SurfaceId, number, number][] = [
    ['dryAsphalt', 50, 0.7],
    ['dryAsphalt', 100, 0.5],
    ['packedSnow', 100, 0.25],
  ];
  for (const [surface, radius, g] of cases) {
    it(`steady on a ${radius} m circle at ${g} g on ${surface}`, () => {
      const speed = Math.sqrt(g * GRAVITY * radius);
      const world = circlePad(surface, radius);
      const path = world.path;
      if (!path) throw new Error('circle pad without a path');
      const run = runManoeuvre({
        world,
        input: pathDriver({ path, base: timeline([], switches(true)), speed: () => speed }),
        speed,
        aids: createDriverAids(SEDAN),
        duration: 10,
        probes: ESC_PROBES,
      });
      // After the test driver's first second of settling onto the circle.
      expect(onTime(run.trace.extra.escActive ?? [], run.trace.t, 2)).toBe(0);
    });
  }
});
