/**
 * The Rapier world of a scenario (docs/spec.md, sections 4.1, 6.1 and 6.3; W4): static colliders
 * for the roads, the terrain and the objects, and the wheels' ground query as Rapier ray casts.
 *
 * Rapier is for contacts only (W4). Nothing here creates a dynamic body or applies a force: the
 * world has no gravity and only fixed colliders, and the vehicle model (src/physics/) turns what
 * the rays find into forces itself. The car's kinematic body and its collisions with the objects
 * come with #19.
 *
 * Why here and not under src/physics/: the world is built from the scenario builders
 * (src/scenarios/geometry.ts, terrain.ts) and a WebAssembly engine, and runs only in the worker
 * (and in Vitest). The vehicle model sees it only through `GroundQuery` (src/physics/ground.ts), so
 * it stays pure TypeScript with no scenario or Rapier dependency and is tested on `FlatGround`.
 *
 * The road and terrain colliders are triangle meshes built from the same arrays the renderer
 * draws (`buildRoadSurfaceMesh`, `buildTerrainMesh`, with the same patches and options), so the
 * wheels touch exactly the surface the driver sees.
 *
 * Loading. `@dimforge/rapier3d-compat` embeds its WebAssembly in the JavaScript bundle, so it loads
 * with the worker's own script: no fetch, no CDN (spec 10). It compiles under the CSP's
 * 'wasm-unsafe-eval' (netlify.toml) and in Node for Vitest.
 */

import RAPIER from '@dimforge/rapier3d-compat';
import type { Collider, RayColliderIntersection, World } from '@dimforge/rapier3d-compat';
import type { GroundHit, GroundQuery } from '../../physics/ground';
import type { BodyBox } from '../../physics/vehicles/params';
import { SEDAN_BODY_BOX } from '../../physics/vehicles/sedan';
import { SURFACE_IDS, type SurfaceId, type Vec3 } from '../../physics/types';
import {
  buildRoadGeometry,
  buildRoadSurfaceMesh,
  type RoadGeometry,
  type RoadMeshOptions,
} from '../../scenarios/geometry';
import { buildTerrainMesh } from '../../scenarios/terrain';
import type { Scenario } from '../../scenarios/types';
import { CarCollisions, type CollisionObject } from './carCollisions';
import { ALL_GROUPS, collisionGroups, GROUP_GROUND, GROUP_OBJECT } from './groups';
import { objectMass, objectShapes } from './objects';
import { TriangleLocator } from './triangleLocator';

let ready: Promise<void> | null = null;

/** Compiles Rapier's WebAssembly once; later calls return the same promise. */
export function loadRapier(): Promise<void> {
  ready ??= RAPIER.init();
  return ready;
}

export { GROUP_CAR, GROUP_GROUND, GROUP_OBJECT } from './groups';

/**
 * Plan offset of the second ray cast when the first misses, m (x and z each; see
 * `RapierGround.castRay`). Rapier stores the ray in single precision, so the offset must be at
 * least two float32 steps at the coordinates of a scenario (0.98 mm between 8 and 16 km from the
 * origin) to leave the edge; the hit is still traced to its triangle from the true ray.
 */
export const EDGE_NUDGE = 2e-3;
const groups = collisionGroups;

/** What a ground collider is, to turn a hit into a surface and a plane. */
interface GroundCollider {
  locator: TriangleLocator;
  /** Surface index (in SURFACE_IDS) per triangle, for a road; null for the terrain. */
  triangleSurfaces: Uint8Array | null;
  /** The surface of every triangle when `triangleSurfaces` is null. */
  surface: SurfaceId;
}

/** A scenario's Rapier world. Call `free` when the scenario is unloaded. */
export interface RapierWorld {
  /** The Rapier world: fixed colliders only, no gravity. */
  readonly world: World;
  /** The wheels' ground query against the roads and the terrain. */
  readonly ground: RapierGround;
  /** The objects' colliders (cones, stopped cars, guard rail pieces), in scenario order. */
  readonly objectColliders: readonly Collider[];
  /** The car body's collisions with the objects. */
  readonly collisions: CarCollisions;
  /** The road geometries, in scenario order. */
  readonly geometries: readonly RoadGeometry[];
  free(): void;
}

/**
 * Builds the Rapier world of a scenario. The scenario should have passed `validateScenario`.
 *
 * @param meshOptions road mesh options: pass the renderer's, so collider and render mesh match
 * @param bodyBox the car body's collision box (default: the sedan's)
 */
