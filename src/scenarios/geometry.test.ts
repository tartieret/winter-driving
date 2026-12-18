import { describe, expect, it } from 'vitest';
import { SURFACE_IDS } from '../physics/types';
import { TINY_ROAD_LENGTH, tinyScenario } from './examples/tiny';
import {
  buildRoadGeometry,
  buildRoadSurfaceMesh,
  JOIN_BLEND_HALF_LENGTH,
  roadSurfacePoint,
  sampleRoad,
  stationAt,
  surfaceAt,
  type RoadGeometry,
} from './geometry';
import type { Road, RoadSegment } from './types';

function road(segments: RoadSegment[], heading = 0, start = { x: 0, y: 0, z: 0 }): Road {
  return { id: 'r', start: { position: start, heading }, segments, surface: 'packedSnow' };
}

const flat = { grade: 0, bank: 0, width: 7 } as const;

/** A winding road: every kind of segment, curvature continuous, with a tight 15 m hairpin. */
const winding = road(
  [
    { kind: 'straight', length: 40, ...flat },
    { kind: 'clothoid', length: 30, ...flat, curvatureStart: 0, curvatureEnd: 1 / 80 },
    { kind: 'arc', length: 60, ...flat, radius: 80, grade: 0.05, bank: 0.04 },
    { kind: 'clothoid', length: 50, ...flat, curvatureStart: 1 / 80, curvatureEnd: -1 / 15 },
    { kind: 'arc', length: 35, ...flat, radius: -15, width: 8 },
    { kind: 'clothoid', length: 25, ...flat, curvatureStart: -1 / 15, curvatureEnd: 0 },
    { kind: 'straight', length: 50, ...flat, grade: -0.04 },
  ],
  0.7,
  { x: 12, y: 3, z: -4 },
);

/** Reference plan position by brute-force midpoint integration of the heading (independent). */
function referencePosition(geometry: RoadGeometry, station: number): { x: number; z: number } {
  const n = 200_000;
  const h = station / n;
  let x = geometry.road.start.position.x;
  let z = geometry.road.start.position.z;
  for (let i = 0; i < n; i++) {
    const psi = sampleRoad(geometry, (i + 0.5) * h).heading;
    x -= Math.sin(psi) * h;
    z -= Math.cos(psi) * h;
  }
  return { x, z };
}

