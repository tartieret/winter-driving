import { MeshLambertMaterial, MeshStandardMaterial } from 'three';
import { describe, expect, it } from 'vitest';
import type { TerrainMesh } from '../../scenarios/terrain';
import {
  PLOWED_FAR,
  PLOWED_NEAR,
  SPARKLE_DENSITY,
  buildTerrainMapData,
  terrainColours,
  terrainMaterial,
} from './terrain';

/** A terrain of vertices on a line away from the road edge, every 0.25 m. */
function strip(count: number): TerrainMesh {
  const positions = new Float32Array(3 * count);
  const edgeDistances = new Float32Array(count);
  for (let v = 0; v < count; v++) {
    positions[3 * v] = 10;
    positions[3 * v + 2] = 0.25 * v;
    edgeDistances[v] = 0.25 * v;
  }
  return {
    positions,
    indices: new Uint32Array(0),
    edgeDistances,
    roadIndices: new Uint16Array(count),
    stations: new Float32Array(count),
  };
}

describe('terrain materials', () => {
  it('greys the plowed snow next to the road and keeps the snowfield near white', () => {
    const terrain = strip(40);
    const white = new Float32Array(3 * 40).fill(1);
    const colours = terrainColours(terrain, white);
    expect(terrainColours(terrain, white)).toEqual(colours);
    for (let v = 0; v < 40; v++) {
      const d = 0.25 * v;
      const r = colours[3 * v] as number;
      if (d <= PLOWED_NEAR) expect(r).toBeLessThan(0.9);
      if (d >= PLOWED_FAR) expect(r).toBeGreaterThan(0.9);
      expect(r).toBeLessThanOrEqual(1);
    }
    // The shade multiplies in: half the shade colour gives half the colour.
    const half = terrainColours(terrain, new Float32Array(3 * 40).fill(0.5));
    for (let k = 0; k < colours.length; k++)
      expect(half[k]).toBeCloseTo((colours[k] as number) / 2, 6);
  });

  it('generates deterministic maps, finer with sparkle facets at the high preset', () => {
    const plain = buildTerrainMapData(false);
    expect(buildTerrainMapData(false)).toEqual(plain);
    const sparkle = buildTerrainMapData(true);
    expect(sparkle.size).toBeGreaterThan(plain.size);
    // Facets: texels much glossier than any of the plain snow.
    const glossy = (d: Uint8Array) => {
      let n = 0;
      for (let k = 1; k < d.length; k += 4) if ((d[k] as number) < 40) n++;
      return n;
    };
    expect(glossy(plain.roughness)).toBe(0);
    const share = glossy(sparkle.roughness) / (sparkle.size * sparkle.size);
    expect(share).toBeGreaterThan(SPARKLE_DENSITY / 2);
    expect(share).toBeLessThan(SPARKLE_DENSITY * 2);
  });

  it('keeps flat-shaded Lambert snow on the basic tier and PBR snow on the physical tier', () => {
    const basic = terrainMaterial('basic', false) as MeshLambertMaterial;
    expect(basic).toBeInstanceOf(MeshLambertMaterial);
    expect(basic.flatShading).toBe(true);
    const physical = terrainMaterial('physical', false) as MeshStandardMaterial;
    expect(physical).toBeInstanceOf(MeshStandardMaterial);
    expect(physical.normalMap).not.toBeNull();
    expect(physical.flatShading).toBe(false);
    const sparkle = terrainMaterial('physical', true) as MeshStandardMaterial;
    expect(sparkle).not.toBe(physical);
    const width = (m: MeshStandardMaterial): number =>
      (m.normalMap?.image as { width: number } | undefined)?.width ?? 0;
    expect(width(sparkle)).toBeGreaterThan(width(physical));
    expect(terrainMaterial('physical', false)).toBe(physical);
  });
});
