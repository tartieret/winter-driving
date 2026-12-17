import { describe, expect, it } from 'vitest';
import { rotateVec3 } from '../../physics/math';
import { buildRoadGeometry, roadSurfacePoint, sampleRoad } from '../../scenarios/geometry';
import type { Road } from '../../scenarios/types';
import {
  CONE_SIZE,
  GUARD_RAIL_PIECE,
  GUARD_RAIL_SIZE,
  objectRotation,
  objectShapes,
  STOPPED_CAR_SIZE,
} from './objects';

const road: Road = {
  id: 'r',
  start: { position: { x: 10, y: 2, z: 0 }, heading: 0.3 },
  segments: [
    { kind: 'straight', length: 50, grade: 0.05, bank: 0, width: 7 },
    { kind: 'arc', length: 80, grade: 0.05, bank: 0.04, width: 7, radius: 120 },
  ],
  surface: 'packedSnow',
};
const geometry = buildRoadGeometry(road);

describe('objectRotation', () => {
  it('turns the rest forward (-Z) to the heading, then pitches the nose up and rolls left down', () => {
    const q = objectRotation(0.3, 0.1, 0);
    const f = rotateVec3(q, { x: 0, y: 0, z: -1 });
    expect(f.x).toBeCloseTo(-Math.sin(0.3) * Math.cos(0.1), 12);
    expect(f.y).toBeCloseTo(Math.sin(0.1), 12);
    expect(f.z).toBeCloseTo(-Math.cos(0.3) * Math.cos(0.1), 12);
    const up = rotateVec3(objectRotation(0, 0, 0.2), { x: 0, y: 1, z: 0 });
    // Left is -X at heading 0: the up axis leans toward it when the left side is lower.
    expect(up.x).toBeCloseTo(-Math.sin(0.2), 12);
  });
});

describe('objectShapes', () => {
  it('stands a cone on the road at its station and offset', () => {
    const [cone] = objectShapes({ kind: 'cone', road: 'r', station: 30, offset: 2 }, geometry);
    if (cone?.kind !== 'cone') throw new Error('expected a cone');
    const base = roadSurfacePoint(sampleRoad(geometry, 30), 2);
    const up = rotateVec3(cone.rotation, { x: 0, y: 1, z: 0 });
    for (const k of ['x', 'y', 'z'] as const)
      expect(cone.position[k] - (up[k] * CONE_SIZE.height) / 2).toBeCloseTo(base[k], 9);
    expect(cone.halfHeight).toBe(CONE_SIZE.height / 2);
  });

  it('turns a stopped car by its relative heading and sits it on the banked curve', () => {
    const [car] = objectShapes(
      { kind: 'stoppedCar', road: 'r', station: 90, offset: -1.75, relativeHeading: 0.5 },
      geometry,
    );
    if (car?.kind !== 'cuboid') throw new Error('expected a box');
    const sample = sampleRoad(geometry, 90);
    const f = rotateVec3(car.rotation, { x: 0, y: 0, z: -1 });
    expect(Math.atan2(-f.x, -f.z)).toBeCloseTo(sample.heading + 0.5, 9);
    expect(car.halfExtents.z).toBe(STOPPED_CAR_SIZE.length / 2);
    // Its bottom face's centre is on the road surface.
    const up = rotateVec3(car.rotation, { x: 0, y: 1, z: 0 });
    const base = roadSurfacePoint(sample, -1.75);
    for (const k of ['x', 'y', 'z'] as const)
      expect(car.position[k] - up[k] * car.halfExtents.y).toBeCloseTo(base[k], 9);
  });

  it('chains a guard rail along a curve at its offset, end to end', () => {
    const shapes = objectShapes(
      { kind: 'guardRail', road: 'r', stationStart: 40, stationEnd: 125, offset: -4.5 },
      geometry,
    );
    expect(shapes.length).toBe(Math.ceil(85 / GUARD_RAIL_PIECE));
    let length = 0;
    shapes.forEach((s, i) => {
      if (s.kind !== 'cuboid') throw new Error('expected a box');
      expect(s.halfExtents.x).toBe(GUARD_RAIL_SIZE.thickness / 2);
      expect(s.halfExtents.y).toBe(GUARD_RAIL_SIZE.height / 2);
      length += 2 * s.halfExtents.z;
      // The piece's ends lie on the rail line at its two stations.
      const f = rotateVec3(s.rotation, { x: 0, y: 0, z: -1 });
      const up = rotateVec3(s.rotation, { x: 0, y: 1, z: 0 });
      const station = 40 + (85 * (i + 1)) / shapes.length;
      const end = roadSurfacePoint(sampleRoad(geometry, station), -4.5);
      for (const k of ['x', 'y', 'z'] as const)
        expect(s.position[k] - up[k] * s.halfExtents.y + f[k] * s.halfExtents.z).toBeCloseTo(
          end[k],
          6,
        );
    });
    // 10 m of straight then 75 m of arc, outside the left curve (radius 120 + 4.5 m), at 5 %:
    // within a centimetre (chords, and the bank blend lifting the outer edge a little).
    const expected = (10 + (75 * 124.5) / 120) * Math.hypot(1, 0.05);
    expect(Math.abs(length - expected)).toBeLessThan(0.01);
  });
});