describe('centreline', () => {
  it('a straight runs along its heading (0 faces -Z, + turns left)', () => {
    const g = buildRoadGeometry(road([{ kind: 'straight', length: 100, ...flat }]));
    expect(sampleRoad(g, 100).position).toEqual({ x: 0, y: 0, z: -100 });
    const left = buildRoadGeometry(road([{ kind: 'straight', length: 100, ...flat }], Math.PI / 2));
    const end = sampleRoad(left, 100).position;
    expect(end.x).toBeCloseTo(-100, 9);
    expect(end.z).toBeCloseTo(0, 9);
  });

  it('an arc of radius R ends where the closed form says', () => {
    for (const radius of [50, -50, 12.5, 600]) {
      const length = 0.8 * Math.abs(radius) + 17;
      const heading0 = -0.4;
      const g = buildRoadGeometry(
        road([{ kind: 'arc', length, ...flat, radius }], heading0, { x: 5, y: 1, z: 7 }),
      );
      const a = length / radius;
      const fwd = { x: -Math.sin(heading0), z: -Math.cos(heading0) };
      const left = { x: -Math.cos(heading0), z: Math.sin(heading0) };
      const along = radius * Math.sin(a);
      const lateral = radius * (1 - Math.cos(a));
      const end = sampleRoad(g, length);
      expect(end.position.x).toBeCloseTo(5 + along * fwd.x + lateral * left.x, 9);
      expect(end.position.z).toBeCloseTo(7 + along * fwd.z + lateral * left.z, 9);
      expect(end.heading).toBeCloseTo(heading0 + a, 12);
      expect(end.curvature).toBe(1 / radius);
      // Every point stays on the circle about the centre of curvature.
      const cx = 5 + radius * left.x;
      const cz = 7 + radius * left.z;
      for (let s = 0; s <= length; s += length / 13) {
        const p = sampleRoad(g, s).position;
        expect(Math.hypot(p.x - cx, p.z - cz)).toBeCloseTo(Math.abs(radius), 9);
      }
    }
  });

  it('a clothoid with equal end curvatures is the arc of that radius', () => {
    const arc = buildRoadGeometry(road([{ kind: 'arc', length: 70, ...flat, radius: -40 }], 1));
    const clothoid = buildRoadGeometry(
      road(
        [{ kind: 'clothoid', length: 70, ...flat, curvatureStart: -1 / 40, curvatureEnd: -1 / 40 }],
        1,
      ),
    );
    for (const s of [0, 3, 22.5, 50, 70]) {
      const a = sampleRoad(arc, s).position;
      const c = sampleRoad(clothoid, s).position;
      expect(Math.hypot(a.x - c.x, a.z - c.z)).toBeLessThan(1e-9);
    }
  });

  it('a clothoid follows its heading integral (to 0.1 mm against brute force)', () => {
    const g = buildRoadGeometry(winding);
    for (const s of [55, 140, 180, 215, 245]) {
      const p = sampleRoad(g, s).position;
      const ref = referencePosition(g, s);
      expect(Math.hypot(p.x - ref.x, p.z - ref.z)).toBeLessThan(1e-4);
    }
    // Heading through a clothoid changes by its mean curvature times its length.
    expect(sampleRoad(g, 70).heading - sampleRoad(g, 40).heading).toBeCloseTo(30 / 80 / 2, 12);
  });

  it('is continuous in position, heading and curvature at every clothoid join', () => {
    for (const r of [winding, tinyScenario.roads[0] as Road]) {
      const g = buildRoadGeometry(r);
      for (const join of g.segmentStations.slice(1)) {
        const before = sampleRoad(g, join - 1e-7);
        const after = sampleRoad(g, join + 1e-7);
        const at = sampleRoad(g, join);
        expect(Math.abs(after.heading - before.heading)).toBeLessThan(1e-7);
        expect(Math.abs(after.curvature - before.curvature)).toBeLessThan(1e-7);
        expect(
          Math.hypot(after.position.x - before.position.x, after.position.z - before.position.z),
        ).toBeLessThan(1e-6);
        expect(Math.abs(at.position.y - before.position.y)).toBeLessThan(1e-6);
      }
    }
  });

  it('grade and bank give the right heights', () => {
    const g = buildRoadGeometry(
      road(
        [
          { kind: 'straight', length: 100, grade: 0.05, bank: 0.04, width: 7 },
          { kind: 'straight', length: 100, grade: -0.03, bank: -0.02, width: 7 },
        ],
        0,
        { x: 0, y: 10, z: 0 },
      ),
    );
    // Outside the blend zone the profile is the unblended one.
    expect(sampleRoad(g, 50).position.y).toBeCloseTo(12.5, 12);
    expect(sampleRoad(g, 150).position.y).toBeCloseTo(15 - 1.5, 12);
    expect(sampleRoad(g, 200).position.y).toBeCloseTo(10 + 5 - 3, 12);
    // Bank + lowers the left edge by (w/2)·tan(bank).
    const mid = sampleRoad(g, 50);
    expect(roadSurfacePoint(mid, 3.5).y).toBeCloseTo(12.5 - 3.5 * Math.tan(0.04), 12);
    expect(roadSurfacePoint(mid, -3.5).y).toBeCloseTo(12.5 + 3.5 * Math.tan(0.04), 12);
    // Across the join, grade and bank ramp linearly and the slope stays continuous.
    const h = JOIN_BLEND_HALF_LENGTH;
    expect(sampleRoad(g, 100).grade).toBeCloseTo(0.01, 12);
    expect(sampleRoad(g, 100).bank).toBeCloseTo(0.01, 12);
    expect(sampleRoad(g, 100 - h).grade).toBeCloseTo(0.05, 12);
    expect(sampleRoad(g, 100 + h).grade).toBeCloseTo(-0.03, 12);
    for (let s = 85; s <= 115; s += 0.5) {
      const e = 1e-4;
      const slope = (sampleRoad(g, s + e).position.y - sampleRoad(g, s - e).position.y) / (2 * e);
      expect(slope).toBeCloseTo(sampleRoad(g, s).grade, 6);
    }
  });

  it('clamps stations to the road and rejects non-finite ones', () => {
    const g = buildRoadGeometry(winding);
    expect(sampleRoad(g, -5).station).toBe(0);
    expect(sampleRoad(g, 1e6).station).toBe(g.length);
    expect(() => sampleRoad(g, Number.NaN)).toThrow();
  });
});

describe('stationAt', () => {
  it('finds the station and offset of points beside the road', () => {
    const g = buildRoadGeometry(winding);
    for (const [station, offset] of [
      [0.5, 0],
      [33.3, 2.1],
      [120, -3.4],
      [190, 1.0],
      [205, -6],
      [289, 3],
    ] as const) {
      const p = roadSurfacePoint(sampleRoad(g, station), offset);
      const found = stationAt(g, p);
      expect(found.station).toBeCloseTo(station, 3);
      expect(found.offset).toBeCloseTo(offset, 3);
      expect(found.distance).toBeCloseTo(Math.abs(offset), 3);
      const hinted = stationAt(g, p, station + 20, 30);
      expect(hinted.station).toBeCloseTo(station, 3);
    }
  });
});

