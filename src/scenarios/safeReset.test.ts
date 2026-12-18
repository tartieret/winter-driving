import { describe, expect, it } from 'vitest';
import { tinyScenario } from './examples/tiny';
import { buildRoadGeometry, roadSurfacePoint, sampleRoad, type RoadGeometry } from './geometry';
import { HIGHWAY_LANE_WIDTH, legSpans, mountainHighway } from './highway';
import {
  RESET_BACKOFF,
  RESET_END_MARGIN,
  RESET_OBJECT_CLEARANCE,
  RESET_SEARCH_STEP,
  safeResetPoint,
  safeResetStart,
  type ResetCar,
} from './safeReset';
import type { Scenario } from './types';
import { validateScenario } from './validate';

/** A 500 m straight two-lane road toward world -Z, with the given objects. */
function straight(objects: Scenario['objects'] = []): Scenario {
  const s = structuredClone(tinyScenario);
  s.kind = 'freeDrive';
  s.scoring = null;
  s.run = { timeLimit: null, endConditions: [] };
  s.markers = [];
  s.surfacePatches = [];
  s.scenery = { shaded: [] };
  s.roads = [
    {
      id: 'main',
      start: { position: { x: 0, y: 0, z: 0 }, heading: 0 },
      segments: [{ kind: 'straight', length: 500, grade: 0, bank: 0, width: 7 }],
      surface: 'packedSnow',
    },
  ];
  s.objects = objects;
  return s;
}

const geometriesOf = (s: Scenario): RoadGeometry[] => s.roads.map(buildRoadGeometry);

/** A car at a station and offset of the straight (heading 0 faces increasing station). */
function carAt(station: number, offset: number, velocityZ = -10, heading = 0): ResetCar {
  // Station runs toward -Z; offset + is left, which is -X when facing -Z.
  return { position: { x: -offset, z: -station }, velocityWorld: { x: 0, z: velocityZ }, heading };
}

