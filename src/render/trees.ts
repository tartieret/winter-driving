/**
 * Snow-laden conifers beside the roads (#108): scenery only, never a collider (the car leaves the
 * road long before it reaches them: a safe reset puts it back, src/scenarios/safeReset.ts).
 *
 * Placement (`treePlacements`, pure and deterministic for a seed): trees stand on the terrain
 * mesh's own triangles (so on the ground exactly), from `TREE_CLEARANCE` beyond every road's paved
 * edge (any road, so the legs of a switchback stay clear too) out to the terrain's extent, thicker
 * further out and in seeded clusters, and never in the open creek under a bridge.
 *
 * Drawing (`createTrees`): one small geometry (a trunk and three branch layers whose upper faces
 * carry snow, as per-vertex colours), instanced in square cells of `TREE_CELL` m so Three.js skips
 * the cells out of view. Each tree gets its own height, width, turn and tint. Trees cast no
 * shadow: the sun's shadow covers only the few metres around the car (src/render/scene.ts), which
 * trees never reach. Materials: ./materials/tree.ts. `setDensity` draws an even share of them (the
 * quality preset's `treeDensity`): each cell's trees are ordered by a fixed rank, and only the
 * first instances are drawn, so a lower density is a subset and nothing is rebuilt.
 */

import {
  BufferAttribute,
  BufferGeometry,
  Color,
  Group,
  InstancedMesh,
  Matrix4,
  Quaternion,
  Vector3,
} from 'three';
import {
  buildRoadGeometry,
  roadPlanTable,
  sampleRoad,
  type RoadGeometry,
} from '../scenarios/geometry';
import { BRIDGE_RAMP, valueNoise, type TerrainMesh } from '../scenarios/terrain';
import type { Scenario } from '../scenarios/types';
import { TREE_COLOURS, treeMaterials } from './materials/tree';
import { disposeTiered, useTieredMaterial } from './materials/tier';

/** Closest a tree stands to any road's paved edge, m. */
export const TREE_CLEARANCE = 10;
/** Mean ground area per tree where the forest is at its thickest, m². */
export const TREE_AREA = 55;
/** Side of the square cells the trees are drawn in, m. */
export const TREE_CELL = 200;
/** Tree heights, m. */
export const TREE_HEIGHT = { min: 7, max: 17 } as const;

/** Values per tree in `treePlacements`' output. */
export const TREE_STRIDE = 6;

/** A uniform number in [0, 1) from integers (seeded hash through the terrain's value noise). */
function random(seed: number, a: number, b: number): number {
  return Math.min((valueNoise(seed, a, b, 1) + 1) / 2, 0.999999);
}

/** Every road's centreline points (one per metre) with their half-widths, in a coarse grid. */
interface RoadGrid {
  cell: number;
  cells: Map<number, number[]>;
}

/** A grid cell's key (cells within ±2^15 of the origin, far beyond any scenario). */
function cellKey(i: number, j: number): number {
  return (i + 32768) * 65536 + (j + 32768);
}

function roadGrid(geometries: readonly RoadGeometry[], cell: number): RoadGrid {
  const cells = new Map<number, number[]>();
  for (const geometry of geometries) {
    const table = roadPlanTable(geometry);
    const n = table.length / 2;
    const sample = sampleRoad(geometry, 0);
    let halfWidth = 0;
    for (let i = 0; i < n; i++) {
      // The width changes slowly: sample it every 10 m (and at the last point).
      if (i % 10 === 0 || i === n - 1) {
        sampleRoad(geometry, Math.min(i, geometry.length), sample);
        halfWidth = sample.width / 2;
      }
      const x = table[2 * i] as number;
      const z = table[2 * i + 1] as number;
      const key = cellKey(Math.floor(x / cell), Math.floor(z / cell));
      let list = cells.get(key);
      if (!list) cells.set(key, (list = []));
      list.push(x, z, halfWidth);
    }
  }
  return { cell, cells };
}

