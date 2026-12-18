/**
 * The conifers' materials (spec 9: one module per object type; #108). The snow and the needles are
 * per-vertex colours of the tree geometry (./trees.ts) and a per-tree tint (instance colour), so the
 * material is plain: flat shaded, so each facet of a branch layer catches the light on its own.
 */

import { MeshLambertMaterial, MeshStandardMaterial } from 'three';
import type { TieredMaterial } from './tier';

/** Snow on the branches and the needles' dark green, sRGB. */
export const TREE_COLOURS = {
  snow: 0xeef3f7,
  needles: 0x1b4527,
  shadow: 0x15291b,
  trunk: 0x4a3a2e,
} as const;

export function treeMaterials(): TieredMaterial {
  return {
    basic: new MeshLambertMaterial({ vertexColors: true, flatShading: true }),
    pbr: new MeshStandardMaterial({
      vertexColors: true,
      flatShading: true,
      roughness: 0.9,
      envMapIntensity: 0.5,
    }),
  };
}
