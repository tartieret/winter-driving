/**
 * The mountain highway's data (issue #44; docs/spec.md, sections 6.2 and 10): what the spec asks
 * of it, and its size against the download budget. The colliders along it are checked in
 * src/worker/world/highway.test.ts.
 */

import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
  buildRoadGeometry,
  buildRoadSurfaceMesh,
  roadPlanTable,
  sampleRoad,
  type RoadGeometry,
} from './geometry';
import {
  buildHighwayScenario,
  HIGHWAY_LANE_WIDTH,
  HIGHWAY_LEGS,
  HIGHWAY_RAIL_OFFSET,
  HIGHWAY_WIDTH,
  legSpans,
  mountainHighway,
  type CurveLeg,
} from './highway';
import { buildTerrainMesh } from './terrain';
import type { GuardRailObject } from './types';
import { validateScenario } from './validate';

const geometry = buildRoadGeometry(mountainHighway.roads[0] as never) as RoadGeometry;

describe('mountain highway (spec 6.2)', () => {
  it('is a valid free-drive scenario, built the same every time', () => {
    const result = validateScenario(mountainHighway);
    expect(result.ok ? [] : result.errors).toEqual([]);
    expect(mountainHighway.kind).toBe('freeDrive');
    expect(mountainHighway.scoring).toBeNull();
    // Leaving the road, a collision and the end line end a run; the app resets the car at once.
    expect(mountainHighway.run.timeLimit).toBeNull();
    expect(mountainHighway.run.endConditions.map((c) => c.kind)).toEqual([
      'leftRoad',
      'collision',
      'crossedLine',
    ]);
    expect(buildHighwayScenario()).toEqual(mountainHighway);
    expect(JSON.parse(JSON.stringify(mountainHighway))).toEqual(mountainHighway);
  });

  it('is 8 to 10 km of two-lane road on packed snow', () => {
    expect(mountainHighway.roads).toHaveLength(1);
    expect(geometry.length).toBeGreaterThanOrEqual(8000);
    expect(geometry.length).toBeLessThanOrEqual(10_000);
    for (const s of geometry.road.segments) expect(s.width).toBe(2 * HIGHWAY_LANE_WIDTH);
    expect(geometry.road.surface).toBe('packedSnow');
    expect(mountainHighway.terrain.surface).toBe('packedSnow');
    expect(mountainHighway.surfacePatches).toEqual([]);
    expect(mountainHighway.terrain.snowbankHeight).toBeGreaterThan(0);
  });

  it('keeps grades within 7 % and curves between 150 m and 600 m radius', () => {
    const sample = sampleRoad(geometry, 0);
    let steepest = 0;
    let tightest = 0;
    for (let s = 0; s <= geometry.length; s += 1) {
      sampleRoad(geometry, s, sample);
      steepest = Math.max(steepest, Math.abs(sample.grade));
      tightest = Math.max(tightest, Math.abs(sample.curvature));
    }
    expect(steepest).toBeCloseTo(0.07, 12);
    expect(1 / tightest).toBeCloseTo(150, 9);
    const arcs = geometry.road.segments.filter((s) => s.kind === 'arc');
    for (const arc of arcs) {
      expect(Math.abs(arc.radius)).toBeGreaterThanOrEqual(150);
      expect(Math.abs(arc.radius)).toBeLessThanOrEqual(600);
    }
    expect(new Set(arcs.map((a) => Math.abs(a.radius))).size).toBeGreaterThan(5);
    // Grade steps between legs stay small, so no crest throws the car (20 m blends).
    for (let i = 1; i < HIGHWAY_LEGS.length; i++) {
      const step = Math.abs((HIGHWAY_LEGS[i]?.grade ?? 0) - (HIGHWAY_LEGS[i - 1]?.grade ?? 0));
      expect(step).toBeLessThanOrEqual(0.02 + 1e-12);
    }
  });

  it('never comes back near itself (no overlap of terrain or roads)', () => {
    const table = roadPlanTable(geometry);
    const n = table.length / 2;
    const apart = 2 * (mountainHighway.terrain.extent + HIGHWAY_WIDTH);
    let nearest = Infinity;
    for (let i = 0; i < n; i += 4) {
      for (let j = i + 1000; j < n; j += 4) {
        const d = Math.hypot(
          (table[2 * i] as number) - (table[2 * j] as number),
          (table[2 * i + 1] as number) - (table[2 * j + 1] as number),
        );
        nearest = Math.min(nearest, d);
      }
    }
    expect(nearest).toBeGreaterThan(apart);
  });

  it('has one bridge with guard rails on both sides, rails outside the curves, shaded corners', () => {
    const bridges = mountainHighway.terrain.bridges;
    expect(bridges).toHaveLength(1);
    const bridge = bridges[0];
    if (!bridge) throw new Error('no bridge');
    const rails = mountainHighway.objects as GuardRailObject[];
    expect(rails.every((o) => o.kind === 'guardRail')).toBe(true);
    for (const side of [1, -1]) {
      expect(
        rails.some(
          (r) =>
            r.offset === side * HIGHWAY_RAIL_OFFSET &&
            r.stationStart < bridge.stationStart &&
            r.stationEnd > bridge.stationEnd,
        ),
      ).toBe(true);
    }
    // Each railed curve has its rail on the outside (right of a left curve).
    for (const span of legSpans()) {
      const leg = span.leg;
      if (leg.kind !== 'curve' || !(leg as CurveLeg).railOutside) continue;
      const rail = rails.find(
        (r) => r.stationStart <= span.stationStart && r.stationEnd >= span.stationEnd,
      );
      expect(Math.sign(rail?.offset ?? 0)).toBe(-Math.sign(leg.radius));
    }
    expect(mountainHighway.scenery.shaded.length).toBeGreaterThanOrEqual(3);
    // Every rail stands beyond the paved edge: none crosses a lane.
    for (const r of rails) expect(Math.abs(r.offset)).toBeGreaterThan(HIGHWAY_WIDTH / 2);
  });

  it('starts at rest in the right-hand lane, facing along the road', () => {
    expect(mountainHighway.start).toMatchObject({
      road: 'highway',
      offset: -HIGHWAY_LANE_WIDTH / 2,
      relativeHeading: 0,
      speed: 0,
    });
  });
});