export async function createRapierWorld(
  scenario: Scenario,
  meshOptions: RoadMeshOptions = {},
  bodyBox: Readonly<BodyBox> = SEDAN_BODY_BOX,
): Promise<RapierWorld> {
  await loadRapier();
  const world = new RAPIER.World({ x: 0, y: 0, z: 0 });
  const ground = new RapierGround(world);
  const geometries = scenario.roads.map(buildRoadGeometry);

  geometries.forEach((geometry) => {
    const mesh = buildRoadSurfaceMesh(geometry, scenario.surfacePatches, meshOptions);
    ground.addMesh(mesh.positions, mesh.indices, {
      triangleSurfaces: mesh.triangleSurfaces,
      surface: geometry.road.surface,
    });
  });
  const terrain = buildTerrainMesh(
    geometries,
    scenario.terrain,
    scenario.surfacePatches,
    meshOptions,
  );
  ground.addMesh(terrain.positions, terrain.indices, {
    triangleSurfaces: null,
    surface: scenario.terrain.surface,
  });

  const byRoad = new Map(geometries.map((g) => [g.road.id, g]));
  const objectColliders: Collider[] = [];
  const collisionObjects: CollisionObject[] = [];
  for (const [index, object] of scenario.objects.entries()) {
    const geometry = byRoad.get(object.road);
    if (!geometry) throw new Error(`object on unknown road "${object.road}"`);
    for (const shape of objectShapes(object, geometry)) {
      const desc =
        shape.kind === 'cone'
          ? RAPIER.ColliderDesc.cone(shape.halfHeight, shape.radius)
          : RAPIER.ColliderDesc.cuboid(
              shape.halfExtents.x,
              shape.halfExtents.y,
              shape.halfExtents.z,
            );
      desc
        .setTranslation(shape.position.x, shape.position.y, shape.position.z)
        .setRotation(shape.rotation)
        .setCollisionGroups(groups(GROUP_OBJECT, ALL_GROUPS));
      const collider = world.createCollider(desc);
      objectColliders.push(collider);
      collisionObjects.push({ collider, kind: object.kind, index, mass: objectMass(object.kind) });
    }
  }
  const collisions = new CarCollisions(world, collisionObjects, bodyBox);

  // One step updates the broad phase so ray casts see the colliders. With no rigid body and no
  // gravity it moves nothing.
  world.step();
  return {
    world,
    ground,
    objectColliders,
    collisions,
    geometries,
    free: () => world.free(),
  };
}

/**
 * `GroundQuery` with Rapier ray casts against the roads and terrain.
 *
 * Rapier finds the nearest ground triangle along the ray. The hit is then traced to its triangle
 * (`TriangleLocator`: Rapier 0.21 does not report the triangle's index), which gives:
 * - the surface: the road triangle's surface, as the renderer paints it (`triangleSurfaces`, set at
 *   the triangle's centroid; the mesh has a row at every patch's start and end station), or the
 *   terrain's surface;
 * - the normal: the triangle's own, from its winding, so it points out of the ground (up);
 * - the point and distance: the ray's intersection with the triangle's plane, in double precision
 *   from the mesh's vertices.
 *
 * As `PlaneGround`, only the top side counts: a ray reaching a triangle from below misses.
 * Deterministic: the same world and ray give the same hit. A cast reuses its ray and result
 * records; Rapier's bindings still create a few short-lived wrappers per call (about 2.4 µs per
 * cast in Node, so four wheels at 1000 Hz cost about 1 % of a core).
 */
