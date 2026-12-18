import { describe, expect, it } from 'vitest';
import { vehicleToWorldVector } from '../physics/frames';
import { tinyScenario } from '../scenarios/examples/tiny';
import { buildRoadGeometry, roadSurfacePoint, sampleRoad } from '../scenarios/geometry';
import { DEV_CIRCLE_RADIUS, DEV_CIRCLE_SPEED, circleDriveState, roadDriveState } from './devStream';
import { GENERIC_SEDAN_DIMENSIONS } from './sedan';

describe('synthetic circle stream (dev view)', () => {
  it('drives forward along a circle of the stated radius, turning left', () => {
    const dims = GENERIC_SEDAN_DIMENSIONS;
    const dt = 1e-3;
    for (const t of [0, 1.3, 7.9, 20]) {
      const s = circleDriveState(t, 0, dims);
      const next = circleDriveState(t + dt, 0, dims);
      expect(Math.hypot(s.position.x, s.position.z)).toBeCloseTo(DEV_CIRCLE_RADIUS, 9);
      const forward = vehicleToWorldVector(s.orientation, { x: 1, y: 0, z: 0 });
      const vx = (next.position.x - s.position.x) / dt;
      const vz = (next.position.z - s.position.z) / dt;
      expect(vx).toBeCloseTo(DEV_CIRCLE_SPEED * forward.x, 2);
      expect(vz).toBeCloseTo(DEV_CIRCLE_SPEED * forward.z, 2);
      expect(s.velocityWorld.x).toBeCloseTo(vx, 2);
      expect(s.velocityWorld.z).toBeCloseTo(vz, 2);
      expect(s.wheels[0].steerAngle).toBeGreaterThan(0);
      expect(s.wheels[0].spinAngle).toBeGreaterThanOrEqual(0);
      expect(s.wheels[0].spinAngle).toBeLessThan(2 * Math.PI);
    }
  });
});

describe('synthetic road stream (dev view)', () => {
  it('drives along the road at the given offset, the CG above the surface, then starts over', () => {
    const dims = GENERIC_SEDAN_DIMENSIONS;
    const [mainRoad] = tinyScenario.roads;
    if (!mainRoad) throw new Error('tiny scenario has no road');
    const road = buildRoadGeometry(mainRoad);
    const startStation = 20;
    const offset = -1.75;
    for (const t of [0, 3, 12]) {
      const s = roadDriveState(t, 0, dims, road, startStation, offset);
      const station = startStation + ((DEV_CIRCLE_SPEED * t) % (road.length - startStation));
      const surface = roadSurfacePoint(sampleRoad(road, station), offset);
      expect(s.position.x).toBeCloseTo(surface.x, 9);
      expect(s.position.y).toBeCloseTo(surface.y + dims.cgHeight, 9);
      expect(s.position.z).toBeCloseTo(surface.z, 9);
      const forward = vehicleToWorldVector(s.orientation, { x: 1, y: 0, z: 0 });
      expect(s.velocityWorld.x).toBeCloseTo(DEV_CIRCLE_SPEED * forward.x, 2);
      expect(s.velocityWorld.z).toBeCloseTo(DEV_CIRCLE_SPEED * forward.z, 2);
    }
    // Past the road's end the drive starts over from the start station.
    const span = road.length - startStation;
    const again = roadDriveState(span / DEV_CIRCLE_SPEED + 0.5, 0, dims, road, startStation, 0);
    const first = roadDriveState(0.5, 0, dims, road, startStation, 0);
    expect(again.position.x).toBeCloseTo(first.position.x, 6);
    expect(again.position.z).toBeCloseTo(first.position.z, 6);
  });
});
