import RAPIER from '@dimforge/rapier3d-compat';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RigidBody } from '../../physics/body';
import { FlatGround, PlaneGround, groundHit, type GroundQuery } from '../../physics/ground';
import { quatFromAxisAngle } from '../../physics/math';
import { Suspension } from '../../physics/suspension';
import { SEDAN, SEDAN_CHASSIS } from '../../physics/vehicles/sedan';
import { GRAVITY } from '../../physics/units';
import { roadSurfacePoint, sampleRoad, type RoadGeometry } from '../../scenarios/geometry';
import { TINY_ROAD_LENGTH, tinyScenario } from '../../scenarios/examples/tiny';
import type { Road, Scenario, SurfacePatch } from '../../scenarios/types';
import { validateScenario } from '../../scenarios/validate';
import { createRapierWorld, loadRapier, type RapierWorld } from './rapierWorld';

const DT = 0.001; // production step, s (spec 5)
const down = { x: 0, y: -1, z: 0 };

/** A straight road from the origin toward world -Z (heading 0), with a scenario around it. */
function straightScenario(
  grade = 0,
  patches: SurfacePatch[] = [],
  objects: Scenario['objects'] = [],
): Scenario {
  const road: Road = {
    id: 'main',
    start: { position: { x: 0, y: 0, z: 0 }, heading: 0 },
    segments: [{ kind: 'straight', length: 200, grade, bank: 0, width: 7 }],
    surface: 'packedSnow',
  };
  const scenario: Scenario = {
    ...tinyScenario,
    roads: [road],
    terrain: { seed: 7, extent: 30, snowbankHeight: 0.6, surface: 'packedSnow', bridges: [] },
    surfacePatches: patches,
    objects,
    scenery: { shaded: [] },
  };
  expect(validateScenario(scenario).ok).toBe(true);
  return scenario;
}

/** The tiny scenario with its road started at (x, 0, z) instead of the origin. */
function tinyAt(x: number, z: number): Scenario {
  const road = tinyScenario.roads[0] as Road;
  const scenario: Scenario = {
    ...tinyScenario,
    roads: [{ ...road, start: { ...road.start, position: { x, y: 0, z } } }],
  };
  expect(validateScenario(scenario).ok).toBe(true);
  return scenario;
}

/** The sedan at rest above (0, ·, z), level, CG at its static height above `groundY`. */
function makeCar(z: number, groundY = 0): { body: RigidBody; suspension: Suspension } {
  const body = new RigidBody(SEDAN.mass, SEDAN_CHASSIS.inertia);
  body.position.y = groundY + SEDAN.cgHeight;
  body.position.z = z;
  return { body, suspension: new Suspension(SEDAN_CHASSIS) };
}

/** Body and suspension only (no tires): suspension forces, gravity, integration. */
function settle(car: ReturnType<typeof makeCar>, ground: GroundQuery, seconds: number): void {
  for (let i = 0; i < Math.round(seconds / DT); i++) {
    car.body.clearForces();
    car.suspension.update(car.body, ground);
    car.body.integrate(DT);
  }
}

const worlds: RapierWorld[] = [];
async function build(scenario: Scenario): Promise<RapierWorld> {
  const w = await createRapierWorld(scenario);
  worlds.push(w);
  return w;
}

beforeAll(async () => {
  await loadRapier();
});

afterAll(() => {
  for (const w of worlds) w.free();
});

describe('Rapier in Node', () => {
  it('loads the pinned version from the bundled WebAssembly', () => {
    expect(RAPIER.version()).toBe('0.21.0');
  });

  it('reports the triangle face, not its index, as a trimesh hit feature (why TriangleLocator)', () => {
    // If a Rapier upgrade starts reporting the triangle index, the locator could go.
    const world = new RAPIER.World({ x: 0, y: 0, z: 0 });
    const v = new Float32Array([0, 0, 0, 0, 0, -2, -4, 0, 0, -4, 0, -2]);
    world.createCollider(RAPIER.ColliderDesc.trimesh(v, new Uint32Array([0, 1, 3, 0, 3, 2])));
    world.step();
    const ray = new RAPIER.Ray({ x: -3.5, y: 1, z: -0.2 }, down); // over triangle 1
    expect(world.castRayAndGetNormal(ray, 5, true)?.featureId).toBe(0);
    world.free();
  });
});

