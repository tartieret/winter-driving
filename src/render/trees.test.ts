import { InstancedMesh, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { buildRoadGeometry, sampleRoad, stationAt } from '../scenarios/geometry';
import { mountainHighway } from '../scenarios/highway';
import { buildTerrainMesh } from '../scenarios/terrain';
import { trainingAreaScenario } from '../scenarios/trainingArea';
import { QUALITY_PRESETS } from './quality';
import {
  coniferGeometry,
  createTrees,
  TREE_CLEARANCE,
  TREE_HEIGHT,
  TREE_STRIDE,
  treePlacements,
} from './trees';

const highway = mountainHighway;
const highwayRoads = highway.roads.map(buildRoadGeometry);
const highwayTerrain = buildTerrainMesh(highwayRoads, highway.terrain, highway.surfacePatches);

describe('tree placement', () => {
  it('is the same for the same seed and changes with it', () => {
    const a = treePlacements(highway, highwayRoads, highwayTerrain);
    const b = treePlacements(highway, highwayRoads, highwayTerrain);
    expect(a).toEqual(b);
    expect(a.length / TREE_STRIDE).toBeGreaterThan(1000);
    const c = treePlacements(highway, highwayRoads, highwayTerrain, highway.terrain.seed + 1);
    expect(c).not.toEqual(a);
  });

  it('keeps every tree clear of every road, with heights in range', () => {
    const scenario = trainingAreaScenario();
    const roads = scenario.roads.map(buildRoadGeometry);
    const terrain = buildTerrainMesh(roads, scenario.terrain, scenario.surfacePatches);
    for (const [s, gs, t] of [
      [highway, highwayRoads, highwayTerrain],
      [scenario, roads, terrain],
    ] as const) {
      const trees = treePlacements(s, gs, t);
      // Every 7th tree, to keep the test quick.
      for (let i = 0; i < trees.length; i += TREE_STRIDE * 7) {
        const x = trees[i] as number;
        const z = trees[i + 2] as number;
        for (const g of gs) {
          const at = stationAt(g, { x, z });
          const half = sampleRoad(g, at.station).width / 2;
          // The clearance is checked against centreline points a metre apart: allow half that.
          expect(at.distance - half).toBeGreaterThan(TREE_CLEARANCE - 0.5);
        }
        expect(trees[i + 3]).toBeGreaterThanOrEqual(TREE_HEIGHT.min);
        expect(trees[i + 3]).toBeLessThanOrEqual(TREE_HEIGHT.max);
      }
    }
  });

  it('stands each tree on the terrain, and leaves the creek under the bridge open', () => {
    const trees = treePlacements(highway, highwayRoads, highwayTerrain);
    let minY = Infinity;
    let maxY = -Infinity;
    for (let k = 1; k < highwayTerrain.positions.length; k += 3) {
      minY = Math.min(minY, highwayTerrain.positions[k] as number);
      maxY = Math.max(maxY, highwayTerrain.positions[k] as number);
    }
    const road = highwayRoads[0] as (typeof highwayRoads)[number];
    const bridge = highway.terrain.bridges[0];
    if (!bridge) throw new Error('the highway has a bridge');
    for (let i = 0; i < trees.length; i += TREE_STRIDE) {
      expect(trees[i + 1]).toBeGreaterThanOrEqual(minY);
      expect(trees[i + 1]).toBeLessThanOrEqual(maxY);
    }
    for (let i = 0; i < trees.length; i += TREE_STRIDE * 5) {
      const at = stationAt(road, { x: trees[i] as number, z: trees[i + 2] as number });
      if (at.distance > 60) continue;
      const inside = at.station > bridge.stationStart && at.station < bridge.stationEnd;
      expect(inside).toBe(false);
    }
  });
});

describe('tree meshes', () => {
  it('build a small conifer with snow colours', () => {
    const g = coniferGeometry();
    const triangles = g.getAttribute('position').count / 3;
    expect(triangles).toBeLessThan(120);
    expect(g.getAttribute('color').count).toBe(g.getAttribute('position').count);
    g.computeBoundingBox();
    expect(g.boundingBox?.max.y).toBeCloseTo(1, 6);
  });

  it('carry snow on the flat upper faces of each layer and dark green needles on the steep skirts', () => {
    const g = coniferGeometry();
    const p = g.getAttribute('position');
    const c = g.getAttribute('color');
    const flat: number[][] = [];
    const steep: number[][] = [];
    const a = new Vector3();
    const b = new Vector3();
    const d = new Vector3();
    for (let i = 0; i < p.count; i += 3) {
      // The facet's normal at the tree's usual width (half its height).
      a.set(p.getX(i) * 0.5, p.getY(i), p.getZ(i) * 0.5);
      b.set(p.getX(i + 1) * 0.5, p.getY(i + 1), p.getZ(i + 1) * 0.5).sub(a);
      d.set(p.getX(i + 2) * 0.5, p.getY(i + 2), p.getZ(i + 2) * 0.5).sub(a);
      const n = b.cross(d).normalize();
      // Upward facets only: the trunk and the layers' undersides are left out.
      if (n.y <= 0.02) continue;
      const colour = [c.getX(i), c.getY(i), c.getZ(i)];
      if (n.y > 0.34) flat.push(colour);
      else if (n.y < 0.15) steep.push(colour);
    }
    expect(flat.length).toBeGreaterThan(10);
    expect(steep.length).toBeGreaterThan(10);
    const mean = (list: number[][], k: number): number =>
      list.reduce((sum, x) => sum + (x[k] as number), 0) / list.length;
    // Snow: bright and near grey. Needles: dark, green above red and blue.
    expect(mean(flat, 0)).toBeGreaterThan(0.6);
    expect(mean(steep, 1)).toBeLessThan(0.15);
    expect(mean(steep, 1)).toBeGreaterThan(mean(steep, 0) * 1.5);
    expect(mean(steep, 1)).toBeGreaterThan(mean(steep, 2) * 1.5);
  });

  it('draw every tree once, in cells, without shadows', () => {
    const trees = createTrees(highway, highwayRoads, highwayTerrain);
    let total = 0;
    for (const child of trees.group.children) {
      expect(child).toBeInstanceOf(InstancedMesh);
      const mesh = child as InstancedMesh;
      total += mesh.count;
      expect(mesh.castShadow).toBe(false);
    }
    expect(total).toBe(trees.count);
    // Cells, not one mesh per tree nor one for all.
    expect(trees.group.children.length).toBeGreaterThan(5);
    expect(trees.group.children.length).toBeLessThan(trees.count / 20);
    trees.dispose();
  });

  it('thin evenly to the preset density, a subset of the full forest', () => {
    const trees = createTrees(highway, highwayRoads, highwayTerrain);
    const drawn = trees.setDensity(QUALITY_PRESETS.low.treeDensity);
    expect(drawn / trees.count).toBeCloseTo(QUALITY_PRESETS.low.treeDensity, 1);
    let total = 0;
    for (const child of trees.group.children) {
      const mesh = child as InstancedMesh;
      total += mesh.visible ? mesh.count : 0;
    }
    expect(total).toBe(drawn);
    // Every cell keeps about the same share: no part of the road loses all its trees.
    const big = trees.group.children
      .map((c) => c as InstancedMesh)
      .filter((m) => m.instanceMatrix.count >= 50);
    expect(big.length).toBeGreaterThan(0);
    for (const m of big) {
      expect(m.count / m.instanceMatrix.count).toBeGreaterThan(
        QUALITY_PRESETS.low.treeDensity - 0.1,
      );
      expect(m.count / m.instanceMatrix.count).toBeLessThan(QUALITY_PRESETS.low.treeDensity + 0.1);
    }
    expect(trees.setDensity(1)).toBe(trees.count);
    trees.dispose();
  });
});
