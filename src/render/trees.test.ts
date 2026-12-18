import { Color, InstancedMesh, Matrix4, PerspectiveCamera, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { buildRoadGeometry, sampleRoad, stationAt } from '../scenarios/geometry';
import { mountainHighway } from '../scenarios/highway';
import { buildTerrainMesh } from '../scenarios/terrain';
import { trainingAreaScenario } from '../scenarios/trainingArea';
import { QUALITY_PRESETS } from './quality';
import {
  createTrees,
  TREE_CLEARANCE,
  TREE_HEIGHT,
  TREE_STRIDE,
  treePlacements,
  treeSpecies,
} from './trees';
import { TREE_SPECIES } from './treeSpecies';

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
  it('pick each tree species from seeded stands, all three present', () => {
    const counts = { spruce: 0, fir: 0, pine: 0 };
    for (let i = 0; i < 4000; i++) {
      const x = (i % 64) * 37;
      const z = Math.floor(i / 64) * 41;
      const pick = (i * 0.754877666) % 1;
      const species = treeSpecies(9, x, z, pick);
      expect(treeSpecies(9, x, z, pick)).toBe(species);
      counts[species] += 1;
    }
    // Spruce the most common, then fir, then pine, none rare.
    expect(counts.spruce).toBeGreaterThan(counts.fir);
    expect(counts.fir).toBeGreaterThan(counts.pine);
    expect(counts.pine / 4000).toBeGreaterThan(0.08);
  });

  it('draw the near trees per species and every tree as an impostor, in a handful of meshes', () => {
    const trees = createTrees(highway, highwayRoads, highwayTerrain);
    const meshes = trees.group.children as InstancedMesh[];
    for (const mesh of meshes) {
      expect(mesh).toBeInstanceOf(InstancedMesh);
      expect(mesh.castShadow).toBe(false);
    }
    // One impostor mesh and one near mesh per species: the draw calls do not grow with the forest.
    expect(meshes.length).toBe(1 + TREE_SPECIES.length);
    const impostors = meshes.find((m) => m.name === 'tree-impostors');
    expect(impostors?.count).toBe(trees.count);
    expect(trees.nearCount()).toBe(0);
    trees.dispose();
  });

  it('gather the near trees within the detail distance of the camera, and none at 0', () => {
    const trees = createTrees(highway, highwayRoads, highwayTerrain);
    const placements = treePlacements(highway, highwayRoads, highwayTerrain);
    const camera = new PerspectiveCamera();
    const road = highwayRoads[0] as (typeof highwayRoads)[number];
    const at = sampleRoad(road, 600).position;
    camera.position.set(at.x, at.y + 1.2, at.z);
    const detail = QUALITY_PRESETS.medium.treeDetailDistance;
    trees.setDetailDistance(detail);
    trees.update(camera);
    // Every tree within the detail distance is gathered (and some beyond, the gather's margin).
    let within = 0;
    for (let i = 0; i < placements.length; i += TREE_STRIDE) {
      const d = Math.hypot((placements[i] as number) - at.x, (placements[i + 2] as number) - at.z);
      if (d <= detail) within++;
    }
    expect(within).toBeGreaterThan(10);
    expect(trees.nearCount()).toBeGreaterThanOrEqual(within);
    expect(trees.nearCount()).toBeLessThan(within * 2);
    // Every gathered tree stands within the gather's reach of the camera.
    for (const mesh of trees.group.children as InstancedMesh[]) {
      if (mesh.name === 'tree-impostors') continue;
      const m = new Matrix4();
      const p = new Vector3();
      for (let k = 0; k < mesh.count; k++) {
        mesh.getMatrixAt(k, m);
        p.setFromMatrixPosition(m);
        expect(Math.hypot(p.x - at.x, p.z - at.z)).toBeLessThan(detail + 20);
      }
    }
    trees.setDetailDistance(0);
    trees.update(camera);
    expect(trees.nearCount()).toBe(0);
    trees.dispose();
  });

  it('thin evenly to the preset density, a subset of the full forest, near and far', () => {
    const trees = createTrees(highway, highwayRoads, highwayTerrain);
    const drawn = trees.setDensity(QUALITY_PRESETS.low.treeDensity);
    expect(drawn / trees.count).toBeCloseTo(QUALITY_PRESETS.low.treeDensity, 1);
    const impostors = (trees.group.children as InstancedMesh[]).find(
      (m) => m.name === 'tree-impostors',
    );
    expect(impostors?.count).toBe(drawn);
    // Near trees follow the same thinning.
    const camera = new PerspectiveCamera();
    const at = sampleRoad(highwayRoads[0] as (typeof highwayRoads)[number], 600).position;
    camera.position.set(at.x, at.y + 1.2, at.z);
    trees.setDetailDistance(QUALITY_PRESETS.high.treeDetailDistance);
    trees.update(camera);
    const thinned = trees.nearCount();
    trees.setDensity(1);
    trees.update(camera);
    expect(thinned).toBeGreaterThan(0);
    expect(thinned / trees.nearCount()).toBeCloseTo(QUALITY_PRESETS.low.treeDensity, 0);
    expect(trees.setDensity(1)).toBe(trees.count);
    trees.dispose();
  });

  it('make trees in a shaded corner darker and bluer than in the sun', () => {
    const trees = createTrees(highway, highwayRoads, highwayTerrain);
    const impostors = (trees.group.children as InstancedMesh[]).find(
      (m) => m.name === 'tree-impostors',
    ) as InstancedMesh;
    const range = highway.scenery.shaded[0];
    if (!range) throw new Error('the highway has a shaded corner');
    const colour = new Color();
    const m = new Matrix4();
    const p = new Vector3();
    const shaded: Color[] = [];
    const sunny: Color[] = [];
    const road = highwayRoads.find((g) => g.road.id === range.road);
    if (!road) throw new Error('no road');
    for (let k = 0; k < impostors.count; k += 3) {
      impostors.getMatrixAt(k, m);
      p.setFromMatrixPosition(m);
      const s = stationAt(road, { x: p.x, z: p.z });
      if (s.distance > 40) continue;
      impostors.getColorAt(k, colour);
      if (s.station > range.stationStart + 30 && s.station < range.stationEnd - 30)
        shaded.push(colour.clone());
      else if (s.station < range.stationStart - 200 || s.station > range.stationEnd + 200)
        sunny.push(colour.clone());
    }
    expect(shaded.length).toBeGreaterThan(5);
    const mean = (list: Color[], k: 'r' | 'g' | 'b'): number =>
      list.reduce((sum, c) => sum + c[k], 0) / list.length;
    expect(mean(shaded, 'r')).toBeLessThan(mean(sunny, 'r') * 0.85);
    // Bluer: blue keeps more of its value than red does.
    expect(mean(shaded, 'b') / mean(sunny, 'b')).toBeGreaterThan(
      mean(shaded, 'r') / mean(sunny, 'r'),
    );
    trees.dispose();
  });
});
