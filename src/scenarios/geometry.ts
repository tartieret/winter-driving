/**
 * Road geometry shared by the renderer and the physics (docs/spec.md, section 6.1): one builder
 * turns a road's segments into a centreline that can be sampled at any station, and into the road
 * surface as a triangle mesh in plain typed arrays. The render mesh (src/render/roadMesh.ts) and
 * the Rapier collider (#18) both use these arrays, so they cannot disagree.
 *
 * Pure TypeScript: no DOM, no Three.js, no clock, no randomness. The same road gives bit-identical
 * output on the same browser.
 *
 * Conventions (src/scenarios/types.ts, file header; src/physics/types.ts):
 * - World frame: Three.js, Y up, metres.
 * - Heading ψ: 0 facing world -Z, + counter-clockwise seen from above. Forward is
 *   (-sin ψ, 0, -cos ψ), left is (-cos ψ, 0, sin ψ).
 * - **Station** is measured along the centreline's plan (its projection on the horizontal plane).
 *   Grade is rise over that run, so elevation rises by `grade` per metre of station. At the grades
 *   of the MVP (under 10 %) the 3D length differs by under 0.5 %.
 * - **Offset** is measured horizontally, perpendicular to the plan tangent, + left. The surface at
 *   offset o sits at the centre's height minus o·tan(bank) (bank + lowers the left edge).
 * - Curvature is the plan curvature dψ/ds, 1/m, + turning left.
 *
 * Blending between segments: heading and curvature come straight from the segments (a clothoid
 * is how a scenario makes curvature continuous). Grade, bank and width are constant within a
 * segment, so the builder blends them linearly over a zone centred on each join, of half-length
 * `JOIN_BLEND_HALF_LENGTH` (less when a neighbouring segment is short). Because the grade ramp is
 * symmetric about the join, the elevation outside the blend zones is exactly the unblended
 * piecewise-linear profile.
 */

import { SURFACE_IDS, type SurfaceId, type Vec3 } from '../physics/types';
import type { Road, RoadSegment, SurfacePatch } from './types';

/** Half-length of the zone over which grade, bank and width blend across a join, m. */
export const JOIN_BLEND_HALF_LENGTH = 10;

/** Longest sub-step of the clothoid position integral, m (5-point Gauss-Legendre per sub-step). */
const CLOTHOID_SUBSTEP = 5;

/** Spacing of the plan lookup table used by `stationAt`, m. */
export const LOOKUP_STEP = 1;

/** The centreline at one station. */
export interface CentrelineSample {
  /** m, clamped to 0..length. */
  station: number;
  /** Centreline point on the road surface, world frame, m. */
  position: Vec3;
  /** Plan heading, rad (see the file header). Not wrapped: it accumulates along the road. */
  heading: number;
  /** Plan curvature, 1/m, + left. */
  curvature: number;
  /** Grade, rise over run, + uphill in the direction of travel (blended at joins). */
  grade: number;
  /** Bank, rad, + left edge lower (blended at joins). */
  bank: number;
  /** Paved width, m (blended at joins). */
  width: number;
}

/** Plan state at a segment start. */
interface SegmentStart {
  station: number;
  x: number;
  z: number;
  heading: number;
  /** Unblended elevation at the segment start, m. */
  y: number;
}

/** A join between two segments and its blend zone. */
interface Join {
  station: number;
  /** Half-length of the blend zone, m. */
  half: number;
  before: RoadSegment;
  after: RoadSegment;
}

/** A road prepared for sampling. Build it once per road with `buildRoadGeometry`. */
export interface RoadGeometry {
  readonly road: Road;
  /** Total centreline length, m. */
  readonly length: number;
  /** Station where each segment starts, m; one per segment. */
  readonly segmentStations: readonly number[];
  readonly starts: readonly SegmentStart[];
  readonly joins: readonly Join[];
  /** Lazily built plan table for `stationAt`: x, z every LOOKUP_STEP m. */
  lookup: Float64Array | null;
}

function curvatureAt(segment: RoadSegment, u: number): number {
  switch (segment.kind) {
    case 'straight':
      return 0;
    case 'arc':
      return 1 / segment.radius;
    case 'clothoid':
      return (
        segment.curvatureStart +
        ((segment.curvatureEnd - segment.curvatureStart) * u) / segment.length
      );
  }
}

