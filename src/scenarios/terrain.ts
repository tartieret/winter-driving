/**
 * Terrain around the roads (docs/spec.md, section 6.1): a seeded height function, flattened to meet
 * each road edge exactly, with a snowbank along the edge, as plain typed arrays shared by the
 * renderer and the Rapier collider (#18).
 *
 * Pure TypeScript: no DOM, no Three.js, no clock, no Math.random. The same seed and roads give
 * bit-identical output on the same browser.
 *
 * Shape. The terrain is a ribbon on each side of each road, from the paved edge out to
 * `terrain.extent`, sampled at the road mesh's own stations (so its inner edge is the road mesh's
 * edge, vertex for vertex: no gap and no step). Across the ribbon, columns are dense near the edge
 * (the snowbank) and sparser further out. The height at a point is
 *
 *     road edge height + relief(d) · noise(x, z) + snowbank(d) - bridge drop
 *
 * where d is the horizontal distance from the paved edge: the noise fades in from
 * `FLAT_DISTANCE` to `FLAT_DISTANCE + RELIEF_RAMP`, so the ground next to the road follows the
 * road, and the noise is a function of the world position, so ribbons that overlap agree on it.
 * A ribbon rather than one rectangular grid keeps a 10 km highway at a few hundred thousand
 * vertices. On the inside of a curve tighter than the extent, the ribbon is shortened so it does
 * not fold over itself.
 *
 * Neighbouring roads. A ribbon can reach over another road (two roads side by side, the legs of a
 * switchback, a road passing near the end of another). There the terrain is clamped below that
 * road: inside its paved footprint at most `ROAD_CLEARANCE` under its surface, and beyond its edge
 * rising no faster than `ROAD_CLAMP_SLOPE`, out to `ROAD_CLAMP_REACH`. So the terrain never pokes
 * through a road surface (it would be a hidden wall for the collider, #18), wherever two ribbons
 * overlap. For a ribbon's own road, only the parts of the road well away from the ribbon's
 * station count (another leg of the same road), so a ribbon never clamps its own edge or snowbank.
 */

import type { Vec3 } from '../physics/types';
import {
  LOOKUP_STEP,
  roadMeshStations,
  roadPlanTable,
  roadSurfacePoint,
  sampleRoad,
  stationAt,
  type CentrelineSample,
  type RoadGeometry,
  type RoadMeshOptions,
} from './geometry';
import type { SurfacePatch, Terrain } from './types';

/** Largest height of the natural relief above or below the road edge, m. */
export const TERRAIN_RELIEF = 4;

/** Width beside the road where the ground stays at the edge's height (plus the snowbank), m. */
export const FLAT_DISTANCE = 4;

/** Distance over which the relief fades in beyond `FLAT_DISTANCE`, m. */
export const RELIEF_RAMP = 16;

/** How far the terrain drops under a bridge, m, and over what length it falls at each end. */
export const BRIDGE_DROP = 8;
export const BRIDGE_RAMP = 6;

/** Clearance kept between the terrain and the surface of a road it would rise through, m. */
export const ROAD_CLEARANCE = 0.1;
/** Steepest rise of clamped terrain away from a road's edge, rise over run. */
export const ROAD_CLAMP_SLOPE = 1;
/** How far beyond a road's paved edge the clamp reaches, m. */
export const ROAD_CLAMP_REACH = 20;
/**
 * Stations of a ribbon's own road within this much of (its distance from the centreline) on
 * either side of the ribbon's station are its own neighbourhood and do not clamp it, m.
 */
const OWN_ROAD_WINDOW_MARGIN = 2;
/**
 * A part of a ribbon's own road counts as another leg (a switchback, a loop) when its plan
 * distance from the ribbon's station is under this share of the station difference; less
 * folded parts of the road cannot rise above the ribbon (they are beside or ahead of it).
 */
const OTHER_LEG_RATIO = 0.8;
/** Cell size of the spatial index of road centrelines used by the clamp, m. */
const CLAMP_CELL = 8;
/**
 * Bounds used to skip roads that cannot clamp a vertex: how far the surface can lie below the
 * centreline height at the nearest table point, per metre of half-width (tan of the largest bank,
 * 0.15 rad, rounded up) and in total for a table step at the largest grade (0.15), m.
 */
const SURFACE_SPREAD_PER_HALF_WIDTH = 0.16;
const SURFACE_SPREAD = 0.2;