/** Whether (x, z) lies at least `clearance` beyond the paved edge of every road. */
function clearOfRoads(grid: RoadGrid, x: number, z: number, clearance: number): boolean {
  const ci = Math.floor(x / grid.cell);
  const cj = Math.floor(z / grid.cell);
  for (let i = ci - 1; i <= ci + 1; i++) {
    for (let j = cj - 1; j <= cj + 1; j++) {
      const list = grid.cells.get(cellKey(i, j));
      if (!list) continue;
      for (let k = 0; k < list.length; k += 3) {
        const reach = (list[k + 2] as number) + clearance;
        const dx = x - (list[k] as number);
        const dz = z - (list[k + 1] as number);
        if (dx * dx + dz * dz < reach * reach) return false;
      }
    }
  }
  return true;
}

/**
 * Where the trees stand: `TREE_STRIDE` values per tree (x, y, z of its foot, m; height, m; turn
 * about +Y, rad; tint, 0..1). Pure: the same terrain, roads and seed give the same trees.
 */
export function treePlacements(
  scenario: Readonly<Pick<Scenario, 'terrain'>>,
  geometries: readonly RoadGeometry[],
  terrain: Readonly<TerrainMesh>,
  seed: number = scenario.terrain.seed,
): Float32Array {
  // Within this grid cell size, every road point a candidate must clear is in the 3 x 3 cells
  // around it (roads up to 2 · (cell - clearance) wide).
  const grid = roadGrid(geometries, 40);
  const out: number[] = [];
  const pos = terrain.positions;
  const idx = terrain.indices;
  const clusterSeed = (seed ^ 0x5bd1e995) | 0;
  // Station ranges kept open around each bridge, per road index.
  const open = geometries.map((g) =>
    scenario.terrain.bridges
      .filter((br) => br.road === g.road.id)
      .map((br) => [br.stationStart - BRIDGE_RAMP - 10, br.stationEnd + BRIDGE_RAMP + 10]),
  );
  for (let t = 0; t < idx.length / 3; t++) {
    const a = idx[3 * t] as number;
    const b = idx[3 * t + 1] as number;
    const c = idx[3 * t + 2] as number;
    const edge = Math.min(
      terrain.edgeDistances[a] as number,
      terrain.edgeDistances[b] as number,
      terrain.edgeDistances[c] as number,
    );
    if (edge < TREE_CLEARANCE) continue;
    // Keep the creek under a bridge open.
    const station = terrain.stations[a] as number;
    const ranges = open[terrain.roadIndices[a] as number] ?? [];
    if (ranges.some(([s0, s1]) => station > (s0 as number) && station < (s1 as number))) continue;
    const ax = pos[3 * a] as number;
    const az = pos[3 * a + 2] as number;
    const bx = pos[3 * b] as number;
    const bz = pos[3 * b + 2] as number;
    const cx = pos[3 * c] as number;
    const cz = pos[3 * c + 2] as number;
    const area = Math.abs((bx - ax) * (cz - az) - (cx - ax) * (bz - az)) / 2;
    // Thinner near the road (a cleared verge), thicker beyond, in clusters about 60 m across.
    const verge = Math.min((edge - TREE_CLEARANCE) / 12, 1);
    const cluster = Math.max(0, 0.35 + 0.9 * valueNoise(clusterSeed, ax, az, 60));
    const expected = (area / TREE_AREA) * (0.35 + 0.65 * verge) * cluster;
    const count = Math.floor(expected + random(seed, t, 0));
    for (let k = 0; k < count; k++) {
      // A uniform point in the triangle.
      let r1 = random(seed, t, 2 * k + 1);
      let r2 = random(seed, t, 2 * k + 2);
      if (r1 + r2 > 1) {
        r1 = 1 - r1;
        r2 = 1 - r2;
      }
      const x = ax + r1 * (bx - ax) + r2 * (cx - ax);
      const z = az + r1 * (bz - az) + r2 * (cz - az);
      if (!clearOfRoads(grid, x, z, TREE_CLEARANCE)) continue;
      const y =
        (pos[3 * a + 1] as number) +
        r1 * ((pos[3 * b + 1] as number) - (pos[3 * a + 1] as number)) +
        r2 * ((pos[3 * c + 1] as number) - (pos[3 * a + 1] as number));
      const size = random(seed + 1, t, k);
      out.push(
        x,
        y,
        z,
        TREE_HEIGHT.min + (TREE_HEIGHT.max - TREE_HEIGHT.min) * size * size,
        2 * Math.PI * random(seed + 2, t, k),
        random(seed + 3, t, k),
      );
    }
  }
  return new Float32Array(out);
}

