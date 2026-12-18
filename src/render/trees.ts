/**
 * Snow-laden conifers beside the roads (#108): scenery only, never a collider (the car leaves the
 * road long before it reaches them: a safe reset puts it back, src/scenarios/safeReset.ts).
 *
 * Placement (`treePlacements`, pure and deterministic for a seed): trees stand on the terrain
 * mesh's own triangles (so on the ground exactly), from `TREE_CLEARANCE` beyond every road's paved
 * edge (any road, so the legs of a switchback stay clear too) out to the terrain's extent, thicker
 * further out and in seeded clusters, and never in the open creek under a bridge. Each tree's
 * species comes from seeded stands (`treeSpecies`): spruce, subalpine fir and lodgepole pine.
 *
 * Drawing (`createTrees`), in two levels of detail that cross-fade by distance
 * (./materials/tree.ts):
 *
 * - Near trees, within the preset's `treeDetailDistance`: each species' model of a trunk and
 *   branch cards (./treeSpecies.ts), one instanced mesh per species. `update(camera)` refills
 *   them with the trees around the camera (looked up in cells of `TREE_CELL` m) whenever the
 *   camera has moved a little; the shader fades each tree by its own distance every frame.
 * - Far trees: one impostor quad per tree, turned toward the camera, all in one instanced mesh.
 *
 * So the trees cost a handful of draw calls whatever their number. Each tree gets its own height,
 * width, turn, lean, tint and snow load; in a shaded corner (spec 6.2, ./shade.ts) it is darker and
 * bluer, as the ground is. Trees cast no shadow: the sun's shadow covers only the few metres around
 * the car (src/render/scene.ts), which trees never reach. `setDensity` draws an even share of them
 * (the quality preset's `treeDensity`): trees are ordered by a fixed rank, and only the first are
 * drawn, so a lower density is a subset and nothing is rebuilt.
 */

import {
  BufferAttribute,
  BufferGeometry,
  Color,
  Group,
  InstancedBufferAttribute,
  InstancedMesh,
  Matrix4,
  Quaternion,
  Vector3,
  type Camera,
} from 'three';
import {
  buildRoadGeometry,
  roadPlanTable,
  sampleRoad,
  type RoadGeometry,
} from '../scenarios/geometry';
import { BRIDGE_RAMP, valueNoise, type TerrainMesh } from '../scenarios/terrain';
import type { Scenario } from '../scenarios/types';
import { keepCanvasOpaque, treeAssets, treeMaterials } from './materials/tree';
import { IMPOSTOR_OUTLINE } from './materials/treeTextures';
import { disposeTiered, useTieredMaterial } from './materials/tier';
import { SHADE_COLOUR, shadeAmount } from './shade';
import { TREE_SPECIES, type TreeModel, type TreeSpeciesId } from './treeSpecies';

/** Closest a tree stands to any road's paved edge, m. */
export const TREE_CLEARANCE = 10;
/** Mean ground area per tree where the forest is at its thickest, m². */
export const TREE_AREA = 55;
/** Side of the square cells the near trees are looked up in, m. */
export const TREE_CELL = 32;
/** Tree heights, m. */
export const TREE_HEIGHT = { min: 7, max: 17 } as const;

/** Values per tree in `treePlacements`' output. */
export const TREE_STRIDE = 8;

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
 * about +Y, rad; tint, 0..1; the station, m, and the index of the road the ground beside it
 * belongs to, for the shaded corners). Pure: the same terrain, roads and seed give the same trees.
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
        station,
        terrain.roadIndices[a] as number,
      );
    }
  }
  return new Float32Array(out);
}

/** Share of each species in the forest (spruce, fir, pine), before the stands' noise. */
const SPECIES_SHARE = [0.5, 0.3, 0.2] as const;
/**
 * Width of a tree over its species' usual width: range of the per-tree variation. Wide on the
 * whole: roadside conifers grow in the open, with fuller crowns than the narrow spires inside a
 * stand, and the forest should read as full as a wall of cones from the road.
 */
export const WIDTH_VARIATION = [0.98, 1.52] as const;
/** Largest lean of a trunk from the vertical, rad. */
const MAX_LEAN = 0.05;
/** How far a tree's foot sinks below the ground, in tree heights (the trunk starts below it). */
const SINK = 0.01;
/** Snow load per tree: range of the factor on the textures' snow. */
const SNOW_LOAD = [0.75, 1.1] as const;
/** Margin beyond the detail distance within which `update` gathers near trees, m. */
const GATHER_MARGIN = 16;
/** Camera travel after which `update` gathers the near trees again, m. */
const GATHER_STEP = 2;