/** Snowbank profile across, distances from the paved edge, m: rise from..to, fall from..to. */
export const SNOWBANK_PROFILE = { riseStart: 0.4, riseEnd: 1.4, fallStart: 2.2, fallEnd: 3.6 };

/** Wavelengths (m) and weights of the noise octaves. */
const OCTAVES = [
  { wavelength: 90, weight: 1 },
  { wavelength: 35, weight: 0.4 },
  { wavelength: 14, weight: 0.15 },
] as const;
const OCTAVE_WEIGHT_SUM = OCTAVES.reduce((sum, o) => sum + o.weight, 0);

/** Distances of the ribbon columns from the paved edge, before the extent cuts them, m. */
const NEAR_COLUMNS = [0, 0.4, 0.9, 1.4, 1.8, 2.2, 2.9, 3.6, 4.5] as const;
/** Beyond the near columns, each column is this much further out than the previous one. */
const COLUMN_GROWTH = 1.35;

/** Smallest share of the curve radius the inner ribbon may reach towards the curve's centre. */
const INNER_REACH = 0.7;

/** A 32-bit integer hash of a lattice point and a seed, mapped to [-1, 1]. */
function hash(ix: number, iz: number, seed: number): number {
  let h = (seed ^ Math.imul(ix, 0x27d4eb2d) ^ Math.imul(iz, 0x165667b1)) | 0;
  h ^= h >>> 15;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return ((h >>> 0) / 0xffffffff) * 2 - 1;
}

function fade(t: number): number {
  return t * t * t * (t * (t * 6 - 15) + 10);
}

/** Smooth step from 0 at `a` to 1 at `b`. */
export function smoothstep(a: number, b: number, x: number): number {
  const t = Math.min(Math.max((x - a) / (b - a), 0), 1);
  return t * t * (3 - 2 * t);
}

/**
 * Seeded value noise on a square lattice of spacing `wavelength`, in [-1, 1], smooth (C2) in x
 * and z. Deterministic: integer hashing only.
 */
export function valueNoise(seed: number, x: number, z: number, wavelength: number): number {
  const fx = x / wavelength;
  const fz = z / wavelength;
  const ix = Math.floor(fx);
  const iz = Math.floor(fz);
  const tx = fade(fx - ix);
  const tz = fade(fz - iz);
  const a = hash(ix, iz, seed);
  const b = hash(ix + 1, iz, seed);
  const c = hash(ix, iz + 1, seed);
  const d = hash(ix + 1, iz + 1, seed);
  const top = a + (b - a) * tx;
  const bottom = c + (d - c) * tx;
  return top + (bottom - top) * tz;
}

/** The terrain's relief at a world point, in [-1, 1] (several octaves of `valueNoise`). */
export function terrainNoise(seed: number, x: number, z: number): number {
  let sum = 0;
  OCTAVES.forEach((octave, i) => {
    // Each octave gets its own lattice, derived from the seed.
    const octaveSeed = (seed + Math.imul(i + 1, 0x9e3779b9)) | 0;
    sum += octave.weight * valueNoise(octaveSeed, x, z, octave.wavelength);
  });
  return sum / OCTAVE_WEIGHT_SUM;
}

/** Snowbank height factor at a distance from the paved edge, 0..1. */
export function snowbankShape(distance: number): number {
  const p = SNOWBANK_PROFILE;
  return (
    smoothstep(p.riseStart, p.riseEnd, distance) *
    (1 - smoothstep(p.fallStart, p.fallEnd, distance))
  );
}

/** Column distances from the paved edge out to `extent`, m, increasing, starting at 0. */
export function terrainColumnDistances(extent: number): number[] {
  if (!(extent > 0)) throw new Error(`terrain extent must be > 0 (got ${extent})`);
  const distances: number[] = [];
  for (const d of NEAR_COLUMNS) if (d < extent) distances.push(d);
  let step =
    (NEAR_COLUMNS[NEAR_COLUMNS.length - 1] as number) -
    (NEAR_COLUMNS[NEAR_COLUMNS.length - 2] as number);
  let d = distances[distances.length - 1] as number;
  for (;;) {
    step *= COLUMN_GROWTH;
    d += step;
    if (d >= extent - 0.5 * step) break;
    distances.push(d);
  }
  distances.push(extent);
  return distances;
}

