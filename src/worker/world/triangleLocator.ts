/**
 * Finds which triangle of a mesh holds a point, in plan (x, z), so a ray hit reported by Rapier can
 * be traced back to its triangle: its surface, its exact plane and its upward normal.
 *
 * Why not Rapier's own feature id: in @dimforge/rapier3d-compat 0.21.0, a ray cast against a
 * trimesh reports the feature of the triangle it hit (0 for the front face, 1 for the back), not the
 * triangle's index in the mesh, so it cannot say which triangle was hit (rapierWorld.test.ts checks
 * this still holds, so a Rapier upgrade that fixes it is noticed).
 *
 * The meshes are the road and terrain arrays of src/scenarios (geometry.ts, terrain.ts): triangles
 * wound counter-clockwise seen from above, so every normal points up. A uniform grid of square
 * cells in plan lists the triangles whose plan bounding box touches each cell. Pure TypeScript,
 * deterministic, and a lookup allocates nothing.
 */

import type { Vec3 } from '../../physics/types';

/** Side of a grid cell, m. */
export const LOCATOR_CELL = 4;

/**
 * How far past a triangle's edge, in plan, a point still counts as on it, m. An absolute distance
 * (not a barycentric fraction), so it holds as well 9 km from the origin as at it: there Rapier's
 * single precision can report a hit up to about half a millimetre past the collider's edge (a
 * float32 step at 8 to 16 km is 0.98 mm), and a wheel on the road/terrain seam must not miss.
 * The extra strip extends the triangle's own plane by 1 mm: a height error under 0.1 mm even on
 * a steep snowbank.
 */
export const EDGE_SLACK = 1e-3;

/** Triangles whose plan area is under this, m², are (near) vertical: no ray hit uses them. */
const MIN_PLAN_AREA = 1e-9;

function cellKey(ix: number, iz: number): number {
  // Cells within ±32768 of the origin (±131 km): far beyond any scenario.
  return (ix + 0x8000) * 0x10000 + (iz + 0x8000);
}

export class TriangleLocator {
  /** Cell key to the slice of `cellTriangles` listing its triangles: [start, count]. */
  private readonly cells = new Map<number, readonly [number, number]>();
  private readonly cellTriangles: Int32Array;

  /**
   * @param positions x, y, z per vertex, m, world frame
   * @param indices three vertex indices per triangle, counter-clockwise seen from above
   */
  constructor(
    readonly positions: Float32Array,
    readonly indices: Uint32Array,
  ) {
    const triangleCount = indices.length / 3;
    const counts = new Map<number, number>();
    const range = new Int32Array(4);
    let total = 0;
    for (let t = 0; t < triangleCount; t++) {
      this.cellRange(t, range);
      for (let ix = range[0] as number; ix <= (range[1] as number); ix++)
        for (let iz = range[2] as number; iz <= (range[3] as number); iz++) {
          const key = cellKey(ix, iz);
          counts.set(key, (counts.get(key) ?? 0) + 1);
          total++;
        }
    }
    const fill = new Map<number, number>();
    let start = 0;
    for (const [key, count] of counts) {
      this.cells.set(key, [start, count]);
      fill.set(key, start);
      start += count;
    }
    this.cellTriangles = new Int32Array(total);
    for (let t = 0; t < triangleCount; t++) {
      this.cellRange(t, range);
      for (let ix = range[0] as number; ix <= (range[1] as number); ix++)
        for (let iz = range[2] as number; iz <= (range[3] as number); iz++) {
          const key = cellKey(ix, iz);
          const at = fill.get(key) as number;
          this.cellTriangles[at] = t;
          fill.set(key, at + 1);
        }
    }
  }

  get triangleCount(): number {
    return this.indices.length / 3;
  }

  /** Cells covered by a triangle's plan bounding box: ixMin, ixMax, izMin, izMax. */
  private cellRange(t: number, out: Int32Array): void {
    let xMin = Infinity;
    let xMax = -Infinity;
    let zMin = Infinity;
    let zMax = -Infinity;
    for (let k = 0; k < 3; k++) {
      const v = this.indices[3 * t + k] as number;
      const x = this.positions[3 * v] as number;
      const z = this.positions[3 * v + 2] as number;
      xMin = Math.min(xMin, x);
      xMax = Math.max(xMax, x);
      zMin = Math.min(zMin, z);
      zMax = Math.max(zMax, z);
    }
    // Widened by the edge slack, so a point just past an edge finds the triangle in its cell.
    out[0] = Math.floor((xMin - EDGE_SLACK) / LOCATOR_CELL);
    out[1] = Math.floor((xMax + EDGE_SLACK) / LOCATOR_CELL);
    out[2] = Math.floor((zMin - EDGE_SLACK) / LOCATOR_CELL);
    out[3] = Math.floor((zMax + EDGE_SLACK) / LOCATOR_CELL);
  }