/**
 * The species of a tree at (x, z): seeded stands about 120 m across, each favouring one species,
 * with single trees of the others mixed in. `pick` is a uniform number in [0, 1).
 */
export function treeSpecies(seed: number, x: number, z: number, pick: number): TreeSpeciesId {
  // The stand's lean toward each species, from three noise fields.
  const weights = TREE_SPECIES.map((_, i) =>
    Math.max(
      0.05,
      (SPECIES_SHARE[i] as number) * (1 + 1.6 * valueNoise(seed + 17 * (i + 1), x, z, 120)),
    ),
  );
  const total = weights.reduce((a, b) => a + b, 0);
  let acc = 0;
  for (let i = 0; i < weights.length; i++) {
    acc += (weights[i] as number) / total;
    if (pick < acc) return TREE_SPECIES[i] as TreeSpeciesId;
  }
  return TREE_SPECIES[TREE_SPECIES.length - 1] as TreeSpeciesId;
}

/** A species model as a Three.js geometry (indexed, with the card attributes). */
export function treeGeometry(model: Readonly<TreeModel>): BufferGeometry {
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(model.positions, 3));
  g.setAttribute('normal', new BufferAttribute(model.normals, 3));
  g.setAttribute('uv', new BufferAttribute(model.uvs, 2));
  g.setAttribute('color', new BufferAttribute(model.colours, 3));
  g.setAttribute('aSnowFace', new BufferAttribute(model.snowFaces, 1));
  g.setIndex(new BufferAttribute(model.indices, 1));
  return g;
}

/**
 * The impostor: a quad from x = -0.25 to 0.25 and y = 0 to 1 cut to the impostor's outline (its
 * corners cut off above the shoulder, as the trees narrow), uv with v down from the top.
 */
function impostorGeometry(): BufferGeometry {
  const { base, shoulder, top } = IMPOSTOR_OUTLINE;
  const points = [
    [-base, 0],
    [base, 0],
    [base, shoulder],
    [top, 1],
    [-top, 1],
    [-base, shoulder],
  ] as const;
  const g = new BufferGeometry();
  g.setAttribute(
    'position',
    new BufferAttribute(new Float32Array(points.flatMap(([x, y]) => [x, y, 0])), 3),
  );
  g.setAttribute(
    'normal',
    new BufferAttribute(new Float32Array(points.flatMap(() => [0, 0, 1])), 3),
  );
  g.setAttribute(
    'uv',
    new BufferAttribute(new Float32Array(points.flatMap(([x, y]) => [(x + 0.25) / 0.5, 1 - y])), 2),
  );
  g.setIndex([0, 1, 2, 0, 2, 5, 5, 2, 3, 5, 3, 4]);
  return g;
}