/** Heading change from the segment start to u, rad (the integral of the curvature). */
function headingChange(segment: RoadSegment, u: number): number {
  switch (segment.kind) {
    case 'straight':
      return 0;
    case 'arc':
      return u / segment.radius;
    case 'clothoid':
      return (
        segment.curvatureStart * u +
        ((segment.curvatureEnd - segment.curvatureStart) * u * u) / (2 * segment.length)
      );
  }
}

// 5-point Gauss-Legendre nodes and weights on [-1, 1].
const GL_NODES = [
  0, -0.5384693101056831, 0.5384693101056831, -0.906179845938664, 0.906179845938664,
] as const;
const GL_WEIGHTS = [
  0.5688888888888889, 0.47862867049936647, 0.47862867049936647, 0.23692688505618908,
  0.23692688505618908,
] as const;

/**
 * Plan displacement from a segment start to u (local coordinates: along the start heading and to
 * its left). Closed form for straights and arcs; for clothoids, a composite 5-point Gauss-Legendre
 * integral over fixed sub-steps, deterministic and accurate to well under a millimetre.
 */
function planDisplacement(segment: RoadSegment, u: number): { along: number; left: number } {
  if (segment.kind === 'straight' || u === 0) return { along: u, left: 0 };
  if (segment.kind === 'arc') {
    const k = 1 / segment.radius;
    const a = u * k;
    return { along: Math.sin(a) / k, left: (1 - Math.cos(a)) / k };
  }
  const n = Math.max(1, Math.ceil(u / CLOTHOID_SUBSTEP));
  const h = u / n;
  let along = 0;
  let left = 0;
  for (let i = 0; i < n; i++) {
    const mid = (i + 0.5) * h;
    for (let j = 0; j < GL_NODES.length; j++) {
      const t = mid + (GL_NODES[j] as number) * (h / 2);
      const w = (GL_WEIGHTS[j] as number) * (h / 2);
      const psi = headingChange(segment, t);
      along += w * Math.cos(psi);
      left += w * Math.sin(psi);
    }
  }
  return { along, left };
}

/** Prepares a road for sampling. The road should have passed `validateScenario`. */
export function buildRoadGeometry(road: Road): RoadGeometry {
  if (road.segments.length === 0) throw new Error(`road "${road.id}" has no segment`);
  const starts: SegmentStart[] = [];
  const segmentStations: number[] = [];
  let station = 0;
  let x = road.start.position.x;
  let z = road.start.position.z;
  let y = road.start.position.y;
  let heading = road.start.heading;
  for (const segment of road.segments) {
    starts.push({ station, x, z, heading, y });
    segmentStations.push(station);
    const d = planDisplacement(segment, segment.length);
    const s = Math.sin(heading);
    const c = Math.cos(heading);
    // forward = (-sin ψ, -cos ψ), left = (-cos ψ, sin ψ) in (x, z)
    x += -s * d.along - c * d.left;
    z += -c * d.along + s * d.left;
    heading += headingChange(segment, segment.length);
    y += segment.grade * segment.length;
    station += segment.length;
  }
  const joins: Join[] = [];
  for (let i = 1; i < road.segments.length; i++) {
    const before = road.segments[i - 1] as RoadSegment;
    const after = road.segments[i] as RoadSegment;
    joins.push({
      station: segmentStations[i] as number,
      half: Math.min(JOIN_BLEND_HALF_LENGTH, before.length / 2, after.length / 2),
      before,
      after,
    });
  }
  return { road, length: station, segmentStations, starts, joins, lookup: null };
}