/** How far a station sits inside a bridge on this road, 0 (none) to 1 (deck well clear). */
function bridgeFactor(geometry: RoadGeometry, terrain: Terrain, station: number): number {
  let f = 0;
  for (const b of terrain.bridges) {
    if (b.road !== geometry.road.id) continue;
    const inside = Math.min(station - b.stationStart, b.stationEnd - station);
    f = Math.max(f, Math.min(Math.max(inside / BRIDGE_RAMP, 0), 1));
  }
  return f;
}

/** A grid of every road's centreline table points, to find roads near a terrain vertex fast. */
interface RoadIndex {
  geometries: readonly RoadGeometry[];
  tables: Float64Array[];
  /** Centreline height at each table point, m. */
  heights: Float64Array[];
  /** Widest half-width of each road, m. */
  halfWidths: number[];
  /** Cell key to a flat list of (road index, table index) pairs. */
  cells: Map<number, number[]>;
  /** Cells to search around a vertex in each direction. */
  cellReach: number;
}

function cellKey(ix: number, iz: number): number {
  return (ix + 0x8000) * 0x10000 + (iz + 0x8000);
}

function buildRoadIndex(geometries: readonly RoadGeometry[]): RoadIndex {
  const cells = new Map<number, number[]>();
  const tables = geometries.map(roadPlanTable);
  const heights = geometries.map((g, r) => {
    const n = (tables[r] as Float64Array).length / 2;
    const out = new Float64Array(n);
    const sample = sampleRoad(g, 0);
    for (let i = 0; i < n; i++)
      out[i] = sampleRoad(g, Math.min(i * LOOKUP_STEP, g.length), sample).position.y;
    return out;
  });
  const halfWidths = geometries.map((g) => Math.max(...g.road.segments.map((s) => s.width / 2)));
  tables.forEach((table, r) => {
    for (let i = 0; i < table.length / 2; i++) {
      const key = cellKey(
        Math.floor((table[2 * i] as number) / CLAMP_CELL),
        Math.floor((table[2 * i + 1] as number) / CLAMP_CELL),
      );
      let list = cells.get(key);
      if (!list) cells.set(key, (list = []));
      list.push(r, i);
    }
  });
  const reach = Math.max(...halfWidths) + ROAD_CLAMP_REACH;
  return {
    geometries,
    tables,
    heights,
    halfWidths,
    cells,
    cellReach: Math.ceil(reach / CLAMP_CELL),
  };
}

/**
 * The height of the terrain at (x, z), `height`, lowered where needed so it stays below every
 * road nearby (see the file header). `own` is the ribbon's road index, `ownStation` its station
 * and `ownDistance` the vertex's horizontal distance from that road's centreline.
 */
function clampBelowRoads(
  index: RoadIndex,
  x: number,
  z: number,
  height: number,
  own: number,
  ownStation: number,
  ownDistance: number,
  bestD2: Float64Array,
  bestI: Int32Array,
  sample: CentrelineSample,
  point: Vec3,
): number {
  bestD2.fill(Infinity);
  const cx = Math.floor(x / CLAMP_CELL);
  const cz = Math.floor(z / CLAMP_CELL);
  const ownWindow = ownDistance + OWN_ROAD_WINDOW_MARGIN;
  for (let ix = cx - index.cellReach; ix <= cx + index.cellReach; ix++) {
    for (let iz = cz - index.cellReach; iz <= cz + index.cellReach; iz++) {
      const list = index.cells.get(cellKey(ix, iz));
      if (!list) continue;
      for (let k = 0; k < list.length; k += 2) {
        const r = list[k] as number;
        const i = list[k + 1] as number;
        if (r === own && Math.abs(i * LOOKUP_STEP - ownStation) <= ownWindow) continue;
        const table = index.tables[r] as Float64Array;
        const dx = x - (table[2 * i] as number);
        const dz = z - (table[2 * i + 1] as number);
        const d2 = dx * dx + dz * dz;
        if (d2 < (bestD2[r] as number)) {
          bestD2[r] = d2;
          bestI[r] = i;
        }
      }
    }
  }
  let ceiling = height;
  for (let r = 0; r < index.geometries.length; r++) {
    const half = index.halfWidths[r] as number;
    const reach = half + ROAD_CLAMP_REACH;
    if (!((bestD2[r] as number) <= reach * reach)) continue;
    // Skip the exact search when even the lowest ceiling this road could set is above the terrain:
    // the road surface is at most `SURFACE_SPREAD` below its nearest table point's height, and the
    // footprint is at least the table distance less half a table step (plus the half-width) away.
    const nearest = bestI[r] as number;
    const lowest =
      ((index.heights[r] as Float64Array)[nearest] as number) -
      SURFACE_SPREAD_PER_HALF_WIDTH * half -
      SURFACE_SPREAD -
      ROAD_CLEARANCE +
      ROAD_CLAMP_SLOPE * Math.max(Math.sqrt(bestD2[r] as number) - half - LOOKUP_STEP, 0);
    if (lowest >= ceiling) continue;
    const geometry = index.geometries[r] as RoadGeometry;
    // Refine around the nearest table point only (search radius 0), so for the ribbon's own road
    // the result stays outside the excluded neighbourhood.
    const location = stationAt(geometry, { x, z }, nearest * LOOKUP_STEP, 0);
    sampleRoad(geometry, location.station, sample);
    const width = sample.width / 2;
    // Any distance along the road from the found station counts too: beyond either end, or where
    // the refinement stopped at the edge of its range (next to the excluded neighbourhood).
    const along = Math.sqrt(Math.max(location.distance ** 2 - location.offset ** 2, 0));
    const excess = Math.hypot(Math.max(Math.abs(location.offset) - width, 0), along);
    if (excess > ROAD_CLAMP_REACH) continue;
    roadSurfacePoint(sample, Math.min(Math.max(location.offset, -width), width), point);
    ceiling = Math.min(ceiling, point.y - ROAD_CLEARANCE + ROAD_CLAMP_SLOPE * excess);
  }
  return ceiling;
}