/** Branch layers of the unit tree (height 1): foot and tip heights, foot radius. */
const LAYERS = [
  { foot: 0.14, tip: 0.56, radius: 0.36 },
  { foot: 0.36, tip: 0.78, radius: 0.27 },
  { foot: 0.58, tip: 1.0, radius: 0.18 },
] as const;
/** Segments around a branch layer. */
const LAYER_SEGMENTS = 7;
/** Trunk radius of the unit tree, and how far its foot sinks below the ground (unit heights). */
const TRUNK = { radius: 0.025, sink: 0.04 } as const;

/** Linear RGB of an sRGB hex colour. */
function linear(hex: number): [number, number, number] {
  const c = new Color(hex);
  return [c.r, c.g, c.b];
}

/**
 * The unit conifer: height 1 from its foot at the origin, a short trunk and `LAYERS` of branches,
 * each a cone whose upper half is snow and whose drooping, ragged rim is dark needles, closed
 * underneath. Non-indexed, with per-vertex colours (linear RGB).
 */
export function coniferGeometry(seed = 3): BufferGeometry {
  const positions: number[] = [];
  const colours: number[] = [];
  const snow = linear(TREE_COLOURS.snow);
  const needles = linear(TREE_COLOURS.needles);
  const shade = linear(TREE_COLOURS.shadow);
  const trunk = linear(TREE_COLOURS.trunk);
  const mix = (a: number[], b: number[], t: number): number[] =>
    a.map((x, i) => x + ((b[i] as number) - x) * t);
  const tri = (p: number[][], c: number[][]): void => {
    for (let i = 0; i < 3; i++) {
      positions.push(...(p[i] as number[]));
      colours.push(...(c[i] as number[]));
    }
  };
  // Trunk: an open prism from below the ground to the first layer.
  const n = 5;
  for (let i = 0; i < n; i++) {
    const a0 = (2 * Math.PI * i) / n;
    const a1 = (2 * Math.PI * (i + 1)) / n;
    const p = (a: number, y: number): number[] => [
      TRUNK.radius * Math.cos(a),
      y,
      -TRUNK.radius * Math.sin(a),
    ];
    const lo = -TRUNK.sink;
    const hi = (LAYERS[0].foot as number) + 0.05;
    tri([p(a0, lo), p(a1, lo), p(a1, hi)], [trunk, trunk, trunk]);
    tri([p(a0, lo), p(a1, hi), p(a0, hi)], [trunk, trunk, trunk]);
  }
  LAYERS.forEach((layer, li) => {
    const h = layer.tip - layer.foot;
    const tip = [0, layer.tip, 0];
    const midY = layer.foot + 0.5 * h;
    const ring = (y: number, r: number, jitter: number, droop: number, salt: number): number[][] =>
      Array.from({ length: LAYER_SEGMENTS }, (_, i) => {
        const a = (2 * Math.PI * (i + 0.5 * (li % 2))) / LAYER_SEGMENTS;
        const rr = r * (1 + jitter * valueNoise(seed + salt, li * 31 + i, 7, 1));
        return [
          rr * Math.cos(a),
          y - droop * (0.5 + 0.5 * valueNoise(seed + salt, i, li, 1)),
          -rr * Math.sin(a),
        ];
      });
    const mid = ring(midY, layer.radius * 0.5, 0.08, 0, 11);
    const rim = ring(layer.foot, layer.radius, 0.22, 0.04, 17);
    const under = [0, layer.foot + 0.12 * h, 0];
    for (let i = 0; i < LAYER_SEGMENTS; i++) {
      const j = (i + 1) % LAYER_SEGMENTS;
      const m0 = mid[i] as number[];
      const m1 = mid[j] as number[];
      const r0 = rim[i] as number[];
      const r1 = rim[j] as number[];
      // Snow on top, a ragged snowy edge on some branches, dark needles under the snow line.
      const fleck = (k: number): number[] =>
        mix(needles, snow, 0.3 * random(seed, li * 13 + k, 5) ** 2);
      const line = mix(snow, needles, 0.45);
      tri([tip, m0, m1], [snow, line, line]);
      tri([m0, r0, r1], [line, fleck(i), fleck(j)]);
      tri([m0, r1, m1], [line, fleck(j), line]);
      // Underside, closing the layer.
      tri([under, r1, r0], [shade, shade, shade]);
    }
  });
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3));
  g.setAttribute('color', new BufferAttribute(new Float32Array(colours), 3));
  g.computeVertexNormals();
  return g;
}