describe('the Rapier world', () => {
  it("holds fixed colliders and the car's kinematic body only, with no gravity (W4)", async () => {
    const w = await build(tinyScenario);
    // The car's body: kinematic, so Rapier never moves it with a force (#19).
    expect(w.world.bodies.len()).toBe(1);
    w.world.bodies.forEach((body) => expect(body.isKinematic()).toBe(true));
    expect(w.world.gravity).toEqual({ x: 0, y: 0, z: 0 });
    // Two road and terrain meshes plus a cone, a stopped car and the guard rail's pieces, and the
    // car's box.
    expect(w.objectColliders.length).toBeGreaterThan(2);
    expect(w.world.colliders.len()).toBe(2 + w.objectColliders.length + 1);
  });

  it('places the objects where the wheel rays do not see them', async () => {
    const w = await build(tinyScenario);
    const hit = groundHit();
    // Straight down through the cone at station 60, offset 3 (+ left = -x on heading 0).
    const origin = { x: -3, y: 2, z: -60 };
    expect(w.ground.castRay(origin, down, 5, hit)).toBe(true);
    expect(hit.point.y).toBeCloseTo(0, 6); // the road under the cone
    // An unfiltered Rapier ray stops on the cone first.
    const any = w.world.castRay(new RAPIER.Ray(origin, down), 5, true);
    expect(w.objectColliders.map((c) => c.handle)).toContain(any?.collider.handle);
    expect(any?.timeOfImpact).toBeCloseTo(2 - 0.71, 3); // the cone's tip, 71 cm up
  });
});

describe('RapierGround.castRay', () => {
  it('hits a level road with an upward normal and the exact distance', async () => {
    const w = await build(straightScenario());
    const hit = groundHit();
    expect(w.ground.castRay({ x: 1.2, y: 0.8, z: -73.3 }, down, 1, hit)).toBe(true);
    expect(hit.distance).toBeCloseTo(0.8, 12);
    expect(hit.point).toEqual({ x: 1.2, y: 0, z: -73.3 });
    expect(hit.normal).toEqual({ x: 0, y: 1, z: 0 });
    expect(hit.surface).toBe('packedSnow');
  });

  it('misses beyond the maximum distance, from below and pointing away', async () => {
    const w = await build(straightScenario());
    const hit = groundHit();
    expect(w.ground.castRay({ x: 0, y: 0.8, z: -50 }, down, 0.79, hit)).toBe(false);
    expect(w.ground.castRay({ x: 0, y: -0.1, z: -50 }, { x: 0, y: 1, z: 0 }, 5, hit)).toBe(false);
    expect(w.ground.castRay({ x: 0, y: 0.5, z: -50 }, { x: 0, y: 1, z: 0 }, 5, hit)).toBe(false);
  });

  it('follows a grade: height, tilted normal and a slanted ray', async () => {
    const grade = 0.08;
    const w = await build(straightScenario(grade));
    const hit = groundHit();
    // 120 m along the road (world -Z), 8 % up: 9.6 m.
    expect(w.ground.castRay({ x: -1, y: 11, z: -120 }, down, 3, hit)).toBe(true);
    expect(hit.point.y).toBeCloseTo(9.6, 4);
    const k = Math.hypot(1, grade);
    expect(hit.normal.x).toBeCloseTo(0, 6);
    expect(hit.normal.y).toBeCloseTo(1 / k, 6);
    expect(hit.normal.z).toBeCloseTo(grade / k, 6);
    // A ray along the normal of a car pitched up the grade: distance = height above the plane.
    const dir = { x: 0, y: -1 / k, z: -grade / k };
    const origin = { x: 0.5, y: 0.08 * 100 + 0.4 * k, z: -100 };
    expect(w.ground.castRay(origin, dir, 1, hit)).toBe(true);
    expect(hit.distance).toBeCloseTo(0.4, 4);
  });

  it('reports the terrain and its surface beside the road, nothing beyond it', async () => {
    const w = await build({
      ...straightScenario(),
      terrain: { seed: 7, extent: 30, snowbankHeight: 0.6, surface: 'dryAsphalt', bridges: [] },
    });
    const hit = groundHit();
    // 1.8 m beyond the left edge (x = -3.5 - 1.8): on the snowbank.
    expect(w.ground.castRay({ x: -5.3, y: 3, z: -100 }, down, 5, hit)).toBe(true);
    expect(hit.surface).toBe('dryAsphalt');
    expect(hit.point.y).toBeGreaterThan(0.3);
    expect(hit.normal.y).toBeGreaterThan(0.99);
    expect(w.ground.castRay({ x: -3.5 - 40, y: 50, z: -100 }, down, 100, hit)).toBe(false);
  });

  it('gives the same hits in two worlds built from the same scenario', async () => {
    const a = await build(tinyScenario);
    const b = await build(tinyScenario);
    const ha = groundHit();
    const hb = groundHit();
    for (let i = 0; i < 200; i++) {
      const origin = { x: -8 + (i % 17), y: 3, z: -i };
      const dir = { x: 0.1 * Math.sin(i), y: -1, z: 0.1 * Math.cos(i) };
      const len = Math.hypot(dir.x, dir.y, dir.z);
      dir.x /= len;
      dir.y /= len;
      dir.z /= len;
      const okA = a.ground.castRay(origin, dir, 10, ha);
      expect(b.ground.castRay(origin, dir, 10, hb)).toBe(okA);
      if (okA) expect(hb).toEqual(ha);
    }
  });
});