describe('road surface mesh', () => {
  const tinyRoad = tinyScenario.roads[0] as Road;

  function centreErrors(r: Road, patches = tinyScenario.surfacePatches): number {
    const g = buildRoadGeometry(r);
    const mesh = buildRoadSurfaceMesh(g, patches);
    const mid = (mesh.columns - 1) / 2;
    let worst = 0;
    for (let row = 0; row < mesh.rows - 1; row++) {
      const a = row * mesh.columns + mid;
      const b = a + mesh.columns;
      const sa = mesh.stations[a] as number;
      const sb = mesh.stations[b] as number;
      // The mesh edge between two centre vertices, compared with the centreline it stands for.
      for (let k = 0; k <= 8; k++) {
        const f = k / 8;
        const truth = sampleRoad(g, sa + (sb - sa) * f).position;
        const p = mesh.positions;
        const x = (p[3 * a] as number) + ((p[3 * b] as number) - (p[3 * a] as number)) * f;
        const y =
          (p[3 * a + 1] as number) + ((p[3 * b + 1] as number) - (p[3 * a + 1] as number)) * f;
        const z =
          (p[3 * a + 2] as number) + ((p[3 * b + 2] as number) - (p[3 * a + 2] as number)) * f;
        worst = Math.max(worst, Math.hypot(x - truth.x, y - truth.y, z - truth.z));
      }
    }
    return worst;
  }

  it('agrees with the centreline within 1 cm everywhere along it (render mesh and collider)', () => {
    expect(centreErrors(tinyRoad)).toBeLessThan(0.01);
    expect(centreErrors(winding, [])).toBeLessThan(0.01);
  });

  it('puts its edges on the sampled road edges and covers the whole length', () => {
    const g = buildRoadGeometry(tinyRoad);
    const mesh = buildRoadSurfaceMesh(g, tinyScenario.surfacePatches);
    expect(mesh.stations[0]).toBe(0);
    expect(mesh.stations[mesh.stations.length - 1]).toBe(TINY_ROAD_LENGTH);
    for (let row = 0; row < mesh.rows; row += 7) {
      const sample = sampleRoad(g, mesh.stations[row * mesh.columns] as number);
      for (const [column, offset] of [
        [0, -sample.width / 2],
        [mesh.columns - 1, sample.width / 2],
      ] as const) {
        const v = row * mesh.columns + column;
        const edge = roadSurfacePoint(sample, offset);
        expect(mesh.positions[3 * v]).toBeCloseTo(edge.x, 4);
        expect(mesh.positions[3 * v + 1]).toBeCloseTo(edge.y, 4);
        expect(mesh.positions[3 * v + 2]).toBeCloseTo(edge.z, 4);
      }
    }
  });

  it('has every triangle facing up', () => {
    for (const r of [tinyRoad, winding]) {
      const mesh = buildRoadSurfaceMesh(buildRoadGeometry(r));
      const p = mesh.positions;
      for (let t = 0; t < mesh.indices.length; t += 3) {
        const a = mesh.indices[t] as number;
        const b = mesh.indices[t + 1] as number;
        const c = mesh.indices[t + 2] as number;
        const ux = (p[3 * b] as number) - (p[3 * a] as number);
        const uz = (p[3 * b + 2] as number) - (p[3 * a + 2] as number);
        const vx = (p[3 * c] as number) - (p[3 * a] as number);
        const vz = (p[3 * c + 2] as number) - (p[3 * a + 2] as number);
        expect(uz * vx - ux * vz).toBeGreaterThan(0); // y of (u × v)
      }
    }
  });

  it('carries the surface patches per vertex and per triangle', () => {
    const g = buildRoadGeometry(tinyRoad);
    const mesh = buildRoadSurfaceMesh(g, tinyScenario.surfacePatches);
    const dry = SURFACE_IDS.indexOf('dryAsphalt');
    const snow = SURFACE_IDS.indexOf('packedSnow');
    // A row starts exactly at the patch end, so no triangle straddles it.
    expect(Array.from(mesh.stations)).toContain(40);
    for (let t = 0; t < mesh.triangleSurfaces.length; t++) {
      const station = mesh.stations[mesh.indices[3 * t] as number] as number;
      expect(mesh.triangleSurfaces[t]).toBe(station < 40 ? dry : snow);
    }
    for (let v = 0; v < mesh.vertexSurfaces.length; v++) {
      expect(mesh.vertexSurfaces[v]).toBe((mesh.stations[v] as number) <= 40 ? dry : snow);
    }
    expect(surfaceAt(tinyRoad, tinyScenario.surfacePatches, 39, 0)).toBe('dryAsphalt');
    expect(surfaceAt(tinyRoad, tinyScenario.surfacePatches, 41, 0)).toBe('packedSnow');
  });

  it('is identical when built twice', () => {
    const a = buildRoadSurfaceMesh(buildRoadGeometry(winding));
    const b = buildRoadSurfaceMesh(buildRoadGeometry(winding));
    expect(a.positions).toEqual(b.positions);
    expect(a.indices).toEqual(b.indices);
  });

  it('rejects an odd number of strips (no centreline column)', () => {
    expect(() =>
      buildRoadSurfaceMesh(buildRoadGeometry(winding), [], { lateralDivisions: 5 }),
    ).toThrow();
  });
});
