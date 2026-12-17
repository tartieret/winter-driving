import { describe, expect, it } from 'vitest';
import {
  buildRoadGeometry,
  buildRoadSurfaceMesh,
  sampleRoad,
  roadSurfacePoint,
} from '../../scenarios/geometry';
import { tinyScenario } from '../../scenarios/examples/tiny';
import type { Road } from '../../scenarios/types';
import { EDGE_SLACK, TriangleLocator } from './triangleLocator';

/** A 4 m x 2 m quad at y = 0 as two triangles, counter-clockwise seen from above. */
const quad = new TriangleLocator(
  new Float32Array([0, 0, 0, 0, 0, -2, -4, 0, 0, -4, 0, -2]),
  new Uint32Array([0, 1, 3, 0, 3, 2]),
);

describe('TriangleLocator', () => {
  it('finds the triangle holding a point in plan, or -1 outside', () => {
    expect(quad.locate({ x: -0.5, y: 0, z: -1.8 })).toBe(0);
    expect(quad.locate({ x: -3.5, y: 0, z: -0.2 })).toBe(1);
    expect(quad.locate({ x: 1, y: 0, z: -1 })).toBe(-1);
    expect(quad.locate({ x: -100, y: 0, z: -1 })).toBe(-1);
  });

  it('accepts a point on the shared edge', () => {
    expect([0, 1]).toContain(quad.locate({ x: -2, y: 0, z: -1 }));
  });

  it('allows the same absolute slack past an edge near and far from the origin', () => {
    for (const [x0, z0] of [
      [0, 0],
      [9000, -9000],
    ] as const) {
      // A long, thin road-like strip: 7 m wide, 50 m long.
      const strip = new TriangleLocator(
        new Float32Array([x0, 0, z0, x0, 0, z0 - 50, x0 - 7, 0, z0, x0 - 7, 0, z0 - 50]),
        new Uint32Array([0, 1, 3, 0, 3, 2]),
      );
      const at = (x: number): number => strip.locate({ x, y: 0, z: z0 - 25 });
      expect(at(x0 + 0.5 * EDGE_SLACK)).toBe(0);
      expect(at(x0 + 2 * EDGE_SLACK)).toBe(-1);
      expect(at(x0 - 7 - 0.5 * EDGE_SLACK)).toBe(1);
      expect(at(x0 - 7 - 2 * EDGE_SLACK)).toBe(-1);
      expect(strip.lastGap).toBe(Infinity);
      at(x0 - 3);
      expect(strip.lastGap).toBe(0);
    }
  });

  it('gives upward normals for counter-clockwise triangles', () => {
    const n = { x: 0, y: 0, z: 0 };
    expect(quad.normal(0, n)).toEqual({ x: 0, y: 1, z: 0 });
    expect(quad.normal(1, n)).toEqual({ x: 0, y: 1, z: 0 });
  });

  it('picks the triangle closest in height where two overlap in plan', () => {
    const stacked = new TriangleLocator(
      new Float32Array([0, 0, 0, 0, 0, -2, -4, 0, 0, 0, 5, 0, 0, 5, -2, -4, 5, 0]),
      new Uint32Array([0, 1, 2, 3, 4, 5]),
    );
    expect(stacked.locate({ x: -0.5, y: 0.1, z: -0.5 })).toBe(0);
    expect(stacked.locate({ x: -0.5, y: 4.9, z: -0.5 })).toBe(1);
  });

  it('locates every centroid of a road mesh in its own triangle', () => {
    const geometry = buildRoadGeometry(tinyScenario.roads[0] as Road);
    const mesh = buildRoadSurfaceMesh(geometry, tinyScenario.surfacePatches);
    const locator = new TriangleLocator(mesh.positions, mesh.indices);
    const p = mesh.positions;
    for (let t = 0; t < mesh.indices.length / 3; t++) {
      const c = { x: 0, y: 0, z: 0 };
      for (let k = 0; k < 3; k++) {
        const v = mesh.indices[3 * t + k] as number;
        c.x += (p[3 * v] as number) / 3;
        c.y += (p[3 * v + 1] as number) / 3;
        c.z += (p[3 * v + 2] as number) / 3;
      }
      expect(locator.locate(c)).toBe(t);
    }
    // And a point on the road away from any vertex.
    const point = roadSurfacePoint(sampleRoad(geometry, 150.3), 1.1);
    expect(locator.locate(point)).toBeGreaterThanOrEqual(0);
  });
});