describe('the road/terrain seam', () => {
  // Rapier is single precision: far from the origin it can name the road collider for a point a
  // fraction of a millimetre past the road's edge. The wheel must still find the ground there.
  const sweep = async (x0: number, z0: number): Promise<number> => {
    const w = await build(tinyAt(x0, z0));
    const geometry = w.geometries[0] as RoadGeometry;
    const hit = groundHit();
    const origin = { x: 0, y: 0, z: 0 };
    let misses = 0;
    let rays = 0;
    for (let station = 1; station < TINY_ROAD_LENGTH - 1; station += 1.37) {
      const sample = sampleRoad(geometry, station);
      for (const edge of [-3.5, 3.5])
        for (let k = -200; k <= 200; k++) {
          // Every 10 µm across a ±2 mm band on each edge.
          roadSurfacePoint(sample, edge + k * 1e-5, origin);
          origin.y += 0.5;
          rays++;
          if (!w.ground.castRay(origin, down, 1, hit)) misses++;
          else expect(Math.abs(hit.distance - 0.5)).toBeLessThan(2e-3);
        }
    }
    expect(rays).toBeGreaterThan(50_000);
    return misses;
  };

  it('never loses a wheel ray across the seam at the origin', async () => {
    expect(await sweep(0, 0)).toBe(0);
  });

  it('never loses a wheel ray across the seam 12.7 km from the origin, at (9000, -9000)', async () => {
    expect(await sweep(9000, -9000)).toBe(0);
  });
});

describe('surface patches', () => {
  // Dry right half from station 40 to 80 on a packed snow road.
  const dryRight: SurfacePatch = {
    road: 'main',
    stationStart: 40,
    stationEnd: 80,
    offsetMin: -3.5,
    offsetMax: 0,
    surface: 'dryAsphalt',
  };

  it('reports the surface on each side of a patch boundary', async () => {
    const w = await build(straightScenario(0, [dryRight]));
    const hit = groundHit();
    const at = (station: number, offset: number): string => {
      // Offset + left = world -x on heading 0.
      expect(w.ground.castRay({ x: -offset, y: 1, z: -station }, down, 2, hit)).toBe(true);
      return hit.surface;
    };
    expect(at(39.95, -1.75)).toBe('packedSnow');
    expect(at(40.05, -1.75)).toBe('dryAsphalt');
    expect(at(79.95, -1.75)).toBe('dryAsphalt');
    expect(at(80.05, -1.75)).toBe('packedSnow');
    expect(at(60, -0.05)).toBe('dryAsphalt');
    expect(at(60, 0.05)).toBe('packedSnow');
  });

  it('gives each wheel of the sedan the surface under it across the boundary', async () => {
    const w = await build(straightScenario(0, [dryRight]));
    // Car facing -Z with its CG at station 40.5: the front axle (1.05 m ahead) is on the patch's
    // stations, the rear axle (1.65 m behind) before it. Right wheels at offset -0.78 (dry side).
    const car = makeCar(-40.5);
    car.suspension.measure(car.body, w.ground);
    const surfaces = car.suspension.corners.map((c) => c.surface);
    // FL, FR, RL, RR
    expect(surfaces).toEqual(['packedSnow', 'dryAsphalt', 'packedSnow', 'packedSnow']);
    expect(car.suspension.corners.every((c) => c.inContact)).toBe(true);
  });
});

