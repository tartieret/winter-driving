/**
 * Guard rails as the driver sees them (docs/spec.md, sections 6.1 and 9): a steel W-beam on posts,
 * drawn from the same pieces the Rapier world collides with (`objectShapes`,
 * src/worker/world/objects.ts), so the rail is where the car meets it. Each collider piece (at most
 * 2 m along the road, standing on the road's plane extended, R13) gets a beam along its top and a
 * post at its middle: posts about every 2 m, as on a real W-beam rail.
 *
 * The guard rail's material lives here and nowhere else (spec 9: one module per object type, so
 * the later photorealistic look, #108, replaces it in one place). Look and feel: owner-review R32.
 */

import { Group, MeshLambertMaterial } from 'three';
import { rotateVec3 } from '../physics/math';
import type { RoadGeometry } from '../scenarios/geometry';
import type { GuardRailObject, Scenario } from '../scenarios/types';
import { GUARD_RAIL_SIZE, objectShapes } from '../worker/world/objects';
import { boxInstances, type BoxInstance } from './boxInstances';

/** Galvanised steel, sRGB. */
export const GUARD_RAIL_COLOUR = 0xa9b0b6;

/** Depth of the W-beam (its height on the post), m, and its thickness, m. */
export const RAIL_BEAM = { depth: 0.32, thickness: 0.1 } as const;

/** Section of a post, m. */
export const RAIL_POST = 0.12;

/** The beam and post boxes of a scenario's guard rails: one run per rail, in scenario order. */
export function guardRailBoxes(
  scenario: Readonly<Scenario>,
  geometries: readonly RoadGeometry[],
): { beams: BoxInstance[][]; posts: BoxInstance[][] } {
  const beamRuns: BoxInstance[][] = [];
  const postRuns: BoxInstance[][] = [];
  const byRoad = new Map(geometries.map((g) => [g.road.id, g]));
  for (const object of scenario.objects) {
    if (object.kind !== 'guardRail') continue;
    const geometry = byRoad.get(object.road);
    if (!geometry) throw new Error(`guard rail on unknown road "${object.road}"`);
    const beams: BoxInstance[] = [];
    const posts: BoxInstance[] = [];
    beamRuns.push(beams);
    postRuns.push(posts);
    for (const shape of objectShapes(object as GuardRailObject, geometry)) {
      if (shape.kind !== 'cuboid') continue;
      const up = rotateVec3(shape.rotation, { x: 0, y: 1, z: 0 });
      const rise = GUARD_RAIL_SIZE.height / 2 - RAIL_BEAM.depth / 2;
      beams.push({
        centre: {
          x: shape.position.x + up.x * rise,
          y: shape.position.y + up.y * rise,
          z: shape.position.z + up.z * rise,
        },
        size: { x: RAIL_BEAM.thickness, y: RAIL_BEAM.depth, z: 2 * shape.halfExtents.z },
        rotation: shape.rotation,
      });
      posts.push({
        centre: { ...shape.position },
        size: { x: RAIL_POST, y: GUARD_RAIL_SIZE.height, z: RAIL_POST },
        rotation: shape.rotation,
      });
    }
  }
  return { beams: beamRuns, posts: postRuns };
}

/** The guard rails of a scenario as instanced meshes (an empty group when it has none). */
export function createGuardRails(
  scenario: Readonly<Scenario>,
  geometries: readonly RoadGeometry[],
): { group: Group; dispose(): void } {
  const group = new Group();
  group.name = 'guard-rails';
  const { beams, posts } = guardRailBoxes(scenario, geometries);
  const material = new MeshLambertMaterial({ color: GUARD_RAIL_COLOUR });
  const beamMeshes = boxInstances('guard-rail-beams', beams, material, true);
  const postMeshes = boxInstances('guard-rail-posts', posts, material, true);
  group.add(beamMeshes.group, postMeshes.group);
  return {
    group,
    dispose() {
      beamMeshes.dispose();
      postMeshes.dispose();
      material.dispose();
    },
  };
}
