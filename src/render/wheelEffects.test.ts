import { Quaternion, Vector3, type BufferAttribute } from 'three';
import { describe, expect, it } from 'vitest';
import type { PerWheel, SurfaceId } from '../physics/types';
import { renderSettingsFor } from './quality';
import { GENERIC_SEDAN_DIMENSIONS, SedanModel, wheelCentres } from './sedan';
import { SnowSpray } from './snowSpray';
import { WheelEffects, wheelFrame, wheelFrames, type WheelEffectsState } from './wheelEffects';

const dims = GENERIC_SEDAN_DIMENSIONS;
const centres = wheelCentres(dims);

type Wheel = WheelEffectsState['wheels'][0];

function wheel(extra: Partial<Wheel> = {}): Wheel {
  return {
    steerAngle: 0,
    spinRate: 0,
    suspensionCompression: dims.staticCompressionFront,
    slipAngle: 0,
    slipRatio: 0,
    load: 3500,
    inContact: true,
    surface: 'packedSnow' as SurfaceId,
    ...extra,
  };
}

/** The car at time `t`, heading along world -Z at `speed` m/s from z = 0, at rest height. */
function state(
  t: number,
  speed: number,
  extra: Partial<Wheel> = {},
  heading = 0,
): WheelEffectsState {
  const q = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), heading);
  const w = (rear: boolean) =>
    wheel({
      spinRate: speed / dims.tireRadius,
      suspensionCompression: rear ? dims.staticCompressionRear : dims.staticCompressionFront,
      ...extra,
    });
  return {
    time: t,
    position: { x: 0, y: dims.cgHeight, z: -speed * t },
    orientation: { x: q.x, y: q.y, z: q.z, w: q.w },
    wheels: [w(false), w(false), w(true), w(true)] as PerWheel<Wheel>,
  };
}

function laid(effects: WheelEffects): number {
  const colour = effects.tracks.mesh.geometry.getAttribute('color') as BufferAttribute;
  let n = 0;
  for (let v = 0; v < colour.count; v += 4) if (colour.getW(v) > 0) n++;
  return n;
}

const medium = renderSettingsFor('medium', 1);
const low = renderSettingsFor('low', 1);