/**
 * For each row of a ribbon's road, whether any other road, or another leg of the same road, comes
 * near enough to a vertex of the row (within `extent` of the edge) to clamp it. Rows with
 * nothing near skip the per-vertex search: a lone road costs one query per row.
 */
function rowsNearOtherRoads(
  index: RoadIndex,
  own: number,
  stations: readonly number[],
  extent: number,
): Uint8Array {
  const flags = new Uint8Array(stations.length);
  const geometry = index.geometries[own] as RoadGeometry;
  const ownHalf = index.halfWidths[own] as number;
  const maxHalf = Math.max(...index.halfWidths);
  const radius = ownHalf + extent + maxHalf + ROAD_CLAMP_REACH + LOOKUP_STEP;
  const cellReach = Math.ceil(radius / CLAMP_CELL);
  const sample = sampleRoad(geometry, 0);
  stations.forEach((station, row) => {
    sampleRoad(geometry, station, sample);
    const x = sample.position.x;
    const z = sample.position.z;
    const cx = Math.floor(x / CLAMP_CELL);
    const cz = Math.floor(z / CLAMP_CELL);
    for (let ix = cx - cellReach; ix <= cx + cellReach && !flags[row]; ix++) {
      for (let iz = cz - cellReach; iz <= cz + cellReach && !flags[row]; iz++) {
        const list = index.cells.get(cellKey(ix, iz));
        if (!list) continue;
        for (let k = 0; k < list.length; k += 2) {
          const r = list[k] as number;
          const i = list[k + 1] as number;
          const table = index.tables[r] as Float64Array;
          const distance = Math.hypot(
            x - (table[2 * i] as number),
            z - (table[2 * i + 1] as number),
          );
          if (distance > radius) continue;
          if (r === own) {
            const apart = Math.abs(i * LOOKUP_STEP - station);
            if (apart <= ownHalf + OWN_ROAD_WINDOW_MARGIN) continue;
            if (distance >= OTHER_LEG_RATIO * apart) continue;
          }
          flags[row] = 1;
          break;
        }
      }
    }
  });
  return flags;
}

/** The terrain as plain arrays: ribbons on both sides of every road, in one triangle list. */
export interface TerrainMesh {
  /** x, y, z per vertex, world frame, m. */
  positions: Float32Array;
  /** Three vertex indices per triangle, counter-clockwise seen from above (normals up). */
  indices: Uint32Array;
  /** Horizontal distance of each vertex from the paved edge it starts at, m. */
  edgeDistances: Float32Array;
  /** Index (in the geometries passed) of the road whose ribbon holds each vertex. */
  roadIndices: Uint16Array;
  /** Station of each vertex's ribbon row on that road, m (for scenery by station range). */
  stations: Float32Array;
}