/** The trees of a scenario, near and far (an empty group when there are none). */
export function createTrees(
  scenario: Readonly<Scenario>,
  geometries: readonly RoadGeometry[],
  terrain: Readonly<TerrainMesh>,
): ScenarioTrees {
  const group = new Group();
  group.name = 'trees';
  const placements = treePlacements(scenario, geometries, terrain);
  const count = placements.length / TREE_STRIDE;
  const seed = scenario.terrain.seed;
  const { models } = treeAssets();
  const materials = treeMaterials();

  // Every tree's matrix (near model), impostor matrix, colour, snow load and species, ordered by
  // rank so that the first `n` are an even share of the forest.
  const order = Array.from({ length: count }, (_, i) => i).sort(
    (a, b) => treeRank(a) - treeRank(b),
  );
  const ranks = new Float32Array(count);
  const matrices = new Float32Array(16 * count);
  const colours = new Float32Array(3 * count);
  const snow = new Float32Array(count);
  const species = new Uint8Array(count);
  const feet = new Float32Array(2 * count);
  const impostorMatrices = new Float32Array(16 * count);
  const impostorData = new Float32Array(2 * count);
  const matrix = new Matrix4();
  const position = new Vector3();
  const rotation = new Quaternion();
  const lean = new Quaternion();
  const scale = new Vector3();
  const up = new Vector3(0, 1, 0);
  const axis = new Vector3();
  const tint = new Color();
  const shaded = scenario.scenery.shaded;
  const perSpecies = TREE_SPECIES.map(() => 0);
  order.forEach((tree, k) => {
    const o = TREE_STRIDE * tree;
    const x = placements[o] as number;
    const z = placements[o + 2] as number;
    const height = placements[o + 3] as number;
    const turn = placements[o + 4] as number;
    const shape = placements[o + 5] as number;
    const kind = treeSpecies(seed, x, z, (shape * 13.37) % 1);
    const s = TREE_SPECIES.indexOf(kind);
    perSpecies[s] = (perSpecies[s] as number) + 1;
    ranks[k] = treeRank(tree);
    species[k] = s;
    feet[2 * k] = x;
    feet[2 * k + 1] = z;
    const width =
      height *
      (WIDTH_VARIATION[0] + (WIDTH_VARIATION[1] - WIDTH_VARIATION[0]) * ((shape * 7.31) % 1));
    position.set(x, (placements[o + 1] as number) - SINK * height, z);
    rotation.setFromAxisAngle(up, turn);
    const leanAngle = MAX_LEAN * ((shape * 3.17) % 1);
    axis.set(Math.cos(turn * 2.3), 0, Math.sin(turn * 2.3));
    rotation.premultiply(lean.setFromAxisAngle(axis, leanAngle));
    scale.set(width, height, width);
    matrix.compose(position, rotation, scale).toArray(matrices, 16 * k);
    matrix.compose(position, rotation.identity(), scale).toArray(impostorMatrices, 16 * k);
    // A slight tint per tree (some greener, some greyer), darker and bluer in a shaded corner.
    const road = geometries[placements[o + 7] as number]?.road.id ?? '';
    const shade = shadeAmount(shaded, road, placements[o + 6] as number);
    tint.setRGB(
      (0.88 + 0.12 * shape) * (1 + (SHADE_COLOUR[0] - 1) * shade),
      (0.92 + 0.08 * (1 - shape)) * (1 + (SHADE_COLOUR[1] - 1) * shade),
      (0.9 + 0.1 * shape) * (1 + (SHADE_COLOUR[2] - 1) * shade),
    );
    tint.toArray(colours, 3 * k);
    snow[k] = SNOW_LOAD[0] + (SNOW_LOAD[1] - SNOW_LOAD[0]) * ((shape * 5.71) % 1);
    impostorData[2 * k] = s;
    impostorData[2 * k + 1] = snow[k] as number;
  });

  // Far trees: one quad each, in one mesh.
  const quad = impostorGeometry();
  const impostors = new InstancedMesh(quad, materials.impostor.pbr, Math.max(count, 1));
  impostors.name = 'tree-impostors';
  useTieredMaterial(impostors, materials.impostor);
  impostors.instanceMatrix.array.set(impostorMatrices);
  impostors.instanceColor = new InstancedBufferAttribute(colours.slice(), 3);
  quad.setAttribute('aTree', new InstancedBufferAttribute(impostorData, 2));
  impostors.count = count;
  impostors.frustumCulled = false;
  impostors.visible = count > 0;
  group.add(impostors);

  // Near trees: one mesh per species, refilled by `update`.
  const near = TREE_SPECIES.map((kind, s) => {
    const geometry = treeGeometry(models[kind]);
    const capacity = Math.max(perSpecies[s] as number, 1);
    const mesh = new InstancedMesh(geometry, materials.near.pbr, capacity);
    mesh.name = `trees-${kind}`;
    useTieredMaterial(mesh, materials.near);
    const colour = new InstancedBufferAttribute(new Float32Array(3 * capacity), 3);
    mesh.instanceColor = colour;
    const load = new InstancedBufferAttribute(new Float32Array(capacity), 1);
    geometry.setAttribute('aTreeSnow', load);
    // Visible (to be compiled with the scene) even when empty; `setDetailDistance(0)` hides them.
    mesh.count = 0;
    mesh.frustumCulled = false;
    group.add(mesh);
    const uploads = [uploaded(mesh.instanceMatrix), uploaded(colour), uploaded(load)];
    return { mesh, geometry, colour, load, uploads };
  });
  for (const object of group.children) {
    object.castShadow = false;
    object.receiveShadow = false;
    keepCanvasOpaque(object);
  }

  // The near trees' lookup: tree indices (in rank order) per cell.
  const cells = new Map<number, number[]>();
  for (let k = 0; k < count; k++) {
    const key = cellKey(
      Math.floor((feet[2 * k] as number) / TREE_CELL),
      Math.floor((feet[2 * k + 1] as number) / TREE_CELL),
    );
    let list = cells.get(key);
    if (!list) cells.set(key, (list = []));
    list.push(k);
  }

  let drawn = count;
  let density = 1;
  let detail = 0;
  const last = { x: Number.NaN, z: Number.NaN };
  // Reused by every gather, so that a gather allocates nothing.
  const counts = near.map(() => 0);
  const gather = (x: number, z: number): void => {
    last.x = x;
    last.z = z;
    const reach = detail + GATHER_MARGIN;
    counts.fill(0);
    if (detail > 0) {
      const i0 = Math.floor((x - reach) / TREE_CELL);
      const i1 = Math.floor((x + reach) / TREE_CELL);
      const j0 = Math.floor((z - reach) / TREE_CELL);
      const j1 = Math.floor((z + reach) / TREE_CELL);
      for (let i = i0; i <= i1; i++)
        for (let j = j0; j <= j1; j++) {
          const list = cells.get(cellKey(i, j));
          if (!list) continue;
          for (let l = 0; l < list.length; l++) {
            const k = list[l] as number;
            if (k >= drawn) continue;
            const dx = (feet[2 * k] as number) - x;
            const dz = (feet[2 * k + 1] as number) - z;
            if (dx * dx + dz * dz > reach * reach) continue;
            const s = species[k] as number;
            const target = near[s] as (typeof near)[number];
            const n = counts[s] as number;
            // Copied value by value: a typed-array view per tree would allocate.
            const matrixOut = target.mesh.instanceMatrix.array as Float32Array;
            for (let e = 0; e < 16; e++) matrixOut[16 * n + e] = matrices[16 * k + e] as number;
            const colourOut = target.colour.array as Float32Array;
            for (let e = 0; e < 3; e++) colourOut[3 * n + e] = colours[3 * k + e] as number;
            (target.load.array as Float32Array)[n] = snow[k] as number;
            counts[s] = n + 1;
          }
        }
    }
    for (let s = 0; s < near.length; s++) {
      const { mesh, uploads } = near[s] as (typeof near)[number];
      const n = counts[s] as number;
      mesh.count = n;
      mesh.visible = detail > 0;
      if (n === 0) continue;
      for (let u = 0; u < uploads.length; u++) markRange(uploads[u] as Uploaded, n);
    }
  };

  return {
    group,
    count,
    setDensity(share: number): number {
      density = share;
      // Trees are in rank order: those with a rank below the share are the first ones.
      let n = 0;
      while (n < count && (ranks[n] as number) < density) n++;
      drawn = n;
      impostors.count = n;
      impostors.visible = n > 0;
      last.x = Number.NaN;
      return n;
    },
    setDetailDistance(distance: number): void {
      detail = Math.max(distance, 0);
      materials.lod.value.x = detail;
      last.x = Number.NaN;
    },
    update(camera: Camera): void {
      // The cameras stand at the scene's top level (./cameras.ts), so their position is in the
      // world frame: no need to update the matrices the renderer updates anyway.
      const { x, z } = camera.position;
      const moved = Math.hypot(x - last.x, z - last.z);
      if (moved < GATHER_STEP) return;
      gather(x, z);
    },
    nearCount(): number {
      return near.reduce((sum, { mesh }) => sum + mesh.count, 0);
    },
    dispose() {
      quad.dispose();
      for (const { geometry } of near) geometry.dispose();
      disposeTiered(materials.near, materials.impostor);
    },
  };
}