describe('wheel effects (#108)', () => {
  it('puts each contact point on the ground under its wheel centre', () => {
    const frames = [wheelFrame(), wheelFrame(), wheelFrame(), wheelFrame()];
    wheelFrames(state(0, 0), dims, centres, frames);
    frames.forEach((f, i) => {
      expect(f.cy).toBeCloseTo(0, 9);
      expect(f.cx).toBeCloseTo(centres[i as 0].x, 9);
      expect(f.cz).toBeCloseTo(centres[i as 0].z, 9);
      expect([f.fx, f.fy, f.fz]).toEqual([
        expect.closeTo(0),
        expect.closeTo(0),
        expect.closeTo(-1),
      ]);
      expect(f.lx).toBeCloseTo(-1, 9);
    });
    // Turned a quarter left (heading +π/2), forward is world -X.
    wheelFrames(state(0, 0, {}, Math.PI / 2), dims, centres, frames);
    expect(frames[0]?.fx).toBeCloseTo(-1, 9);
    // A front wheel steered left points left of the body.
    wheelFrames(state(0, 0, { steerAngle: 0.3 }), dims, centres, frames);
    expect(frames[0]?.fx).toBeCloseTo(-Math.sin(0.3), 9);
  });

  it('lays tracks behind every wheel on snow, none on dry asphalt or in the air', () => {
    const effects = new WheelEffects(dims, centres, medium);
    for (let k = 0; k <= 60; k++) effects.update(state(k / 60, 15));
    // 15 m of travel, 0.25 m a frame: a segment per frame per wheel.
    expect(laid(effects)).toBe(4 * 59);
    const dry = new WheelEffects(dims, centres, medium);
    for (let k = 0; k <= 60; k++) dry.update(state(k / 60, 15, { surface: 'dryAsphalt' }));
    const air = new WheelEffects(dims, centres, medium);
    for (let k = 0; k <= 60; k++) air.update(state(k / 60, 15, { inContact: false }));
    expect([laid(dry), laid(air)]).toEqual([0, 0]);
  });

  it('clears on a restart (the state time going back) and on clear()', () => {
    const effects = new WheelEffects(dims, centres, medium);
    for (let k = 0; k <= 30; k++) effects.update(state(k / 60, 15));
    expect(laid(effects)).toBeGreaterThan(0);
    effects.update(state(0, 15));
    expect(laid(effects)).toBe(0);
    for (let k = 0; k <= 30; k++) effects.update(state(k / 60, 15));
    effects.clear();
    expect(laid(effects)).toBe(0);
    expect(effects.spray.count).toBe(0);
  });

  it('leaves a gap, not a bridge, across a jump forward in time (a replay scrubbed ahead)', () => {
    const effects = new WheelEffects(dims, centres, medium);
    for (let k = 0; k <= 30; k++) effects.update(state(k / 60, 15));
    const before = laid(effects);
    effects.update(state(1.5, 15));
    expect(laid(effects)).toBe(before);
    effects.update(state(1.5 + 1 / 60, 15));
    effects.update(state(1.5 + 2 / 60, 15));
    expect(laid(effects)).toBe(before + 4);
  });

  it('freezes while the state time stands still (a pause)', () => {
    const effects = new WheelEffects(dims, centres, medium);
    for (let k = 0; k <= 30; k++) effects.update(state(k / 60, 15, { slipRatio: 0.5 }));
    const count = effects.spray.count;
    for (let k = 0; k < 10; k++) effects.update(state(0.5, 15, { slipRatio: 0.5 }));
    expect(effects.spray.count).toBe(count);
  });

  it('throws more snow with wheel slip than rolling, and none at low', () => {
    const run = (extra: Partial<Wheel>, quality = medium): number => {
      const effects = new WheelEffects(dims, centres, quality);
      let total = 0;
      for (let k = 0; k <= 30; k++) {
        effects.update(state(k / 60, 10, extra));
        total += effects.spray.count;
      }
      return total;
    };
    const rolling = run({});
    // Spinning: the tread runs 8 m/s faster than the road.
    const spinning = run({ spinRate: 18 / dims.tireRadius });
    // Locked under braking: the wheel stands still on the moving road.
    const locked = run({ spinRate: 0 });
    expect(rolling).toBeGreaterThan(0);
    expect(spinning).toBeGreaterThan(2 * rolling);
    expect(locked).toBeGreaterThan(2 * rolling);
    expect(run({ spinRate: 0 }, low)).toBe(0);
  });

  it('is deterministic: the same states give the same particles', () => {
    const positions = (): number[] => {
      const effects = new WheelEffects(dims, centres, medium);
      for (let k = 0; k <= 30; k++) effects.update(state(k / 60, 10, { spinRate: 0 }));
      const p = effects.spray.points.geometry.getAttribute('position') as BufferAttribute;
      return Array.from(p.array).slice(0, 3 * effects.spray.count);
    };
    expect(positions()).toEqual(positions());
  });

  it('follows the quality preset through the car model', () => {
    const car = new SedanModel(dims);
    car.applyQuality(renderSettingsFor('high', 1));
    expect(car.effects.tracks.length).toBe(renderSettingsFor('high', 1).trackLength);
    expect(car.effects.spray.maxParticles).toBe(renderSettingsFor('high', 1).sprayParticles);
    car.applyQuality(low);
    expect(car.effects.spray.points.visible).toBe(false);
    expect(car.effects.tracks.length).toBe(low.trackLength);
    car.dispose();
  });
});

describe('snow spray (#108)', () => {
  it('keeps at most its pool, falls, fades and goes', () => {
    const spray = new SnowSpray(10);
    for (let k = 0; k < 20; k++) spray.emit(0, 0.1, 0, 0, 2, 0);
    expect(spray.count).toBe(10);
    spray.step(0.1);
    const p = spray.points.geometry.getAttribute('position') as BufferAttribute;
    const c = spray.points.geometry.getAttribute('color') as BufferAttribute;
    expect(p.getY(0)).toBeGreaterThan(0.1);
    expect(c.getW(0)).toBeLessThan(0.75);
    for (let k = 0; k < 20; k++) spray.step(0.1);
    expect(spray.count).toBe(0);
    expect(spray.points.geometry.drawRange.count).toBe(0);
  });

  it('draws nothing with an empty pool', () => {
    const spray = new SnowSpray(0);
    spray.emit(0, 0, 0, 0, 1, 0);
    expect(spray.count).toBe(0);
    expect(spray.points.visible).toBe(false);
  });
});
