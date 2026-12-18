/**
 * Material tiers of the car and the roadside objects (#108): each object type's material module
 * builds a light material and a physically based one, and the quality preset picks which one the
 * meshes draw with (`QualityPreset.materialTier`, src/render/quality.ts). The meshes carry both
 * in their `userData`, so a preset change swaps them in one pass over the scene graph, without
 * rebuilding any geometry. A material that is never drawn is never compiled.
 */

import { Mesh, type Material, type Object3D } from 'three';

/**
 * `basic`: Lambert or a cheap standard material, no generated maps (the low preset).
 * `pbr`: standard or physical materials with generated maps, lit by the environment map when the
 * scene has one (medium and high).
 */
export type MaterialTier = 'basic' | 'pbr';

/** The two materials of one part, one per tier. */
export interface TieredMaterial {
  readonly basic: Material;
  readonly pbr: Material;
}

/** The tier meshes start with before a preset is applied (the default preset's, medium). */
export const DEFAULT_MATERIAL_TIER: MaterialTier = 'pbr';

const KEY = 'tieredMaterial';

/** Gives `mesh` both materials of `tiered` and draws it with the one of `tier`. */
export function useTieredMaterial(
  mesh: Mesh,
  tiered: TieredMaterial,
  tier: MaterialTier = DEFAULT_MATERIAL_TIER,
): Mesh {
  mesh.userData[KEY] = tiered;
  mesh.material = tiered[tier];
  return mesh;
}

/** Switches every mesh under `root` that has tiered materials to the materials of `tier`. */
export function applyMaterialTier(root: Object3D, tier: MaterialTier): void {
  root.traverse((node) => {
    const tiered = node.userData[KEY] as TieredMaterial | undefined;
    if (tiered && node instanceof Mesh) node.material = tiered[tier];
  });
}

/** Frees both materials of each tiered part (not the textures, which are shared and cached). */
export function disposeTiered(...parts: readonly TieredMaterial[]): void {
  for (const part of parts) {
    part.basic.dispose();
    part.pbr.dispose();
  }
}
