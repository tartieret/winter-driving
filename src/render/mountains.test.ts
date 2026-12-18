import type { ShaderMaterial } from 'three';
import { describe, expect, it } from 'vitest';
import {
  MOUNTAIN_CELLS,
  MOUNTAIN_FOOT_DEPTH,
  MOUNTAIN_RANGES,
  buildMountainGeometry,
  createMountains,
  dominantSurface,
  rangeHeightField,
  surfaceWeights,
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
    expect(a.indices.length).toBe(a.triangles * 3);
    // One shared grid of vertices per range: (across + 1) rings of `around` points.
    expect(a.positions.length).toBe(
      MOUNTAIN_RANGES.length * (MOUNTAIN_CELLS.across + 1) * MOUNTAIN_CELLS.around * 3,
    );
    expect(Math.max(...a.indices)).toBe(a.positions.length / 3 - 1);
    expect(Buffer.from(a.positions.buffer).equals(Buffer.from(b.positions.buffer))).toBe(true);
    expect(Buffer.from(a.normals.buffer).equals(Buffer.from(b.normals.buffer))).toBe(true);
    expect(Buffer.from(a.heightShare.buffer).equals(Buffer.from(b.heightShare.buffer))).toBe(true);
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

  it('shares smooth, unit, upward normals across the grid (no per-face mosaic)', () => {
    const { normals, indices, triangles } = buildMountainGeometry();
    for (let v = 0; v < normals.length / 3; v++) {
      const [x, y, z] = [normals[v * 3], normals[v * 3 + 1], normals[v * 3 + 2]] as number[];
      expect(Math.hypot(x as number, y as number, z as number)).toBeCloseTo(1, 5);
      expect(y).toBeGreaterThan(0);
    }
    // Neighbouring vertices lean nearly the same way: the mean angle between the normals at the
    // two ends of an edge stays small, where one normal per face jumped from face to face.
    let sum = 0;
    for (let t = 0; t < triangles; t++) {
      const a = indices[t * 3] as number;
      const b = indices[t * 3 + 1] as number;
      const dot =
        (normals[a * 3] as number) * (normals[b * 3] as number) +
        (normals[a * 3 + 1] as number) * (normals[b * 3 + 1] as number) +
        (normals[a * 3 + 2] as number) * (normals[b * 3 + 2] as number);
      sum += Math.acos(Math.min(dot, 1));
    }
    expect(((sum / triangles) * 180) / Math.PI).toBeLessThan(12);
  });

  it('emits the ranges farthest first, so nearer faces draw over the ones they hide', () => {
    const { positions, indices, triangles } = buildMountainGeometry();
    const perRange = triangles / MOUNTAIN_RANGES.length;
    const radius = (t: number): number => {
      const v = indices[t * 3] as number;
      return Math.hypot(positions[v * 3] as number, positions[v * 3 + 2] as number);
    };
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

  it('puts snow on high, gentle slopes, rock on cliffs, forest low down', () => {
    expect(dominantSurface(0.9, 0.9)).toBe('snow');
    expect(dominantSurface(0.9, 0.3)).toBe('rock');
    expect(dominantSurface(0.5, 0.4)).toBe('rock');
    expect(dominantSurface(0.1, 0.9)).toBe('forest');
    // Steeper snow clings near the summits than at the snow line.
    expect(dominantSurface(0.85, 0.75)).toBe('snow');
    expect(dominantSurface(0.5, 0.75)).toBe('rock');
  });

  it('blends the surfaces smoothly with height and slope, the noise moving the lines', () => {
    // A step of 1 % in height or slope moves a weight by at most a fifth: a blend, not a switch.
    for (let share = 0; share <= 1; share += 0.01) {
      for (let normalY = 0.2; normalY <= 1; normalY += 0.05) {
        const here = surfaceWeights(share, normalY);
        const up = surfaceWeights(share + 0.01, normalY);
        const flatter = surfaceWeights(share, normalY + 0.01);
        expect(Math.abs(up.forest - here.forest)).toBeLessThan(0.2);
        expect(Math.abs(up.snow - here.snow)).toBeLessThan(0.2);
        expect(Math.abs(flatter.snow - here.snow)).toBeLessThan(0.2);
        expect(here.forest + here.snow).toBeLessThanOrEqual(1 + 1e-9);
      }
    }
    // The noise raises and lowers the snow line (a ragged edge).
    expect(surfaceWeights(0.44, 0.9, 1).snow).toBeGreaterThan(surfaceWeights(0.44, 0.9, -1).snow);
  });

  it('draws as one camera-centred mesh after the sky, with no fog, shadow, culling or depth write', () => {
    const mesh = createMountains(light);
    const sky = createSky(light.sunDirection);
    expect(mesh.frustumCulled).toBe(false);
    expect(mesh.castShadow).toBe(false);
    expect(mesh.receiveShadow).toBe(false);
    // Over the sky (which writes no depth either), so only the painter's order decides.
    expect(mesh.renderOrder).toBeGreaterThan(sky.mesh.renderOrder);
    expect((mesh.material as ShaderMaterial).depthWrite).toBe(false);
    expect((mesh.material as ShaderMaterial).depthTest).toBe(true);
    expect((mesh.material as ShaderMaterial).fog).toBe(false);
    expect(mesh.geometry.index).not.toBeNull();
    // The haze at the foot is exactly the fog's colour, so the ranges meet the fogged terrain.
    const horizon = (mesh.material as ShaderMaterial).uniforms['horizon']?.value;
    expect(horizon.getHex()).toBe(sky.horizon.getHex());
  });
});
