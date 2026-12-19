import { describe, expect, it } from 'vitest';
import { treeModel } from '../treeSpecies';
import {
  BARK_TILE,
  branchTile,
  BRANCH_ATLAS,
  buildBranchAtlas,
  buildImpostorAtlas,
  buildTreeImages,
  CORE_TILE,
  IMPOSTOR_ATLAS,
  impostorTile,
  TREE_SPECIES,
  treeImageBuffers,
  treeModels,
  type TileRect,
  type TreeImage,
} from './treeTextures';

/** Mean of `channel` (0..3) of `bytes` over a tile, 0..1, and the share of pixels above 0.5. */
function stats(bytes: Uint8Array, width: number, tile: TileRect, channel: number) {
  let sum = 0;
  let above = 0;
  for (let y = tile.y; y < tile.y + tile.height; y++)
    for (let x = tile.x; x < tile.x + tile.width; x++) {
      const v = (bytes[4 * (y * width + x) + channel] as number) / 255;
      sum += v;
      if (v > 0.5) above++;
    }
  const n = tile.width * tile.height;
  return { mean: sum / n, share: above / n };
}

describe('tree textures', () => {
  const atlas = buildBranchAtlas();

  it('are the same bytes for the same seed, and change with it', () => {
    const again = buildBranchAtlas();
    expect(again.colour).toEqual(atlas.colour);
    expect(again.snow).toEqual(atlas.snow);
    expect(buildBranchAtlas(12).colour).not.toEqual(atlas.colour);
    expect(atlas.colour.length).toBe(4 * BRANCH_ATLAS.width * BRANCH_ATLAS.height);
  });

  it('paint each branch tile partly covered: dark green needles, ragged edges, some snow', () => {
    for (const species of TREE_SPECIES)
      for (const view of ['side', 'top'] as const) {
        const tile = branchTile(species, view);
        const alpha = stats(atlas.colour, atlas.width, tile, 3);
        // Neither empty nor a solid card: the sky shows between the needles.
        expect(alpha.share).toBeGreaterThan(0.12);
        expect(alpha.share).toBeLessThan(0.75);
        const snow = stats(atlas.snow, atlas.width, tile, 0);
        expect(snow.share).toBeGreaterThan(0.01);
        // Needles: green above red and blue, dark.
        const r = stats(atlas.colour, atlas.width, tile, 0).mean;
        const g = stats(atlas.colour, atlas.width, tile, 1).mean;
        const b = stats(atlas.colour, atlas.width, tile, 2).mean;
        expect(g).toBeGreaterThan(r);
        expect(g).toBeGreaterThan(b);
        expect(g).toBeLessThan(0.5);
      }
    // The bark is opaque, without snow.
    expect(stats(atlas.colour, atlas.width, BARK_TILE, 3).share).toBe(1);
    expect(stats(atlas.snow, atlas.width, BARK_TILE, 0).share).toBe(0);
    expect(stats(atlas.colour, atlas.width, CORE_TILE, 3).share).toBeGreaterThan(0.3);
  });

  it('lay the snow on top of the side-view branches', () => {
    for (const species of TREE_SPECIES) {
      const tile = branchTile(species, 'side');
      // Mean row of the snow and of the needles: the snow lies higher (a smaller row).
      let snowRow = 0;
      let snowSum = 0;
      let needleRow = 0;
      let needleSum = 0;
      for (let y = tile.y; y < tile.y + tile.height; y++)
        for (let x = tile.x; x < tile.x + tile.width; x++) {
          const k = 4 * (y * atlas.width + x);
          const s = (atlas.snow[k] as number) / 255;
          const a = (atlas.colour[k + 3] as number) / 255;
          snowRow += s * y;
          snowSum += s;
          needleRow += a * y;
          needleSum += a;
        }
      expect(snowRow / snowSum).toBeLessThan(needleRow / needleSum);
    }
  });

  it('draw each species impostor from its model: a crown on its axis, narrower at the top', () => {
    const models = treeModels();
    const impostors = buildImpostorAtlas(models, atlas);
    expect(impostors.colour.length).toBe(4 * IMPOSTOR_ATLAS.width * IMPOSTOR_ATLAS.height);
    for (const species of TREE_SPECIES) {
      const tile = impostorTile(species);
      const width = (image: TreeImage, row: number): number => {
        let n = 0;
        for (let x = tile.x; x < tile.x + tile.width; x++)
          if ((image.colour[4 * ((tile.y + row) * image.width + x) + 3] as number) > 127) n++;
        return n;
      };
      // Covered near the top, wider in the lower crown, and something at the foot (the trunk).
      const top = width(impostors, Math.round(tile.height * 0.1));
      const low = width(impostors, Math.round(tile.height * 0.55));
      expect(top).toBeGreaterThan(0);
      expect(low).toBeGreaterThan(top);
      expect(width(impostors, tile.height - 2)).toBeGreaterThan(0);
      // Some snow on it.
      expect(stats(impostors.snow, impostors.width, tile, 0).share).toBeGreaterThan(0.005);
    }
    expect(buildImpostorAtlas(models, atlas).colour).toEqual(impostors.colour);
  });

  it('come as one bundle with transferable buffers for the worker', () => {
    const images = buildTreeImages(treeModels());
    expect(images.branches.colour).toEqual(atlas.colour);
    const buffers = treeImageBuffers(images);
    expect(buffers).toHaveLength(4);
    expect(new Set(buffers).size).toBe(4);
    expect(treeModel('fir').indices.length).toBeGreaterThan(0);
  });
});