/** Width of a tree over its height, before the per-tree variation. */
const TREE_WIDTH_RATIO = 0.5;

/** The trees of a scenario as instanced meshes in cells (an empty group when there are none). */
export function createTrees(
  scenario: Readonly<Scenario>,
  geometries: readonly RoadGeometry[],
  terrain: Readonly<TerrainMesh>,
): ScenarioTrees {
  const group = new Group();
  group.name = 'trees';
  const placements = treePlacements(scenario, geometries, terrain);
  const count = placements.length / TREE_STRIDE;
  const geometry = coniferGeometry();
  const material = treeMaterials();
  const cells = new Map<string, number[]>();
  for (let i = 0; i < count; i++) {
    const x = placements[TREE_STRIDE * i] as number;
    const z = placements[TREE_STRIDE * i + 2] as number;
    const key = `${Math.floor(x / TREE_CELL)},${Math.floor(z / TREE_CELL)}`;
    let list = cells.get(key);
    if (!list) cells.set(key, (list = []));
    list.push(i);
  }
  const meshes: { mesh: InstancedMesh; ranks: number[] }[] = [];
  const matrix = new Matrix4();
  const position = new Vector3();
  const rotation = new Quaternion();
  const scale = new Vector3();
  const up = new Vector3(0, 1, 0);
  const tint = new Color();
  let cell = 0;
  for (const list of cells.values()) {
    list.sort((a, b) => treeRank(a) - treeRank(b));
    const mesh = new InstancedMesh(geometry, material.pbr, list.length);
    meshes.push({ mesh, ranks: list.map(treeRank) });
    useTieredMaterial(mesh, material);
    mesh.name = `trees-${cell++}`;
    list.forEach((tree, k) => {
      const o = TREE_STRIDE * tree;
      const height = placements[o + 3] as number;
      const shape = placements[o + 5] as number;
      const width = height * TREE_WIDTH_RATIO * (0.8 + 0.35 * shape);
      position.set(
        placements[o] as number,
        placements[o + 1] as number,
        placements[o + 2] as number,
      );
      rotation.setFromAxisAngle(up, placements[o + 4] as number);
      scale.set(width, height, width);
      mesh.setMatrixAt(k, matrix.compose(position, rotation, scale));
      // A slight per-tree tint: some greener, some greyer.
      tint.setRGB(0.86 + 0.14 * shape, 0.9 + 0.1 * (1 - shape), 0.88 + 0.12 * shape);
      mesh.setColorAt(k, tint);
    });
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.computeBoundingSphere();
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    group.add(mesh);
  }
  return {
    group,
    count,
    setDensity(density: number): number {
      let drawn = 0;
      for (const { mesh, ranks } of meshes) {
        let n = 0;
        while (n < ranks.length && (ranks[n] as number) < density) n++;
        mesh.count = n;
        mesh.visible = n > 0;
        drawn += n;
      }
      return drawn;
    },
    dispose() {
      geometry.dispose();
      disposeTiered(material);
    },
  };
}

/** A scenario's trees (`createTrees`). */
export interface ScenarioTrees {
  group: Group;
  /** Trees placed. */
  count: number;
  /** Draws the share `density` (0..1) of the trees, evenly thinned; returns how many are drawn. */
  setDensity(density: number): number;
  dispose(): void;
}

/**
 * A tree's fixed rank in [0, 1) for `setDensity`: the golden-ratio sequence over its index, so any
 * share of the trees is spread evenly over the forest.
 */
export function treeRank(index: number): number {
  return (index * 0.6180339887498949) % 1;
}

/** The trees of a scenario around its terrain mesh (`ScenarioWorld.terrain`, ./roadMesh.ts). */
export function createScenarioTrees(
  scenario: Readonly<Scenario>,
  terrain: Readonly<TerrainMesh>,
): ScenarioTrees {
  return createTrees(scenario, scenario.roads.map(buildRoadGeometry), terrain);
}
