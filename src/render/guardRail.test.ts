import { InstancedMesh } from 'three';
import { describe, expect, it } from 'vitest';
import { rotateVec3 } from '../physics/math';
import { tinyScenario } from '../scenarios/examples/tiny';
import { buildRoadGeometry } from '../scenarios/geometry';
import { mountainHighway } from '../scenarios/highway';
import type { GuardRailObject } from '../scenarios/types';
import { GUARD_RAIL_SIZE, objectShapes } from '../worker/world/objects';
import { BOXES_PER_CHUNK } from './boxInstances';
import { createGuardRails, guardRailBoxes, RAIL_BEAM } from './guardRail';

describe('guard rails', () => {
  it('draws a beam and a post on every collider piece, the beam flush with the rail top', () => {
    const geometries = tinyScenario.roads.map(buildRoadGeometry);
    const rail = tinyScenario.objects.find((o) => o.kind === 'guardRail') as GuardRailObject;
    const shapes = objectShapes(rail, geometries[0] as never);
    const runs = guardRailBoxes(tinyScenario, geometries);
    const beams = runs.beams[0] ?? [];
    const posts = runs.posts[0] ?? [];
    expect(beams).toHaveLength(shapes.length);
    expect(posts).toHaveLength(shapes.length);
    shapes.forEach((shape, i) => {
      if (shape.kind !== 'cuboid') throw new Error('rail piece is a box');
      const beam = beams[i];
      const post = posts[i];
      if (!beam || !post) throw new Error('missing box');
      const up = rotateVec3(shape.rotation, { x: 0, y: 1, z: 0 });
      const topOf = (c: { x: number; y: number; z: number }, h: number) =>
        c.x * up.x + c.y * up.y + c.z * up.z + h / 2;
      const railTop = topOf(shape.position, GUARD_RAIL_SIZE.height);
      expect(topOf(beam.centre, RAIL_BEAM.depth)).toBeCloseTo(railTop, 9);
      expect(topOf(post.centre, post.size.y)).toBeCloseTo(railTop, 9);
      expect(beam.size.z).toBeCloseTo(2 * shape.halfExtents.z, 12);
      expect(post.centre).toEqual(shape.position);
    });
  });

  it('chunks the highway rails into instanced meshes, each with its own bounds', () => {
    const geometries = mountainHighway.roads.map(buildRoadGeometry);
    const rails = createGuardRails(mountainHighway, geometries);
    const { beams } = guardRailBoxes(mountainHighway, geometries);
    const meshes: InstancedMesh[] = [];
    rails.group.traverse((o) => {
      if (o instanceof InstancedMesh) meshes.push(o);
    });
    const total = beams.reduce((n, run) => n + run.length, 0);
    expect(meshes.reduce((n, m) => n + m.count, 0)).toBe(2 * total);
    const chunks = beams.reduce((n, run) => n + Math.ceil(run.length / BOXES_PER_CHUNK), 0);
    expect(meshes.length).toBe(2 * chunks);
    for (const m of meshes) {
      expect(m.boundingSphere?.radius ?? Infinity).toBeLessThan(150);
    }
    rails.dispose();
  });
});
