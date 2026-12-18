/**
 * Many boxes drawn as instanced meshes, in chunks: what the guard rails (./guardRail.ts) and the
 * bridge (./bridge.ts) are made of. A unit box is scaled, turned and placed per instance. The
 * boxes come in runs (one guard rail, one bridge: consecutive boxes along the road), and each run
 * is split into chunks of at most `BOXES_PER_CHUNK`, each its own `InstancedMesh` with its own
 * bounding sphere, so Three.js skips the chunks out of view or
 * beyond the far plane instead of drawing a whole 9 km highway's rails every frame.
 *
 * Geometry only: each object type builds its own materials in its own module under ./materials
 * (spec 9, #108), one per quality tier (./materials/tier.ts). The unit box's faces map the full
 * texture each, so a map that varies along v (the W-beam's ridges) runs up every side face.
 */

import { BoxGeometry, Group, InstancedMesh, Matrix4, Quaternion, Vector3 } from 'three';
import type { Quat, Vec3 } from '../physics/types';
import { useTieredMaterial, type TieredMaterial } from './materials/tier';

/** Boxes per chunk: about 130 m of guard rail (2 m pieces). */
export const BOXES_PER_CHUNK = 64;

/** One box: its centre, full size (x across, y up, z along, in its own frame) and rotation. */
export interface BoxInstance {
  centre: Vec3;
  size: Vec3;
  rotation: Quat;
}

/**
 * A group of chunked instanced meshes, one unit box geometry shared by all (disposed with the
 * group by the caller through `dispose`). A chunk never spans two runs.
 */
export function boxInstances(
  name: string,
  runs: readonly (readonly BoxInstance[])[],
  material: TieredMaterial,
  castShadow: boolean,
): { group: Group; dispose(): void } {
  const group = new Group();
  group.name = name;
  const geometry = new BoxGeometry(1, 1, 1);
  const matrix = new Matrix4();
  const position = new Vector3();
  const rotation = new Quaternion();
  const scale = new Vector3();
  let chunk = 0;
  for (const boxes of runs) {
    for (let first = 0; first < boxes.length; first += BOXES_PER_CHUNK) {
      const count = Math.min(BOXES_PER_CHUNK, boxes.length - first);
      const mesh = new InstancedMesh(geometry, material.pbr, count);
      useTieredMaterial(mesh, material);
      mesh.name = `${name}-${chunk++}`;
      for (let i = 0; i < count; i++) {
        const box = boxes[first + i] as BoxInstance;
        position.set(box.centre.x, box.centre.y, box.centre.z);
        rotation.set(box.rotation.x, box.rotation.y, box.rotation.z, box.rotation.w);
        scale.set(box.size.x, box.size.y, box.size.z);
        mesh.setMatrixAt(i, matrix.compose(position, rotation, scale));
      }
      mesh.instanceMatrix.needsUpdate = true;
      mesh.computeBoundingSphere();
      mesh.castShadow = castShadow;
      mesh.receiveShadow = true;
      group.add(mesh);
    }
  }
  return { group, dispose: () => geometry.dispose() };
}