/**
 * Builds the terrain around roads. Pass the same patches and road mesh options as the road
 * surface mesh (`buildRoadSurfaceMesh`), so the ribbons share its rows and meet its edges exactly.
 */
export function buildTerrainMesh(
  geometries: readonly RoadGeometry[],
  terrain: Terrain,
  patches: readonly SurfacePatch[] = [],
  options: RoadMeshOptions = {},
): TerrainMesh {
  const columns = terrainColumnDistances(terrain.extent);
  const columnCount = columns.length;
  const ribbons = geometries.map((g) => ({
    geometry: g,
    stations: roadMeshStations(g, patches, options),
  }));
  const vertexCount = ribbons.reduce((n, r) => n + 2 * r.stations.length * columnCount, 0);
  const triangleCount = ribbons.reduce(
    (n, r) => n + 2 * 2 * (r.stations.length - 1) * (columnCount - 1),
    0,
  );
  const positions = new Float32Array(3 * vertexCount);
  const edgeDistances = new Float32Array(vertexCount);
  const roadIndices = new Uint16Array(vertexCount);
  const vertexStations = new Float32Array(vertexCount);
  const indices = new Uint32Array(3 * triangleCount);
  let v = 0;
  let t = 0;
  const edge: Vec3 = { x: 0, y: 0, z: 0 };
  const roadIndex = buildRoadIndex(geometries);
  const bestD2 = new Float64Array(geometries.length);
  const bestI = new Int32Array(geometries.length);
  const clampPoint: Vec3 = { x: 0, y: 0, z: 0 };

  for (const [own, { geometry, stations }] of ribbons.entries()) {
    const sample = sampleRoad(geometry, 0);
    const clampSample = sampleRoad(geometry, 0);
    const nearOther = rowsNearOtherRoads(roadIndex, own, stations, terrain.extent);
    for (const side of [1, -1] as const) {
      const first = v;
      for (const [row, station] of stations.entries()) {
        sampleRoad(geometry, station, sample);
        const half = sample.width / 2;
        roadSurfacePoint(sample, side * half, edge);
        // Outward horizontal direction: left (side +1) or right (side -1).
        const outX = -side * Math.cos(sample.heading);
        const outZ = side * Math.sin(sample.heading);
        // Shorten the ribbon on the inside of a tight curve so it does not fold over.
        const towardCentre = side * sample.curvature;
        const reach =
          towardCentre > 0 ? Math.max(INNER_REACH / towardCentre - half, 0.5) : Infinity;
        const scale = Math.min(1, reach / terrain.extent);
        const bridge = bridgeFactor(geometry, terrain, station);
        for (const column of columns) {
          const d = column * scale;
          const x = edge.x + d * outX;
          const z = edge.z + d * outZ;
          const relief =
            TERRAIN_RELIEF *
            smoothstep(FLAT_DISTANCE, FLAT_DISTANCE + RELIEF_RAMP, d) *
            terrainNoise(terrain.seed, x, z);
          const snowbank = (1 - bridge) * terrain.snowbankHeight * snowbankShape(d);
          const drop =
            bridge * BRIDGE_DROP * (1 - smoothstep(0.6 * terrain.extent, terrain.extent, d));
          const natural = edge.y + relief + snowbank - drop;
          const height = nearOther[row]
            ? clampBelowRoads(
                roadIndex,
                x,
                z,
                natural,
                own,
                station,
                half + d,
                bestD2,
                bestI,
                clampSample,
                clampPoint,
              )
            : natural;
          positions[3 * v] = x;
          positions[3 * v + 1] = height;
          positions[3 * v + 2] = z;
          edgeDistances[v] = d;
          roadIndices[v] = own;
          vertexStations[v] = station;
          v++;
        }
      }
      for (let r = 0; r < stations.length - 1; r++) {
        for (let c = 0; c < columnCount - 1; c++) {
          const inB = first + r * columnCount + c;
          const outB = inB + 1;
          const inA = inB + columnCount;
          const outA = inA + 1;
          // On the left side, outward is to the left (as the road mesh's columns); on the right
          // side the winding flips so every normal points up.
          const tris =
            side === 1 ? [inB, inA, outA, inB, outA, outB] : [inB, outA, inA, inB, outB, outA];
          indices.set(tris, 3 * t);
          t += 2;
        }
      }
    }
  }
  return { positions, indices, edgeDistances, roadIndices, stations: vertexStations };
}
