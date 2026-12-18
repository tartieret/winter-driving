import { Color, type ShaderMaterial, type Vector2 } from 'three';
import { describe, expect, it } from 'vitest';
import { CLOUDS, SUN_DISC, acesFilmic, createSky } from './sky';

const sun = { x: -0.5, y: 0.36, z: -0.7 };

describe('sky', () => {
  it('starts without clouds and shows them when the preset asks', () => {
    const sky = createSky(sun);
    const { uniforms } = sky.mesh.material as ShaderMaterial;
    expect(uniforms['clouds']?.value).toBe(0);
    sky.setClouds(true);
    expect(uniforms['clouds']?.value).toBe(1);
    sky.setClouds(false);
    expect(uniforms['clouds']?.value).toBe(0);
  });

  it('drifts the clouds slowly with time, wrapping the clock before precision suffers', () => {
    const sky = createSky(sun);
    const offset = (sky.mesh.material as ShaderMaterial).uniforms['cloudOffset']?.value as Vector2;
    sky.setTime(0);
    expect(offset.length()).toBe(0);
    sky.setTime(100);
    expect(offset.x).toBeCloseTo(CLOUDS.drift[0] * 100, 9);
    expect(offset.y).toBeCloseTo(CLOUDS.drift[1] * 100, 9);
    sky.setTime(4100);
    expect(offset.x).toBeCloseTo(CLOUDS.drift[0] * 100, 6);
  });

  it('draws a sun disc a little larger than the real one and far brighter than white', () => {
    expect(SUN_DISC.radius).toBeGreaterThan(0.0047);
    expect(SUN_DISC.radius).toBeLessThan(0.02);
    expect(SUN_DISC.brightness).toBeGreaterThan(10);
    const { uniforms } = createSky(sun).mesh.material as ShaderMaterial;
    expect(uniforms['sunCos']?.value).toBeCloseTo(Math.cos(SUN_DISC.radius), 12);
  });

  it("ports three's ACES Filmic curve: mid grey, black and a bright white", () => {
    // At an exposure of 0.6 a grey of 1 enters the curve at 1 (both matrices' rows sum to about 1):
    // (1 * 1.0245786 - 0.000090537) / (0.983729 + 0.432951 + 0.238081).
    const grey = acesFilmic(new Color(1, 1, 1), 0.6);
    for (const v of [grey.r, grey.g, grey.b]) expect(v).toBeCloseTo(0.6191, 4);
    const black = acesFilmic(new Color(0, 0, 0), 0.8);
    expect([black.r, black.g, black.b]).toEqual([0, 0, 0]);
    const white = acesFilmic(new Color(100, 100, 100), 0.8);
    for (const v of [white.r, white.g, white.b]) expect(v).toBeGreaterThan(0.99);
  });
});