describe('safe reset point', () => {
  it('puts a car that left the road on the right back behind it, in the right-hand lane', () => {
    const s = straight();
    const point = safeResetPoint(s, geometriesOf(s), carAt(200, -12));
    expect(point).toEqual({
      road: 'main',
      station: 200 - RESET_BACKOFF,
      offset: -7 / 4,
      relativeHeading: 0,
      direction: 1,
    });
  });

  it('uses the lane of the direction of travel, not the side the car left on', () => {
    const s = straight();
    // Driving toward increasing station, slid off on the left (oncoming) side.
    expect(safeResetPoint(s, geometriesOf(s), carAt(200, 9))?.offset).toBeCloseTo(-7 / 4, 12);
    // Driving the other way: the other lane, facing back, and "behind" is higher station.
    const back = safeResetPoint(s, geometriesOf(s), carAt(200, 0, 10, Math.PI));
    expect(back).toMatchObject({
      station: 200 + RESET_BACKOFF,
      offset: 7 / 4,
      relativeHeading: Math.PI,
      direction: -1,
    });
  });

  it('takes the direction from the velocity, so a car sliding tail first keeps its lane', () => {
    const s = straight();
    // Facing backwards (heading π) but still moving toward increasing station.
    const point = safeResetPoint(s, geometriesOf(s), carAt(200, 0, -8, Math.PI));
    expect(point).toMatchObject({ direction: 1, relativeHeading: 0, station: 170 });
  });

  it('takes the direction from the heading when the car is (nearly) stopped', () => {
    const s = straight();
    const point = safeResetPoint(s, geometriesOf(s), carAt(200, 0, 0.5, Math.PI));
    expect(point).toMatchObject({ direction: -1, station: 230 });
  });

  it('keeps clear of the road ends', () => {
    const s = straight();
    expect(safeResetPoint(s, geometriesOf(s), carAt(5, 0))?.station).toBe(RESET_END_MARGIN);
    expect(safeResetPoint(s, geometriesOf(s), carAt(-40, 0))?.station).toBe(RESET_END_MARGIN);
    const back = safeResetPoint(s, geometriesOf(s), carAt(495, 0, 10, Math.PI));
    expect(back?.station).toBe(500 - RESET_END_MARGIN);
  });

  it('turns a car around that went past an end of the road', () => {
    const s = straight();
    const g = geometriesOf(s);
    // Off the start, still going away from the road: back on it, in the right-hand lane, facing in.
    expect(safeResetPoint(s, g, carAt(-15, 0, 10, Math.PI))).toEqual({
      road: 'main',
      station: RESET_END_MARGIN,
      offset: -7 / 4,
      relativeHeading: 0,
      direction: 1,
    });
    // Off the far end, still going on: facing back along the road, in its right-hand lane.
    expect(safeResetPoint(s, g, carAt(530, 0))).toEqual({
      road: 'main',
      station: 500 - RESET_END_MARGIN,
      offset: 7 / 4,
      relativeHeading: Math.PI,
      direction: -1,
    });
    // Past the end but coming back toward the road: not turned.
    expect(safeResetPoint(s, g, carAt(-15, 0, -10, 0))?.direction).toBe(1);
  });

  it('steps back past an object in the lane, and ignores one in the other lane or off the road', () => {
    const cone = { kind: 'cone', road: 'main', station: 165, offset: -1.5 } as const;
    const s = straight([cone]);
    const point = safeResetPoint(s, geometriesOf(s), carAt(200, 0));
    // 170 is within the clearance of the cone at 165, so is every station down to 150.
    expect(point?.station).toBe(165 - RESET_OBJECT_CLEARANCE - RESET_SEARCH_STEP);
    const other = straight([{ ...cone, offset: 1.5 }]);
    expect(safeResetPoint(other, geometriesOf(other), carAt(200, 0))?.station).toBe(170);
    const rail = straight([
      { kind: 'guardRail', road: 'main', stationStart: 0, stationEnd: 500, offset: -4.1 },
    ]);
    expect(safeResetPoint(rail, geometriesOf(rail), carAt(200, 0))?.station).toBe(170);
  });

  it('searches forward when nothing behind is safe, and gives null when nothing is', () => {
    const blocked = straight([
      { kind: 'guardRail', road: 'main', stationStart: 0, stationEnd: 150, offset: -2 },
    ]);
    // Behind 170 the rail blocks the lane up to 150 + clearance: the first safe station ahead.
    expect(safeResetPoint(blocked, geometriesOf(blocked), carAt(200, 0))?.station).toBe(
      150 + RESET_OBJECT_CLEARANCE + RESET_SEARCH_STEP,
    );
    const all = straight([
      { kind: 'guardRail', road: 'main', stationStart: 0, stationEnd: 500, offset: -2 },
    ]);
    expect(safeResetPoint(all, geometriesOf(all), carAt(200, 0))).toBeNull();
  });

  it('picks the nearest road of several', () => {
    const s = straight();
    s.roads.push({
      id: 'side',
      start: { position: { x: 100, y: 0, z: 0 }, heading: 0 },
      segments: [{ kind: 'straight', length: 300, grade: 0, bank: 0, width: 7 }],
      surface: 'packedSnow',
    });
    expect(safeResetPoint(s, geometriesOf(s), carAt(100, -90))?.road).toBe('side');
  });

  it('gives a valid start state at rest that keeps the driver aids', () => {
    const geometries = geometriesOf(mountainHighway);
    const geometry = geometries[0] as RoadGeometry;
    const sample = sampleRoad(geometry, 3000);
    const off = roadSurfacePoint(sample, -15);
    const v = { x: -Math.sin(sample.heading) * 20, z: -Math.cos(sample.heading) * 20 };
    const aids = { abs: true, tcs: false, esc: false };
    const start = safeResetStart(
      mountainHighway,
      geometries,
      { position: off, velocityWorld: v, heading: sample.heading + 0.5 },
      aids,
    );
    expect(start).not.toBeNull();
    expect(start?.speed).toBe(0);
    expect(start?.aids).toEqual(aids);
    expect(start?.offset).toBeCloseTo(-HIGHWAY_LANE_WIDTH / 2, 9);
    expect(start?.station).toBeLessThan(3000);
    expect(start?.station).toBeGreaterThanOrEqual(3000 - RESET_BACKOFF - 1e-6);
    const scenario = { ...mountainHighway, start: start as NonNullable<typeof start> };
    expect(validateScenario(scenario).ok).toBe(true);
  });

  it('never puts the car in a lane with a guard rail across it anywhere on the highway', () => {
    const geometries = geometriesOf(mountainHighway);
    const geometry = geometries[0] as RoadGeometry;
    const sample = sampleRoad(geometry, 0);
    for (let station = 3; station < geometry.length; station += 97) {
      sampleRoad(geometry, station, sample);
      for (const dir of [1, -1]) {
        const p = roadSurfacePoint(sample, dir * -12);
        const v = {
          x: -Math.sin(sample.heading) * dir * 15,
          z: -Math.cos(sample.heading) * dir * 15,
        };
        const point = safeResetPoint(mountainHighway, geometries, {
          position: p,
          velocityWorld: v,
          heading: sample.heading,
        });
        expect(point).not.toBeNull();
        expect(Math.abs(point?.offset ?? 0)).toBeCloseTo(HIGHWAY_LANE_WIDTH / 2, 9);
        expect(point?.direction).toBe(dir);
      }
    }
    // The rails of the highway all stand beyond the paved edge.
    expect(legSpans().length).toBeGreaterThan(0);
    for (const o of mountainHighway.objects) {
      expect(Math.abs(o.offset)).toBeGreaterThan(HIGHWAY_LANE_WIDTH);
    }
  });
});