/** Index of the segment holding a station (the later one at a join, the last at the end). */
function segmentIndexAt(geometry: RoadGeometry, station: number): number {
  const stations = geometry.segmentStations;
  let lo = 0;
  let hi = stations.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if ((stations[mid] as number) <= station) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** The join whose blend zone holds a station, or null. */
function joinAt(geometry: RoadGeometry, station: number): Join | null {
  for (const join of geometry.joins) {
    if (station >= join.station - join.half && station <= join.station + join.half && join.half > 0)
      return join;
    if (join.station - join.half > station) break;
  }
  return null;
}

/**
 * Samples the centreline at a station (clamped to 0..length).
 *
 * @param out reused for the result when given, to avoid allocation in loops
 */
export function sampleRoad(
  geometry: RoadGeometry,
  station: number,
  out?: CentrelineSample,
): CentrelineSample {
  if (!Number.isFinite(station)) throw new Error(`station must be finite (got ${station})`);
  const s = Math.min(Math.max(station, 0), geometry.length);
  const index = segmentIndexAt(geometry, s);
  const segment = geometry.road.segments[index] as RoadSegment;
  const start = geometry.starts[index] as SegmentStart;
  const u = Math.min(s - start.station, segment.length);

  const d = planDisplacement(segment, u);
  const sin = Math.sin(start.heading);
  const cos = Math.cos(start.heading);
  const x = start.x - sin * d.along - cos * d.left;
  const z = start.z - cos * d.along + sin * d.left;

  let y = start.y + segment.grade * u;
  let grade = segment.grade;
  let bank = segment.bank;
  let width = segment.width;
  const join = joinAt(geometry, s);
  if (join) {
    const t = s - (join.station - join.half);
    const f = t / (2 * join.half);
    const dg = join.after.grade - join.before.grade;
    // Elevation of the linear grade ramp minus that of the step it replaces (zero at both ends).
    y += (dg * t * t) / (4 * join.half) - dg * Math.max(0, t - join.half);
    grade = join.before.grade + dg * f;
    bank = join.before.bank + (join.after.bank - join.before.bank) * f;
    width = join.before.width + (join.after.width - join.before.width) * f;
  }

  const result = out ?? {
    station: 0,
    position: { x: 0, y: 0, z: 0 },
    heading: 0,
    curvature: 0,
    grade: 0,
    bank: 0,
    width: 0,
  };
  result.station = s;
  result.position.x = x;
  result.position.y = y;
  result.position.z = z;
  result.heading = start.heading + headingChange(segment, u);
  result.curvature = curvatureAt(segment, u);
  result.grade = grade;
  result.bank = bank;
  result.width = width;
  return result;
}

/**
 * The road surface point at a lateral offset from a centreline sample (+ left), world frame, m.
 * Offsets beyond the edges extend the banked surface plane.
 */
export function roadSurfacePoint(sample: CentrelineSample, offset: number, out?: Vec3): Vec3 {
  const result = out ?? { x: 0, y: 0, z: 0 };
  const leftX = -Math.cos(sample.heading);
  const leftZ = Math.sin(sample.heading);
  result.x = sample.position.x + offset * leftX;
  result.y = sample.position.y - offset * Math.tan(sample.bank);
  result.z = sample.position.z + offset * leftZ;
  return result;
}

/** Where a world point lies relative to a road (see `stationAt`). */
export interface RoadLocation {
  /** Station of the nearest centreline point, m, in 0..length. */
  station: number;
  /** Signed horizontal offset from the centreline, m, + left. */
  offset: number;
  /** Horizontal distance from the nearest centreline point, m. */
  distance: number;
}

/**
 * The road's plan table: x, z of the centreline every `LOOKUP_STEP` m of station (entry i at
 * station min(i · LOOKUP_STEP, length)). Built once and cached on the geometry; do not modify.
 */
export function roadPlanTable(geometry: RoadGeometry): Float64Array {
  return lookupTable(geometry);
}

function lookupTable(geometry: RoadGeometry): Float64Array {
  if (geometry.lookup) return geometry.lookup;
  const n = Math.ceil(geometry.length / LOOKUP_STEP) + 1;
  const table = new Float64Array(2 * n);
  const sample = sampleRoad(geometry, 0);
  for (let i = 0; i < n; i++) {
    sampleRoad(geometry, Math.min(i * LOOKUP_STEP, geometry.length), sample);
    table[2 * i] = sample.position.x;
    table[2 * i + 1] = sample.position.z;
  }
  geometry.lookup = table;
  return table;
}

/**
 * The station and offset of a world point relative to a road, in plan (the point's height is
 * ignored). Approximate by design: a scan of a table sampled every metre (within
 * `searchRadius` of `hintStation` when given) picks the nearest table point, then a few
 * projection steps refine the station to well under a millimetre on smooth roads. Where several
 * parts of a road are equally near (the centre of a circle, a hairpin), it returns one of them.
 * Points beyond either end give station 0 or the length, with `distance` measured to that end.
 *
 * For scenario setup, the coach and terrain building; not meant to run every physics step on a
 * long road without a hint.
 */
export function stationAt(
  geometry: RoadGeometry,
  point: Pick<Vec3, 'x' | 'z'>,
  hintStation?: number,
  searchRadius = 50,
): RoadLocation {
  const table = lookupTable(geometry);
  const n = table.length / 2;
  let first = 0;
  let last = n - 1;
  if (hintStation !== undefined && Number.isFinite(hintStation)) {
    first = Math.max(0, Math.floor((hintStation - searchRadius) / LOOKUP_STEP));
    last = Math.min(n - 1, Math.ceil((hintStation + searchRadius) / LOOKUP_STEP));
  }
  let best = first;
  let bestD2 = Infinity;
  for (let i = first; i <= last; i++) {
    const dx = point.x - (table[2 * i] as number);
    const dz = point.z - (table[2 * i + 1] as number);
    const d2 = dx * dx + dz * dz;
    if (d2 < bestD2) {
      bestD2 = d2;
      best = i;
    }
  }
  const lo = Math.max(0, (best - 1) * LOOKUP_STEP);
  const hi = Math.min(geometry.length, (best + 1) * LOOKUP_STEP);
  let station = Math.min(best * LOOKUP_STEP, geometry.length);
  const sample = sampleRoad(geometry, station);
  for (let iteration = 0; iteration < 6; iteration++) {
    const dx = point.x - sample.position.x;
    const dz = point.z - sample.position.z;
    const along = -Math.sin(sample.heading) * dx - Math.cos(sample.heading) * dz;
    const next = Math.min(Math.max(station + along, lo), hi);
    if (Math.abs(next - station) < 1e-7) break;
    station = next;
    sampleRoad(geometry, station, sample);
  }
  const dx = point.x - sample.position.x;
  const dz = point.z - sample.position.z;
  const offset = -Math.cos(sample.heading) * dx + Math.sin(sample.heading) * dz;
  return { station, offset, distance: Math.hypot(dx, dz) };
}

/**
 * The surface at a station and offset of a road: the last patch on this road that holds the point
 * (bounds inclusive), otherwise the road's own surface (spec 6.1: later patches win).
 */
export function surfaceAt(
  road: Road,
  patches: readonly SurfacePatch[],
  station: number,
  offset: number,
): SurfaceId {
  for (let i = patches.length - 1; i >= 0; i--) {
    const p = patches[i] as SurfacePatch;
    if (
      p.road === road.id &&
      station >= p.stationStart &&
      station <= p.stationEnd &&
      offset >= p.offsetMin &&
      offset <= p.offsetMax
    )
      return p.surface;
  }
  return road.surface;
}

/** Options of the road surface mesh. */
export interface RoadMeshOptions {
  /** Longest spacing between rows along the road, m, > 0. */
  spacing?: number;
  /**
   * Largest gap allowed between a chord and the arc it cuts, m: in tight curves rows come closer
   * than `spacing` so the centreline of the mesh stays within this of the true centreline.
   */
  chordTolerance?: number;
  /** Number of strips across the road, even (so a column runs along the centreline), >= 2. */
  lateralDivisions?: number;
}

export const DEFAULT_ROAD_MESH_OPTIONS: Readonly<Required<RoadMeshOptions>> = {
  spacing: 2,
  chordTolerance: 0.002,
  lateralDivisions: 8,
};

/**
 * The road surface as a triangle mesh: `rows` cross sections of `columns` vertices each, vertex
 * index = row · columns + column, column 0 on the right edge and the last on the left edge, the
 * middle column on the centreline. Triangles face up (counter-clockwise seen from above).
 */
export interface RoadSurfaceMesh {
  rows: number;
  columns: number;
  /** x, y, z per vertex, world frame, m. */
  positions: Float32Array;
  /** Three vertex indices per triangle. */
  indices: Uint32Array;
  /** Station of each vertex, m. */
  stations: Float64Array;
  /** Offset of each vertex over the local half-width: -1 right edge .. +1 left edge. */
  lateral: Float32Array;
  /** Surface of each vertex, as an index in SURFACE_IDS. */
  vertexSurfaces: Uint8Array;
  /** Surface of each triangle (at its centroid), as an index in SURFACE_IDS. */
  triangleSurfaces: Uint8Array;
}

/**
 * Stations of the mesh rows: every segment cut into equal steps no longer than `spacing` and short
 * enough for the chord tolerance at the segment's sharpest curvature, plus every station where a
 * surface patch on this road starts or ends, sorted and without duplicates.
 */
export function roadMeshStations(
  geometry: RoadGeometry,
  patches: readonly SurfacePatch[] = [],
  options: RoadMeshOptions = {},
): number[] {
  const { spacing, chordTolerance } = { ...DEFAULT_ROAD_MESH_OPTIONS, ...options };
  if (!(spacing > 0) || !(chordTolerance > 0)) throw new Error('spacing and tolerance must be > 0');
  const stations: number[] = [];
  geometry.road.segments.forEach((segment, i) => {
    const kMax =
      segment.kind === 'straight'
        ? 0
        : segment.kind === 'arc'
          ? 1 / Math.abs(segment.radius)
          : Math.max(Math.abs(segment.curvatureStart), Math.abs(segment.curvatureEnd));
    // Sagitta of a chord c on radius R: c²/(8R).
    const step = kMax > 0 ? Math.min(spacing, Math.sqrt((8 * chordTolerance) / kMax)) : spacing;
    const n = Math.max(1, Math.ceil(segment.length / step));
    const s0 = geometry.segmentStations[i] as number;
    for (let k = 0; k < n; k++) stations.push(s0 + (segment.length * k) / n);
  });
  stations.push(geometry.length);
  for (const p of patches) {
    if (p.road !== geometry.road.id) continue;
    for (const s of [p.stationStart, p.stationEnd]) {
      if (s > 0 && s < geometry.length) stations.push(s);
    }
  }
  stations.sort((a, b) => a - b);
  const unique: number[] = [];
  for (const s of stations) {
    if (unique.length === 0 || s - (unique[unique.length - 1] as number) > 1e-3) unique.push(s);
  }
  return unique;
}

/** Builds the road surface mesh (see `RoadSurfaceMesh`). */
export function buildRoadSurfaceMesh(
  geometry: RoadGeometry,
  patches: readonly SurfacePatch[] = [],
  options: RoadMeshOptions = {},
): RoadSurfaceMesh {
  const { lateralDivisions } = { ...DEFAULT_ROAD_MESH_OPTIONS, ...options };
  if (!Number.isInteger(lateralDivisions) || lateralDivisions < 2 || lateralDivisions % 2 !== 0)
    throw new Error(`lateralDivisions must be an even integer >= 2 (got ${lateralDivisions})`);
  const rowStations = roadMeshStations(geometry, patches, options);
  const rows = rowStations.length;
  const columns = lateralDivisions + 1;
  const vertexCount = rows * columns;
  const positions = new Float32Array(3 * vertexCount);
  const stations = new Float64Array(vertexCount);
  const lateral = new Float32Array(vertexCount);
  const vertexSurfaces = new Uint8Array(vertexCount);
  const offsets = new Float64Array(vertexCount);
  const sample = sampleRoad(geometry, 0);
  const point = { x: 0, y: 0, z: 0 };
  for (let r = 0; r < rows; r++) {
    const station = rowStations[r] as number;
    sampleRoad(geometry, station, sample);
    for (let c = 0; c < columns; c++) {
      const v = r * columns + c;
      const f = (2 * c) / lateralDivisions - 1;
      const offset = (f * sample.width) / 2;
      roadSurfacePoint(sample, offset, point);
      positions[3 * v] = point.x;
      positions[3 * v + 1] = point.y;
      positions[3 * v + 2] = point.z;
      stations[v] = station;
      lateral[v] = f;
      offsets[v] = offset;
      vertexSurfaces[v] = SURFACE_IDS.indexOf(surfaceAt(geometry.road, patches, station, offset));
    }
  }
  const triangleCount = 2 * (rows - 1) * (columns - 1);
  const indices = new Uint32Array(3 * triangleCount);
  const triangleSurfaces = new Uint8Array(triangleCount);
  let t = 0;
  const addTriangle = (a: number, b: number, c: number): void => {
    indices[3 * t] = a;
    indices[3 * t + 1] = b;
    indices[3 * t + 2] = c;
    const station =
      ((stations[a] as number) + (stations[b] as number) + (stations[c] as number)) / 3;
    const offset = ((offsets[a] as number) + (offsets[b] as number) + (offsets[c] as number)) / 3;
    triangleSurfaces[t] = SURFACE_IDS.indexOf(surfaceAt(geometry.road, patches, station, offset));
    t++;
  };
  for (let r = 0; r < rows - 1; r++) {
    for (let c = 0; c < columns - 1; c++) {
      // Column c is right of c + 1; row r + 1 is ahead of row r. Right-behind -> right-ahead ->
      // left-ahead is counter-clockwise seen from above, so the normals point up.
      const rb = r * columns + c;
      const lb = rb + 1;
      const ra = rb + columns;
      const la = ra + 1;
      addTriangle(rb, ra, la);
      addTriangle(rb, la, lb);
    }
  }
  return {
    rows,
    columns,
    positions,
    indices,
    stations,
    lateral,
    vertexSurfaces,
    triangleSurfaces,
  };
}