export class RapierGround implements GroundQuery {
  private readonly colliders = new Map<number, GroundCollider>();
  private readonly ray = new RAPIER.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: -1, z: 0 });
  private readonly target = new RAPIER.RayColliderIntersection(null as unknown as Collider, 0, {
    x: 0,
    y: 0,
    z: 0,
  });
  private readonly rayGroups = groups(GROUP_GROUND, GROUP_GROUND);
  private readonly approx: Vec3 = { x: 0, y: 0, z: 0 };
  private readonly normal: Vec3 = { x: 0, y: 1, z: 0 };
  private readonly vertex: Vec3 = { x: 0, y: 0, z: 0 };

  constructor(private readonly world: World) {}

  /** Adds a static triangle mesh to the ground (normals up). */
  addMesh(
    positions: Float32Array,
    indices: Uint32Array,
    surfaces: { triangleSurfaces: Uint8Array | null; surface: SurfaceId },
  ): Collider {
    const desc = RAPIER.ColliderDesc.trimesh(positions, indices).setCollisionGroups(
      groups(GROUP_GROUND, ALL_GROUPS),
    );
    const collider = this.world.createCollider(desc);
    this.colliders.set(collider.handle, {
      locator: new TriangleLocator(positions, indices),
      triangleSurfaces: surfaces.triangleSurfaces,
      surface: surfaces.surface,
    });
    return collider;
  }

  castRay(originWorld: Vec3, dirWorld: Vec3, maxDistance: number, out: GroundHit): boolean {
    const ray = this.ray;
    ray.origin.x = originWorld.x;
    ray.origin.y = originWorld.y;
    ray.origin.z = originWorld.z;
    ray.dir.x = dirWorld.x;
    ray.dir.y = dirWorld.y;
    ray.dir.z = dirWorld.z;
    // Rapier's distances are single precision: look a little past the end, then decide on the
    // exact plane below.
    let hit = this.rapierCast(maxDistance + 0.01);
    if (!hit) {
      // A ray exactly on an edge shared by two triangles can miss both in single precision (a
      // wheel crossing a mesh row at the wrong instant). Cast once more from a point
      // `EDGE_NUDGE` away to learn the distance; the triangle is then found from the true ray
      // (the locator's slack covers a point on an edge) and the hit measured on its exact plane,
      // so the nudge never moves the contact point.
      ray.origin.x = originWorld.x + EDGE_NUDGE;
      ray.origin.z = originWorld.z + EDGE_NUDGE;
      hit = this.rapierCast(maxDistance + 0.01);
      if (!hit) return false;
    }
    let info = this.colliders.get(hit.collider.handle);
    if (!info) return false;
    const approx = this.approx;
    approx.x = originWorld.x + dirWorld.x * hit.timeOfImpact;
    approx.y = originWorld.y + dirWorld.y * hit.timeOfImpact;
    approx.z = originWorld.z + dirWorld.z * hit.timeOfImpact;
    let triangle = info.locator.locate(approx);
    if (triangle < 0) {
      // Single precision can name the road for a point just past its edge (or the terrain for one
      // just inside): road and terrain share the seam vertex for vertex, so the other ground
      // meshes hold it. Take the one whose plane is closest in height (insertion order on a tie).
      let bestGap = Infinity;
      for (const [handle, other] of this.colliders) {
        if (handle === hit.collider.handle) continue;
        const t = other.locator.locate(approx);
        if (t >= 0 && other.locator.lastGap < bestGap) {
          bestGap = other.locator.lastGap;
          triangle = t;
          info = other;
        }
      }
      if (triangle < 0) return false;
    }
    const n = info.locator.normal(triangle, this.normal);
    // Top side only: the ray must come down onto the triangle's face.
    const approach = -(n.x * dirWorld.x + n.y * dirWorld.y + n.z * dirWorld.z);
    if (approach <= 0) return false;
    const v = info.locator.vertex(triangle, this.vertex);
    const height =
      n.x * (originWorld.x - v.x) + n.y * (originWorld.y - v.y) + n.z * (originWorld.z - v.z);
    if (height < 0) return false;
    const distance = height / approach;
    if (distance > maxDistance) return false;
    out.point.x = originWorld.x + dirWorld.x * distance;
    out.point.y = originWorld.y + dirWorld.y * distance;
    out.point.z = originWorld.z + dirWorld.z * distance;
    out.normal.x = n.x;
    out.normal.y = n.y;
    out.normal.z = n.z;
    out.distance = distance;
    out.surface = info.triangleSurfaces
      ? (SURFACE_IDS[info.triangleSurfaces[triangle] as number] as SurfaceId)
      : info.surface;
    return true;
  }

  /** Rapier's nearest ground hit along `this.ray`, or null. */
  private rapierCast(maxDistance: number): RayColliderIntersection | null {
    const world = this.world;
    return world.broadPhase.castRayAndGetNormal(
      world.narrowPhase,
      world.bodies,
      world.colliders,
      this.ray,
      maxDistance,
      true,
      undefined,
      this.rayGroups,
      undefined,
      undefined,
      undefined,
      this.target,
    );
  }
}
