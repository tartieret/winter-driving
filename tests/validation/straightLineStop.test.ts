/**
 * Example validation test: a straight-line stop with full brakes, ABS off, on dry asphalt and on
 * packed snow. It shows the harness at work (see README.md); the V1 to V3 targets of spec 11 need
 * ABS on and come with it (#22).
 *
 * The bounds checked here are physical, not sourced targets. With the wheels braked to the limit,
 * the mean deceleration v0²/(2d) cannot exceed the tire's peak friction (spec 4.3 μ0, plus 10 %
 * for the load sensitivity of the lightly loaded rear tires, spec 4.2) times g, and it cannot fall
 * far below the friction of a fully sliding tire, the Magic Formula at κ = 1 (the 20 % margin
 * covers the brake pressure build-up and the lower load of the rear tires under braking).
 */

import { describe, expect, it } from 'vitest';
import { magicFormula, SURFACES } from '../../src/physics/surfaces';
import type { SurfaceId } from '../../src/physics/types';
import { GRAVITY, kmhToMetresPerSecond } from '../../src/physics/units';
import {
  AIDS_OFF,
  displacementFrom,
  flatPad,
  headingChange,
  runManoeuvre,
  speedAtMost,
  stoppingDistance,
  timeline,
} from './harness';

/** Full brakes the moment the speed falls to `speedKmh`, starting just above it. */
function stopFrom(surface: SurfaceId, speedKmh: number) {
  const target = kmhToMetresPerSecond(speedKmh);
  const run = runManoeuvre({
    world: flatPad(surface),
    input: timeline([{ label: 'brake', when: speedAtMost(target), set: { brake: 1 } }], AIDS_OFF),
    // Coast down from 1 % above the speed (engine braking, drag) so the brake meets it in motion.
    speed: target * 1.01,
    duration: 20,
    until: speedAtMost(0.01),
  });
  const stop = stoppingDistance(run.trace);
  if (!stop) throw new Error(`no stop on ${surface} from ${speedKmh} km/h`);
  process.stdout.write(
    `straight-line stop, ABS off, ${surface}, ${speedKmh} km/h: ` +
      `${stop.distance.toFixed(2)} m in ${stop.duration.toFixed(2)} s ` +
      `(braked at ${(stop.startSpeed * 3.6).toFixed(2)} km/h)\n`,
  );
  return { run, stop };
}

/** Sliding friction coefficient, μ0 times the longitudinal Magic Formula at κ = 1. */
function slidingMu(surface: SurfaceId): number {
  const s = SURFACES[surface];
  const { B, C, E } = s.longitudinal;
  return s.mu0 * magicFormula(1, B, C, 1, E);
}

describe('straight-line stop, full brakes, ABS off (harness example)', () => {
  const cases: [SurfaceId, number][] = [
    ['dryAsphalt', 100],
    ['dryAsphalt', 50],
    ['packedSnow', 50],
  ];
  const distances = new Map<string, number>();

  for (const [surface, speedKmh] of cases) {
    it(`stops straight on ${surface} from ${speedKmh} km/h within the tire's friction`, () => {
      const { run, stop } = stopFrom(surface, speedKmh);
      distances.set(`${surface}@${speedKmh}`, stop.distance);
      const v0 = kmhToMetresPerSecond(speedKmh);
      // The brake met the speed within one step.
      expect(stop.startSpeed).toBeCloseTo(v0, 1);
      // Straight: no yaw, no sideways drift (symmetric car, flat ground, no steering).
      expect(Math.abs(headingChange(run.trace))).toBeLessThan(1e-6);
      expect(Math.abs(displacementFrom(run.trace).left)).toBeLessThan(1e-3);
      const meanDeceleration = (v0 * v0) / (2 * stop.distance);
      expect(meanDeceleration).toBeLessThan(1.1 * SURFACES[surface].mu0 * GRAVITY);
      expect(meanDeceleration).toBeGreaterThan(0.8 * slidingMu(surface) * GRAVITY);
    });
  }

  it('needs a longer distance on snow than on dry asphalt from the same speed', () => {
    const dry = distances.get('dryAsphalt@50') ?? stopFrom('dryAsphalt', 50).stop.distance;
    const snow = distances.get('packedSnow@50') ?? stopFrom('packedSnow', 50).stop.distance;
    process.stdout.write(`snow / dry, 50 km/h, ABS off: ${(snow / dry).toFixed(2)}\n`);
    expect(snow).toBeGreaterThan(1.5 * dry);
  });
});
