import { MeshLambertMaterial, MeshStandardMaterial } from 'three';
import { describe, expect, it } from 'vitest';
import { SURFACE_IDS } from '../../physics/types';
import {
  ROAD_ROUGHNESS,
  ROAD_TEXTURE_HEIGHT,
  ROAD_TEXTURE_WIDTH,
  buildRoadDetailNormalData,
  buildRoadTextureData,
  roadMaterial,
  roadMaterials,
} from './road';

/** Mean of one channel over the texture columns whose centre lies in [from, to] m across. */
function columnMean(data: Uint8Array, from: number, to: number, roadWidth = 7): number {
  let sum = 0;
  let n = 0;
  for (let i = 0; i < ROAD_TEXTURE_WIDTH; i++) {
    const across = ((i + 0.5) / ROAD_TEXTURE_WIDTH) * roadWidth - roadWidth / 2;
    if (across < from || across > to) continue;
    for (let j = 0; j < ROAD_TEXTURE_HEIGHT; j++) {
      sum += data[4 * (j * ROAD_TEXTURE_WIDTH + i) + 1] as number;
      n++;
    }
  }
  return sum / n / 255;
}

describe('road materials', () => {
  it('generates the same bytes for the same surface, every time', () => {
    for (const surface of SURFACE_IDS) {
      const a = buildRoadTextureData(surface);
      const b = buildRoadTextureData(surface);
      expect(b.albedo).toEqual(a.albedo);
      expect(b.roughness).toEqual(a.roughness);
      expect(buildRoadDetailNormalData(surface)).toEqual(buildRoadDetailNormalData(surface));
    }
  });

  it('polishes the wheel tracks of packed snow: glossier than the snow between them', () => {
    const { roughness } = buildRoadTextureData('packedSnow');
    // Right lane centre at -1.75 m: tracks at -2.65 m and -0.85 m, the ridge between at -1.75 m.
    const track = columnMean(roughness, -0.95, -0.75);
    const ridge = columnMean(roughness, -1.85, -1.65);
    expect(track).toBeLessThan(ridge - 0.2);
    expect(track).toBeGreaterThan(ROAD_ROUGHNESS.wheelTrack - 0.1);
  });

  it('gives dry asphalt a wet, glossier band inside the edges and a rough middle', () => {
    const { roughness } = buildRoadTextureData('dryAsphalt');
    const middle = columnMean(roughness, -1.5, -1.0);
    const wetBand = columnMean(roughness, 2.4, 2.8);
    expect(wetBand).toBeLessThan(middle - 0.15);
    expect(middle).toBeGreaterThan(0.75);
  });

  it('uses Lambert with the colour texture on the basic tier, PBR with maps on the physical tier', () => {
    for (const surface of SURFACE_IDS) {
      const basic = roadMaterial(surface, 'basic');
      expect(basic).toBeInstanceOf(MeshLambertMaterial);
      expect((basic as MeshLambertMaterial).map).not.toBeNull();
      const physical = roadMaterial(surface, 'physical') as MeshStandardMaterial;
      expect(physical).toBeInstanceOf(MeshStandardMaterial);
      expect(physical.roughnessMap).not.toBeNull();
      expect(physical.normalMap?.channel).toBe(1);
      expect(physical.map).toBe((basic as MeshLambertMaterial).map);
      expect(physical.vertexColors).toBe(true);
      // Shared: the same object for every road mesh and every call.
      expect(roadMaterial(surface, 'physical')).toBe(physical);
    }
    expect(roadMaterials('physical').map((m) => m.name)).toEqual(
      SURFACE_IDS.map((s) => `road-${s}-physical`),
    );
  });
});
