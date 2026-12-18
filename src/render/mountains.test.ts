import type { ShaderMaterial } from 'three';
import { describe, expect, it } from 'vitest';
import {
  MOUNTAIN_CELLS,
  MOUNTAIN_FOOT_DEPTH,
  MOUNTAIN_RANGES,
  buildMountainGeometry,
  createMountains,
  faceSurface,
  rangeHeightField,
} from './mountains';
import { QUALITY_PRESETS, QUALITY_PRESET_IDS } from './quality';
import { createSky } from './sky';

const light = {
  sunDirection: { x: -0.5, y: 0.36, z: -0.7 },
  sunColour: 0xfff0dc,
  sunIntensity: 6,
  skyColour: 0xcfe0f2,
  skyIntensity: 0.5,
  horizon: 0xd9e2ea,
};

describe('distant mountains', () => {
  it('builds the same triangles from the same seeds (no Math.random)', () => {
    const a = buildMountainGeometry();
    const b = buildMountainGeometry();
    expect(a.triangles).toBe(
      MOUNTAIN_RANGES.length * MOUNTAIN_CELLS.around * MOUNTAIN_CELLS.across * 2,
    );
    expect(a.positions.length).toBe(a.triangles * 9);
    expect(Buffer.from(a.positions.buffer).equals(Buffer.from(b.positions.buffer))).toBe(true);
    expect(Buffer.from(a.albedo.buffer).equals(Buffer.from(b.albedo.buffer))).toBe(true);
  });

  it('stays far beyond every draw distance, its foot under the horizon, its peaks below the sun', () => {
    const { positions } = buildMountainGeometry();
    const farthestDraw = Math.max(
      ...QUALITY_PRESET_IDS.map((id) => QUALITY_PRESETS[id].drawDistance),
    );
    let nearest = Infinity;
    let highestAngle = -Infinity;
    let lowest = Infinity;
    for (let k = 0; k < positions.length; k += 3) {
      const x = positions[k] as number;
      const y = positions[k + 1] as number;
      const z = positions[k + 2] as number;
      const r = Math.hypot(x, z);
      nearest = Math.min(nearest, r);
      lowest = Math.min(lowest, y);
      highestAngle = Math.max(highestAngle, Math.atan2(y, r));
    }
    expect(nearest).toBeGreaterThan(5 * farthestDraw);
    expect(lowest).toBeCloseTo(-MOUNTAIN_FOOT_DEPTH, 6);
    // Under 10 degrees: a skyline, never a wall, and well below the 21-degree winter sun.
    expect((highestAngle * 180) / Math.PI).toBeLessThan(10);
    expect((highestAngle * 180) / Math.PI).toBeGreaterThan(3);
  });

  it('gives every face a unit normal pointing up, the same on its three vertices', () => {
    const { normals, triangles } = buildMountainGeometry();
    for (let t = 0; t < triangles; t++) {
      const k = t * 9;
      const [x, y, z] = [normals[k], normals[k + 1], normals[k + 2]] as number[];
      expect(Math.hypot(x as number, y as number, z as number)).toBeCloseTo(1, 5);
      expect(y).toBeGreaterThanOrEqual(0);
      expect(normals[k + 3]).toBe(x);
      expect(normals[k + 7]).toBe(y);
    }
  });

  it('emits the ranges farthest first, so nearer faces draw over the ones they hide', () => {
    const { positions, triangles } = buildMountainGeometry();
    const perRange = triangles / MOUNTAIN_RANGES.length;
    const radius = (t: number): number =>
      Math.hypot(positions[t * 9] as number, positions[t * 9 + 2] as number);
    for (let i = 1; i < MOUNTAIN_RANGES.length; i++)
      expect(radius(i * perRange)).toBeLessThan(radius((i - 1) * perRange));
    // Within a range, from the outer ring of cells to the inner one.
    expect(radius(perRange - 1)).toBeLessThan(radius(0));
  });

  it('tapers each range to its foot at both edges of its ring', () => {
    for (const range of MOUNTAIN_RANGES) {
      const field = rangeHeightField(range);
      for (let j = 0; j < 36; j++) {
        const theta = (j / 36) * 2 * Math.PI;
        expect(field(theta, range.innerRadius)).toBe(0);
        expect(field(theta, range.outerRadius)).toBe(0);
        const mid = field(theta, (range.innerRadius + range.outerRadius) / 2);
        expect(mid).toBeGreaterThan(0);
        expect(mid).toBeLessThanOrEqual(range.peakHeight);
      }
    }
  });

  it('puts snow on high, gentle faces, rock on cliffs, forest low down', () => {
    expect(faceSurface(900, 1000, 0.9)).toBe('snow');
    expect(faceSurface(900, 1000, 0.3)).toBe('rock');
    expect(faceSurface(500, 1000, 0.4)).toBe('rock');
    expect(faceSurface(100, 1000, 0.9)).toBe('forest');
  });

  it('draws as one camera-centred mesh before the sky, with no fog, shadow or culling', () => {
    const mesh = createMountains(light);
    const sky = createSky(light.sunDirection);
    expect(mesh.frustumCulled).toBe(false);
    expect(mesh.castShadow).toBe(false);
    expect(mesh.receiveShadow).toBe(false);
    expect(mesh.renderOrder).toBeLessThan(sky.mesh.renderOrder);
    expect((mesh.material as ShaderMaterial).fog).toBe(false);
    // The haze at the foot is exactly the fog's colour, so the ranges meet the fogged terrain.
    const horizon = (mesh.material as ShaderMaterial).uniforms['horizon']?.value;
    expect(horizon.getHex()).toBe(sky.horizon.getHex());
  });
});
