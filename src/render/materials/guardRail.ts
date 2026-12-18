/**
 * The guard rail's materials (spec 9: one module per object type; #108): a galvanised steel W-beam,
 * its two ridges drawn by a generated normal map, on darker galvanised posts. Light materials for
 * the low preset, physically based ones for medium and high (./tier.ts). Galvanised steel is a
 * metal; its metalness is kept part-way so the rail still reads under the sun and sky lights alone,
 * and picks up the sky when the scene has an environment map.
 *
 * Colours are look and feel (docs/owner-review.md, R32).
 */

import { MeshLambertMaterial, MeshStandardMaterial } from 'three';
import { cachedTexture, dataTexture, mottleMap, wBeamNormalMap } from './proceduralMaps';
import type { TieredMaterial } from './tier';

/** Galvanised steel of the beam and of the posts, sRGB. */
export const GUARD_RAIL_COLOURS = { beam: 0xbcc3ca, post: 0xa2a9b0 } as const;

function steel(colour: number, ridges: boolean): MeshStandardMaterial {
  return new MeshStandardMaterial({
    color: colour,
    metalness: 0.3,
    roughness: 0.5,
    // Zinc spangle: the roughness varies in patches.
    roughnessMap: cachedTexture('zinc', () => dataTexture(mottleMap(64, 11, 120, 70, 6), 'data')),
    ...(ridges
      ? { normalMap: cachedTexture('w-beam', () => dataTexture(wBeamNormalMap(), 'data')) }
      : {}),
    envMapIntensity: 1,
  });
}

/** The beam's and the posts' materials. */
export function guardRailMaterials(): { beam: TieredMaterial; post: TieredMaterial } {
  return {
    beam: {
      basic: new MeshLambertMaterial({ color: GUARD_RAIL_COLOURS.beam }),
      pbr: steel(GUARD_RAIL_COLOURS.beam, true),
    },
    post: {
      basic: new MeshLambertMaterial({ color: GUARD_RAIL_COLOURS.post }),
      pbr: steel(GUARD_RAIL_COLOURS.post, false),
    },
  };
}