/** An instance attribute and the one update range it is uploaded by, kept to be reused. */
interface Uploaded {
  attribute: InstancedBufferAttribute;
  range: { start: number; count: number };
}

function uploaded(attribute: InstancedBufferAttribute): Uploaded {
  return { attribute, range: { start: 0, count: 0 } };
}

/**
 * Marks the first `n` items of an instance attribute for upload. The renderer empties
 * `updateRanges` once it has uploaded them; the same range object goes back in each time, so a
 * gather allocates nothing.
 */
function markRange({ attribute, range }: Uploaded, n: number): void {
  range.count = n * attribute.itemSize;
  attribute.updateRanges.length = 0;
  attribute.updateRanges.push(range);
  attribute.needsUpdate = true;
}

/** A scenario's trees (`createTrees`). */
export interface ScenarioTrees {
  group: Group;
  /** Trees placed. */
  count: number;
  /** Draws the share `density` (0..1) of the trees, evenly thinned; returns how many are drawn. */
  setDensity(density: number): number;
  /** Distance up to which trees are drawn in full (branch cards), m; 0 draws impostors only. */
  setDetailDistance(distance: number): void;
  /**
   * Gathers the near trees around `camera` (call before each frame is drawn; cheap when still).
   * The camera must stand at the scene's top level: its position is read as a world position.
   */
  update(camera: Camera): void;
  /** Trees currently in the near meshes. */
  nearCount(): number;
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