describe('mountain highway size (spec 10)', () => {
  it('records the scenario data and generated mesh sizes against the budget', () => {
    const json = JSON.stringify(mountainHighway);
    const gzip = gzipSync(json).length;
    const started = performance.now();
    const road = buildRoadSurfaceMesh(geometry, mountainHighway.surfacePatches);
    const terrain = buildTerrainMesh([geometry], mountainHighway.terrain);
    const buildMs = performance.now() - started;
    const bytes = (a: ArrayBufferView): number => a.byteLength;
    const roadBytes = bytes(road.positions) + bytes(road.indices);
    const terrainBytes = bytes(terrain.positions) + bytes(terrain.indices);
    const mb = (b: number): string => (b / 1e6).toFixed(1);
    process.stdout.write(
      `highway size: scenario data ${(json.length / 1000).toFixed(1)} kB as JSON, ` +
        `${(gzip / 1000).toFixed(1)} kB gzipped (download budget 10 MB for the first drill, ` +
        `spec 10); generated in memory, not downloaded: road ${road.rows} rows, ` +
        `${road.positions.length / 3} vertices, ${mb(roadBytes)} MB; terrain ` +
        `${terrain.positions.length / 3} vertices, ${mb(terrainBytes)} MB; ` +
        `road and terrain built in ${buildMs.toFixed(0)} ms\n`,
    );
    // The highway adds a few kilobytes to the download: the meshes are generated on the device.
    expect(gzip).toBeLessThan(20_000);
    // Memory for the render and collider meshes (each built once, in its thread): a sanity bound.
    expect(roadBytes + terrainBytes).toBeLessThan(32e6);
  });
});
