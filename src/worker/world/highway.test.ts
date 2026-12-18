/**
 * The mountain highway's colliders (issue #44, "Done when": free drive runs the full length without
 * a collider gap). A scripted run along the whole road, in both lanes, checks what the car would
 * meet: the wheels' ground rays find the road surface everywhere across the paving, at its height
 * and on packed snow, and the car body swept along each lane centre never touches a guard rail.
 */

import RAPIER from '@dimforge/rapier3d-compat';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { orientationFromAxes } from '../../physics/frames';
import { groundHit } from '../../physics/ground';
import { createVehicle, type Vehicle } from '../../physics/vehicle';
import { SEDAN } from '../../physics/vehicles/sedan';
import {
  roadSurfacePoint,
  sampleRoad,
  type CentrelineSample,
  type RoadGeometry,
} from '../../scenarios/geometry';
import { HIGHWAY_LANE_WIDTH, mountainHighway } from '../../scenarios/highway';
import { validateScenario } from '../../scenarios/validate';
import type { CollisionEvent } from './carCollisions';
import { createRapierWorld, loadRapier, type RapierWorld } from './rapierWorld';

/** Spacing of the ground rays along the road, m. */
const RAY_STEP = 0.5;
/** Offsets of the ground rays across the road, m (+ left): edges, wheel tracks, centre. */
const RAY_OFFSETS = [-3.55, -2.6, -1.8, -1.0, 0, 1.0, 1.8, 2.6, 3.55];
/** Spacing of the body's poses along each lane, m: each move is swept, so nothing is skipped. */
const BODY_STEP = 0.1;

let world: RapierWorld;
let geometry: RoadGeometry;

beforeAll(async () => {
  await loadRapier();
  expect(validateScenario(mountainHighway).ok).toBe(true);
  world = await createRapierWorld(mountainHighway);
  geometry = world.geometries[0] as RoadGeometry;
}, 60_000);

afterAll(() => world.free());

describe('mountain highway colliders', () => {
  it('finds the road under a ray exactly on an edge shared by two mesh rows', () => {
    // 410 m is a mesh row (the 2 m rows of the first curve's spiral) and 1 m right of the
    // centreline is inside a strip: Rapier 0.21 misses both triangles there in single precision.
    // If this first expectation fails after a Rapier upgrade, the nudged second cast in
    // `RapierGround.castRay` may no longer be needed.
    const point = roadSurfacePoint(sampleRoad(geometry, 410), -1);
    const ray = new RAPIER.Ray({ x: point.x, y: point.y + 1, z: point.z }, { x: 0, y: -1, z: 0 });
    expect(world.world.castRay(ray, 2, true)).toBeNull();
    const hit = groundHit();
    const origin = { x: point.x, y: point.y + 1, z: point.z };
    expect(world.ground.castRay(origin, { x: 0, y: -1, z: 0 }, 2, hit)).toBe(true);
    expect(hit.point.x).toBe(point.x);
    expect(hit.point.z).toBe(point.z);
    expect(hit.point.y).toBeCloseTo(point.y, 4);
    expect(hit.surface).toBe('packedSnow');
  });

  it('has road under every wheel position over the full length, at the road height', () => {
    const sample = sampleRoad(geometry, 0);
    const hit = groundHit();
    const point = { x: 0, y: 0, z: 0 };
    const origin = { x: 0, y: 0, z: 0 };
    const down = { x: 0, y: -1, z: 0 };
    let rays = 0;
    let worst = 0;
    const misses: string[] = [];
    for (let station = 0; station <= geometry.length; station += RAY_STEP) {
      sampleRoad(geometry, station, sample);
      for (const offset of RAY_OFFSETS) {
        roadSurfacePoint(sample, offset, point);
        origin.x = point.x;
        origin.y = point.y + 1;
        origin.z = point.z;
        rays++;
        if (!world.ground.castRay(origin, down, 2, hit) || hit.surface !== 'packedSnow') {
          if (misses.length < 5) misses.push(`${station.toFixed(1)} m, offset ${offset} m`);
          continue;
        }
        worst = Math.max(worst, Math.abs(hit.point.y - point.y));
      }
    }
    process.stdout.write(
      `highway ground: ${rays} rays over ${geometry.length.toFixed(0)} m, ` +
        `largest height error ${(worst * 1000).toFixed(2)} mm\n`,
    );
    expect(misses).toEqual([]);
    expect(rays).toBeGreaterThan(150_000);
    // The mesh rows are chords of the curves and the grade blends: within a few millimetres.
    expect(worst).toBeLessThan(0.005);
  });

  it('lets the car body drive each lane end to end without touching a guard rail', () => {
    const vehicle: Vehicle = createVehicle(SEDAN, {
      position: { x: 0, y: SEDAN.cgHeight, z: 0 },
      heading: 0,
      speed: 0,
    });
    const sample: CentrelineSample = sampleRoad(geometry, 0);
    const point = { x: 0, y: 0, z: 0 };
    const events: CollisionEvent[] = [];
    let touched = 0;
    let poses = 0;
    const place = (station: number, direction: 1 | -1): void => {
      sampleRoad(geometry, station, sample);
      roadSurfacePoint(sample, (-direction * HIGHWAY_LANE_WIDTH) / 2, point);
      // Road tangent with its grade, and the road's normal with its bank.
      const h = sample.heading;
      const forward = {
        x: -Math.sin(h) * direction,
        y: sample.grade * direction,
        z: -Math.cos(h) * direction,
      };
      const left = { x: -Math.cos(h), y: -Math.tan(sample.bank), z: Math.sin(h) };
      // up = forward_along_road × left (road tangent with grade, left across with bank)
      const t = { x: -Math.sin(h), y: sample.grade, z: -Math.cos(h) };
      const up = {
        x: t.y * left.z - t.z * left.y,
        y: t.z * left.x - t.x * left.z,
        z: t.x * left.y - t.y * left.x,
      };
      const b = vehicle.body;
      b.position.x = point.x + up.x * SEDAN.cgHeight;
      b.position.y = point.y + up.y * SEDAN.cgHeight;
      b.position.z = point.z + up.z * SEDAN.cgHeight;
      orientationFromAxes(forward, up, b.orientation);
    };
    for (const direction of [1, -1] as const) {
      const from = direction > 0 ? 2 : geometry.length - 2;
      place(from, direction);
      world.collisions.reset(vehicle);
      const n = Math.floor((geometry.length - 4) / BODY_STEP);
      for (let i = 1; i <= n; i++) {
        place(from + direction * i * BODY_STEP, direction);
        poses++;
        if (world.collisions.resolve(vehicle, (e) => events.push(e))) touched++;
      }
    }
    process.stdout.write(`highway body sweep: ${poses} poses in both lanes, ${touched} touches\n`);
    expect(poses).toBeGreaterThan(170_000);
    expect(events).toEqual([]);
    expect(touched).toBe(0);
  }, 60_000);
});