  /**
   * The triangle holding a point in plan. Where several do (a road over another leg of itself,
   * overlapping terrain ribbons), the one whose plane passes closest to the point's height. A point
   * up to `EDGE_SLACK` past an edge in plan counts as on the triangle.
   *
   * @returns the triangle index, or -1 when no triangle holds the point; `lastGap` is then the
   *   vertical gap, m, between the point and that triangle's plane (Infinity on a miss)
   */
  locate(point: Vec3): number {
    const cell = this.cells.get(
      cellKey(Math.floor(point.x / LOCATOR_CELL), Math.floor(point.z / LOCATOR_CELL)),
    );
    if (!cell) {
      this.lastGap = Infinity;
      return -1;
    }
    const p = this.positions;
    let best = -1;
    let bestGap = Infinity;
    for (let k = cell[0]; k < cell[0] + cell[1]; k++) {
      const t = this.cellTriangles[k] as number;
      const a = this.indices[3 * t] as number;
      const b = this.indices[3 * t + 1] as number;
      const c = this.indices[3 * t + 2] as number;
      const ax = p[3 * a] as number;
      const az = p[3 * a + 2] as number;
      const bx = p[3 * b] as number;
      const bz = p[3 * b + 2] as number;
      const cx = p[3 * c] as number;
      const cz = p[3 * c + 2] as number;
      // Twice the signed plan area; the barycentric weights below divide by it, so either winding
      // works.
      const area = (bx - ax) * (cz - az) - (cx - ax) * (bz - az);
      const absArea = Math.abs(area);
      if (absArea < 2 * MIN_PLAN_AREA) continue;
      const u = ((bx - point.x) * (cz - point.z) - (cx - point.x) * (bz - point.z)) / area;
      const v = ((cx - point.x) * (az - point.z) - (ax - point.x) * (cz - point.z)) / area;
      const w = 1 - u - v;
      // A weight times twice the area over the opposite edge's length is the signed plan distance
      // from that edge (negative outside): allow EDGE_SLACK metres outside each edge.
      if (u * absArea < -EDGE_SLACK * Math.hypot(cx - bx, cz - bz)) continue;
      if (v * absArea < -EDGE_SLACK * Math.hypot(ax - cx, az - cz)) continue;
      if (w * absArea < -EDGE_SLACK * Math.hypot(bx - ax, bz - az)) continue;
      const height =
        u * (p[3 * a + 1] as number) + v * (p[3 * b + 1] as number) + w * (p[3 * c + 1] as number);
      const gap = Math.abs(height - point.y);
      if (gap < bestGap) {
        bestGap = gap;
        best = t;
      }
    }
    this.lastGap = bestGap;
    return best;
  }

  /** The vertical gap, m, between the last `locate` point and the triangle found (Infinity if none). */
  lastGap = Infinity;

  /**
   * The unit normal of a triangle, from its winding (up for the meshes of src/scenarios).
   *
   * @returns `out`, after setting it
   */
  normal(t: number, out: Vec3): Vec3 {
    const p = this.positions;
    const a = this.indices[3 * t] as number;
    const b = this.indices[3 * t + 1] as number;
    const c = this.indices[3 * t + 2] as number;
    const e1x = (p[3 * b] as number) - (p[3 * a] as number);
    const e1y = (p[3 * b + 1] as number) - (p[3 * a + 1] as number);
    const e1z = (p[3 * b + 2] as number) - (p[3 * a + 2] as number);
    const e2x = (p[3 * c] as number) - (p[3 * a] as number);
    const e2y = (p[3 * c + 1] as number) - (p[3 * a + 1] as number);
    const e2z = (p[3 * c + 2] as number) - (p[3 * a + 2] as number);
    const nx = e1y * e2z - e1z * e2y;
    const ny = e1z * e2x - e1x * e2z;
    const nz = e1x * e2y - e1y * e2x;
    const len = Math.hypot(nx, ny, nz);
    out.x = nx / len;
    out.y = ny / len;
    out.z = nz / len;
    return out;
  }

  /** The first vertex of a triangle, m, world frame (a point of its plane). */
  vertex(t: number, out: Vec3): Vec3 {
    const v = this.indices[3 * t] as number;
    out.x = this.positions[3 * v] as number;
    out.y = this.positions[3 * v + 1] as number;
    out.z = this.positions[3 * v + 2] as number;
    return out;
  }
}
