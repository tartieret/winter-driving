import { describe, expect, it } from 'vitest';
import { tinyScenario } from './examples/tiny';
import {
  buildRoadGeometry,
  buildRoadSurfaceMesh,
  roadSurfacePoint,
  sampleRoad,
  stationAt,
  type RoadGeometry,
} from './geometry';
import {
  BRIDGE_DROP,
  FLAT_DISTANCE,
  ROAD_CLEARANCE,
  buildTerrainMesh,
  snowbankShape,
  terrainColumnDistances,
  terrainNoise,
} from './terrain';
import type { Road, RoadSegment, Terrain } from './types';

const geometries = tinyScenario.roads.map(buildRoadGeometry);
const patches = tinyScenario.surfacePatches;

function build(terrain: Partial<Terrain> = {}) {
  return buildTerrainMesh(geometries, { ...tinyScenario.terrain, ...terrain }, patches);
}

describe('terrain', () => {
  it('is identical for the same seed and differs for another seed', () => {
    const a = build();
    const b = build();
    expect(a.positions).toEqual(b.positions);
    expect(a.indices).toEqual(b.indices);
    expect(new Uint8Array(a.positions.buffer)).toEqual(new Uint8Array(b.positions.buffer));
    const c = build({ seed: 43 });
    expect(c.positions).not.toEqual(a.positions);
    // Only the heights change with the seed.
    for (let i = 0; i < a.positions.length; i += 3) {
      expect(c.positions[i]).toBe(a.positions[i]);
      expect(c.positions[i + 2]).toBe(a.positions[i + 2]);
    }
  });

  it('noise is deterministic, bounded and smooth', () => {
    let min = Infinity;
    let max = -Infinity;
    for (let x = -500; x <= 500; x += 7.3) {
      for (let z = -500; z <= 500; z += 11.1) {
        const n = terrainNoise(1234, x, z);
        expect(terrainNoise(1234, x, z)).toBe(n);
        min = Math.min(min, n);
        max = Math.max(max, n);
        expect(Math.abs(terrainNoise(1234, x + 0.01, z) - n)).toBeLessThan(0.01);
      }
    }
    expect(min).toBeGreaterThanOrEqual(-1);
    expect(max).toBeLessThanOrEqual(1);
    expect(max - min).toBeGreaterThan(0.5);
  });

  it('meets the road edges exactly, vertex for vertex', () => {
    const road = buildRoadSurfaceMesh(geometries[0] as RoadGeometry, patches);
    const terrain = build();
    const columns = terrainColumnDistances(tinyScenario.terrain.extent).length;
    const rows = road.rows;
    // Left ribbon first, then right; column 0 of each is the edge.
    for (let r = 0; r < rows; r++) {
      const left = r * columns;
      const right = rows * columns + r * columns;
      const roadLeft = r * road.columns + road.columns - 1;
      const roadRight = r * road.columns;
      for (let k = 0; k < 3; k++) {
        expect(terrain.positions[3 * left + k]).toBe(road.positions[3 * roadLeft + k]);
        expect(terrain.positions[3 * right + k]).toBe(road.positions[3 * roadRight + k]);
      }
    }
  });

  it('raises a snowbank of the scenario height beside the road, and relief further out', () => {
    const height = tinyScenario.terrain.snowbankHeight;
    expect(snowbankShape(0)).toBe(0);
    expect(snowbankShape(1.8)).toBe(1);
    expect(snowbankShape(5)).toBe(0);
    const terrain = build();
    const columns = terrainColumnDistances(tinyScenario.terrain.extent);
    const plateau = columns.indexOf(1.8);
    expect(plateau).toBeGreaterThan(0);
    // On the straight (no curve shortening), within the flat zone, height = edge + snowbank.
    for (let r = 0; r < 30; r++) {
      const edge = r * columns.length;
      const bank = edge + plateau;
      expect(terrain.edgeDistances[bank]).toBeCloseTo(1.8, 6);
      expect(
        (terrain.positions[3 * bank + 1] as number) - (terrain.positions[3 * edge + 1] as number),
      ).toBeCloseTo(height, 5);
    }
    const flat = build({ snowbankHeight: 0 });
    let maxRelief = 0;
    for (let v = 0; v < flat.edgeDistances.length; v++) {
      const d = flat.edgeDistances[v] as number;
      const edge = v - (v % columns.length);
      const dy = Math.abs(
        (flat.positions[3 * v + 1] as number) - (flat.positions[3 * edge + 1] as number),
      );
      if (d <= FLAT_DISTANCE) expect(dy).toBeLessThan(1e-4);
      else maxRelief = Math.max(maxRelief, dy);
    }
    expect(maxRelief).toBeGreaterThan(0.2);
  });

  it('drops away under a bridge', () => {
    const bridged = build({ bridges: [{ road: 'main', stationStart: 20, stationEnd: 80 }] });
    const plain = build();
    const columns = terrainColumnDistances(tinyScenario.terrain.extent).length;
    const road = buildRoadSurfaceMesh(geometries[0] as RoadGeometry, patches);
    const row = Array.from(
      { length: road.rows },
      (_, r) => road.stations[r * road.columns],
    ).indexOf(50);
    expect(row).toBeGreaterThan(0);
    const v = row * columns + 3; // a near column, inside the snowbank
    expect(
      (plain.positions[3 * v + 1] as number) - (bridged.positions[3 * v + 1] as number),
    ).toBeGreaterThan(BRIDGE_DROP - 0.01);
  });

  it('has every triangle facing up and does not fold inside a tight curve', () => {
    const hairpin: Road = {
      id: 'h',
      start: { position: { x: 0, y: 0, z: 0 }, heading: 0 },
      segments: [{ kind: 'arc', length: 40, grade: 0, bank: 0, width: 7, radius: 12 }],
      surface: 'packedSnow',
    };
    const terrain = buildTerrainMesh([buildRoadGeometry(hairpin)], {
      ...tinyScenario.terrain,
      bridges: [],
    });
    const all = [terrain, build()];
    for (const mesh of all) {
      const p = mesh.positions;
      for (let t = 0; t < mesh.indices.length; t += 3) {
        const a = mesh.indices[t] as number;
        const b = mesh.indices[t + 1] as number;
        const c = mesh.indices[t + 2] as number;
        const ux = (p[3 * b] as number) - (p[3 * a] as number);
        const uz = (p[3 * b + 2] as number) - (p[3 * a + 2] as number);
        const vx = (p[3 * c] as number) - (p[3 * a] as number);
        const vz = (p[3 * c + 2] as number) - (p[3 * a + 2] as number);
        expect(uz * vx - ux * vz).toBeGreaterThan(0);
      }
    }
  });

  /**
   * The largest height of a terrain vertex above the surface of a road whose paved footprint holds
   * it (plan), over all roads, and how many vertices lie in some footprint other than at their own
   * edge. `ownEdgeCount` vertices per ribbon row are the shared edges, which sit on their road.
   */
  function worstRiseThroughRoads(mesh: { positions: Float32Array }, roads: readonly Road[]) {
    const roadGeometries = roads.map(buildRoadGeometry);
    let worst = -Infinity;
    let inside = 0;
    const p = mesh.positions;
    for (let v = 0; v < p.length / 3; v++) {
      const x = p[3 * v] as number;
      const y = p[3 * v + 1] as number;
      const z = p[3 * v + 2] as number;
      for (const g of roadGeometries) {
        const at = stationAt(g, { x, z });
        if (at.station <= 0 || at.station >= g.length) continue;
        const sample = sampleRoad(g, at.station);
        // Strictly inside the footprint (the ribbons' own edge vertices sit on the edge itself).
        if (Math.abs(at.offset) >= sample.width / 2 - 1e-3) continue;
        inside++;
        worst = Math.max(worst, y - roadSurfacePoint(sample, at.offset).y);
      }
    }
    return { worst, inside };
  }

  function straightRoad(id: string, x: number, y: number, grade = 0): Road {
    return {
      id,
      start: { position: { x, y, z: 0 }, heading: 0 },
      segments: [{ kind: 'straight', length: 300, grade, bank: 0, width: 7 }],
      surface: 'packedSnow',
    };
  }

  it('never rises through a neighbouring road: two parallel roads 20 m apart', () => {
    const terrain: Terrain = {
      seed: 7,
      extent: 40,
      snowbankHeight: 1,
      surface: 'packedSnow',
      bridges: [],
    };
    // Same level, the right road 3 m lower, and the right road climbing past the left one.
    const cases: Road[][] = [
      [straightRoad('a', 0, 0), straightRoad('b', 20, 0)],
      [straightRoad('a', 0, 0), straightRoad('b', 20, -3)],
      [straightRoad('a', 0, 0), straightRoad('b', 20, -6, 0.04)],
    ];
    for (const roads of cases) {
      const mesh = buildTerrainMesh(roads.map(buildRoadGeometry), terrain);
      const { worst, inside } = worstRiseThroughRoads(mesh, roads);
      // Each ribbon reaches 40 m out, so it covers the other road along its whole length.
      expect(inside).toBeGreaterThan(200);
      expect(worst).toBeLessThanOrEqual(-ROAD_CLEARANCE + 1e-4);
    }
  });

  it('never rises through another leg of the same road (a switchback)', () => {
    const segment = (kind: RoadSegment['kind'], extra: object): RoadSegment =>
      ({ kind, length: 80, grade: 0.08, bank: 0, width: 7, ...extra }) as RoadSegment;
    const switchback: Road = {
      id: 's',
      start: { position: { x: 0, y: 0, z: 0 }, heading: 0 },
      segments: [
        segment('straight', {}),
        { ...segment('arc', { radius: 12 }), length: Math.PI * 12 },
        segment('straight', {}),
      ],
      surface: 'packedSnow',
    };
    const mesh = buildTerrainMesh([buildRoadGeometry(switchback)], {
      ...tinyScenario.terrain,
      extent: 40,
      bridges: [],
    });
    const { worst, inside } = worstRiseThroughRoads(mesh, [switchback]);
    expect(inside).toBeGreaterThan(50);
    expect(worst).toBeLessThanOrEqual(-ROAD_CLEARANCE + 1e-4);
  });

  it('leaves a lone road alone: no ribbon reaches over its own road', () => {
    // The edge and snowbank tests above check the clamp does not lower a ribbon near its own
    // station; here no vertex lies over the road at all.
    const { inside } = worstRiseThroughRoads(build(), tinyScenario.roads);
    expect(inside).toBe(0);
  });

  it('spaces the columns from the edge out to the extent', () => {
    for (const extent of [0.3, 5, 30, 200]) {
      const d = terrainColumnDistances(extent);
      expect(d[0]).toBe(0);
      expect(d[d.length - 1]).toBe(extent);
      for (let i = 1; i < d.length; i++) expect(d[i] as number).toBeGreaterThan(d[i - 1] as number);
    }
  });
});
