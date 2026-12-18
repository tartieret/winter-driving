import { describe, expect, it } from 'vitest';
import { BARK_TILE, branchTile, CORE_TILE } from './materials/treeTextures';
import {
  branchesInWhorl,
  SPECIES_SHAPES,
  TREE_MAX_RADIUS,
  TREE_SPECIES,
  treeModel,
  triangleCount,
} from './treeSpecies';

describe('tree species models', () => {
  it('are deterministic for a seed', () => {
    for (const species of TREE_SPECIES) {
      expect(treeModel(species, 3)).toEqual(treeModel(species, 3));
      expect(treeModel(species, 3).positions).not.toEqual(treeModel(species, 4).positions);
    }
  });

  it('stand one height tall on the origin, within the impostor tile, a few hundred triangles each', () => {
    for (const species of TREE_SPECIES) {
      const m = treeModel(species);
      let maxY = -Infinity;
      let minY = Infinity;
      for (let i = 0; i < m.positions.length; i += 3) {
        const r = Math.hypot(m.positions[i] as number, m.positions[i + 2] as number);
        expect(r).toBeLessThanOrEqual(TREE_MAX_RADIUS + 1e-6);
        maxY = Math.max(maxY, m.positions[i + 1] as number);
        minY = Math.min(minY, m.positions[i + 1] as number);
      }
      expect(maxY).toBeCloseTo(1, 2);
      expect(minY).toBeLessThan(0);
      // Only the lowest branch tips reach into the ground.
      expect(minY).toBeGreaterThan(-0.2);
      expect(triangleCount(m)).toBeGreaterThan(100);
      expect(triangleCount(m)).toBeLessThan(500);
      expect(m.colours.length).toBe(m.positions.length);
      expect(m.normals.length).toBe(m.positions.length);
      expect(m.uvs.length / 2).toBe(m.positions.length / 3);
    }
  });

  it('map every vertex into its species tiles, the bark or the core', () => {
    for (const species of TREE_SPECIES) {
      const tiles = [branchTile(species, 'side'), branchTile(species, 'top'), BARK_TILE, CORE_TILE];
      const m = treeModel(species);
      for (let i = 0; i < m.uvs.length; i += 2) {
        const u = m.uvs[i] as number;
        const v = m.uvs[i + 1] as number;
        const inside = tiles.some(
          (t) => u >= t.u0 - 1e-6 && u <= t.u1 + 1e-6 && v >= t.v0 - 1e-6 && v <= t.v1 + 1e-6,
        );
        expect(inside).toBe(true);
      }
    }
  });

  it('turn the flat cards face up, so their snow shows from above only', () => {
    for (const species of TREE_SPECIES) {
      const m = treeModel(species);
      const top = branchTile(species, 'top');
      let flat = 0;
      for (let t = 0; t < m.indices.length; t += 3) {
        const [a, b, c] = [0, 1, 2].map((k) => m.indices[t + k] as number) as [
          number,
          number,
          number,
        ];
        if ((m.uvs[2 * a] as number) < top.u0 - 1e-6 || (m.snowFaces[a] as number) !== 0) continue;
        if (
          (m.uvs[2 * a + 1] as number) < top.v0 - 1e-6 ||
          (m.uvs[2 * a + 1] as number) > top.v1 + 1e-6
        )
          continue;
        const p = (i: number): number[] => [0, 1, 2].map((k) => m.positions[3 * i + k] as number);
        const [pa, pb, pc] = [p(a), p(b), p(c)];
        const e1 = pb.map((x, k) => x - (pa[k] as number));
        const e2 = pc.map((x, k) => x - (pa[k] as number));
        const ny = (e1[2] as number) * (e2[0] as number) - (e1[0] as number) * (e2[2] as number);
        expect(ny).toBeGreaterThan(0);
        flat++;
      }
      // One flat card (two triangles) per branch, more branches in the lower whorls.
      const shape = SPECIES_SHAPES[species];
      expect(flat).toBeGreaterThan(2 * shape.whorls * shape.branchesPerWhorl);
      expect(flat).toBeLessThanOrEqual(
        2 * shape.whorls * (shape.branchesPerWhorl + shape.lowerExtra),
      );
    }
  });

  it('give the lodgepole pine a bare trunk below a high crown, the spruce and fir a crown to the ground', () => {
    expect(SPECIES_SHAPES.pine.crownBase).toBeGreaterThan(0.3);
    expect(SPECIES_SHAPES.spruce.crownBase).toBeLessThan(0.1);
    expect(SPECIES_SHAPES.fir.crownBase).toBeLessThan(0.1);
    // The fir is the narrowest spire.
    expect(SPECIES_SHAPES.fir.radius).toBeLessThan(SPECIES_SHAPES.spruce.radius);
  });

  it('give the lower whorls more branches than the upper ones, so the crowns read full', () => {
    for (const species of TREE_SPECIES) {
      const shape = SPECIES_SHAPES[species];
      expect(branchesInWhorl(shape, 0)).toBe(shape.branchesPerWhorl + shape.lowerExtra);
      expect(branchesInWhorl(shape, 0.5)).toBe(shape.branchesPerWhorl);
      expect(branchesInWhorl(shape, 1)).toBe(shape.branchesPerWhorl);
    }
    // The spruce's crown base reaches at least a fifth of the tree's height from the trunk.
    const spruce = SPECIES_SHAPES.spruce;
    expect(spruce.radius * spruce.profile(0)).toBeGreaterThan(0.2);
  });
});