describe('the sedan on a Rapier road', () => {
  it('settles with the same corner loads as on FlatGround', async () => {
    // Body and suspension, no tires. On a level road every normal is vertical, so the suspension
    // pushes straight up and the car needs no hold force or damping to stay put.
    const w = await build(straightScenario());
    const onRapier = makeCar(-100);
    const onPlane = makeCar(-100);
    settle(onRapier, w.ground, 3);
    settle(onPlane, new FlatGround(), 3);
    const rapierLoads = onRapier.suspension.corners.map((c) => c.load);
    const planeLoads = onPlane.suspension.corners.map((c) => c.load);
    const total = rapierLoads.reduce((a, b) => a + b, 0);
    expect(total).toBeCloseTo(SEDAN.mass * GRAVITY, 3);
    rapierLoads.forEach((load, i) => expect(load).toBeCloseTo(planeLoads[i] as number, 6));
    expect(onRapier.body.position.x).toBeCloseTo(0, 9);
    expect(onRapier.body.position.z).toBeCloseTo(-100, 9);
    expect(onRapier.body.position.y).toBeCloseTo(onPlane.body.position.y, 9);
  });

  it('sees the same corner hits and loads on an 8 % Rapier grade as on PlaneGround.withGrade', async () => {
    // A graded road is where the float32 mesh and the exact plane could disagree. The car is
    // pitched nose up to the grade, its CG at its static height along the normal. No tires and no
    // hold force: on both grounds it slides down the same plane, so the two runs stay comparable.
    const grade = 0.08;
    const w = await build(straightScenario(grade));
    const plane = PlaneGround.withGrade(grade, 'packedSnow');
    const k = Math.hypot(1, grade);
    const place = (): ReturnType<typeof makeCar> => {
      const car = makeCar(-100);
      quatFromAxisAngle({ x: 1, y: 0, z: 0 }, Math.atan(grade), car.body.orientation);
      car.body.position.y = grade * 100 + SEDAN.cgHeight / k;
      car.body.position.z = -100 + (SEDAN.cgHeight * grade) / k;
      return car;
    };
    const onRapier = place();
    const onPlane = place();
    const compare = (): void => {
      onRapier.suspension.corners.forEach((c, i) => {
        const p = onPlane.suspension.corners[i] as (typeof onPlane.suspension.corners)[number];
        expect(c.inContact).toBe(true);
        expect(p.inContact).toBe(true);
        expect(c.surface).toBe('packedSnow');
        for (const axis of ['x', 'y', 'z'] as const) {
          expect(c.contactPoint[axis]).toBeCloseTo(p.contactPoint[axis], 5);
          expect(c.normal[axis]).toBeCloseTo(p.normal[axis], 6);
        }
        expect(c.compression).toBeCloseTo(p.compression, 5);
        expect(c.load).toBeLessThan(p.load + 0.5); // N
        expect(c.load).toBeGreaterThan(p.load - 0.5);
      });
    };
    onRapier.suspension.measure(onRapier.body, w.ground);
    onPlane.suspension.measure(onPlane.body, plane);
    compare();
    settle(onRapier, w.ground, 1);
    settle(onPlane, plane, 1);
    compare();
    // The springs carry the weight's component along the normal, m·g·cos(grade).
    const total = onRapier.suspension.corners.reduce((a, c) => a + c.load, 0);
    expect(total).toBeCloseTo((SEDAN.mass * GRAVITY) / k, -1);
    expect(onRapier.body.position.z).toBeCloseTo(onPlane.body.position.z, 6);
  });
});
