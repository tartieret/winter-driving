/**
 * The near trees' shapes (#108): BC conifers in winter, built from a trunk and many branch cards
 * (alpha-tested quads carrying a needle-branch texture, ./materials/treeTextures.ts), so the
 * silhouette is ragged and see-through at the edges instead of a cone.
 *
 * Each branch is two crossed cards from the trunk outward: a vertical one (the branch seen from
 * the side: the spine, the drooping branchlets and the snow lying on top) and a horizontal one
 * (seen from above: a frond with snow clumps on its upper face only). Branches stand in whorls up
 * the trunk, shorter toward the top, each whorl turned by the golden angle.
 *
 * Three species: a spruce (Engelmann, white or Sitka: a cone of drooping branches), a subalpine
 * fir (a narrow spire of short, flat, snow-loaded sprays) and a lodgepole pine (a bare trunk to half
 * its height and a short, rounded crown of up-swept branches with tufts of long needles).
 *
 * Pure data, no Three.js: positions in a tree of height 1 standing at the origin (+y up), so the
 * texture code can draw each species' far impostor from the same model.
 */

import { seededRandom } from './materials/noise';
import {
  BARK_TILE,
  branchTile,
  CORE_TILE,
  SIDE_SPINE,
  SIDE_TIP_ROWS,
  type TreeSpeciesId,
  type TileRect,
} from './materials/treeTextures';

export type { TreeSpeciesId } from './materials/treeTextures';
export { TREE_SPECIES } from './materials/treeTextures';

/** Cards in the crown's core, evenly turned about the trunk. */
const CORE_CARDS = 3;

/** Half-width of the core cards over the crown's base radius. */
const CORE_WIDTH = 0.82;

/** Share of the crown, from its base, over which the lower whorls carry extra branches. */
const LOWER_CROWN = 0.4;

/** Height of a side card over the tile's own aspect. */
const CARD_STRETCH = 1.3;

/** Half the width of the impostor tile, in tree heights: no branch reaches further from the axis. */
export const TREE_MAX_RADIUS = 0.25;

/** The shape of one species, in tree heights (the tree is 1 tall). */
export interface SpeciesShape {
  /** Height of the lowest whorl. */
  crownBase: number;
  /** Branch length at the crown's base. */
  radius: number;
  /** Branch length along the crown, from its base (0) to its top (1), as a share of `radius`. */
  profile: (s: number) => number;
  whorls: number;
  branchesPerWhorl: number;
  /**
   * Extra branches in the lowest whorl, fewer up to `LOWER_CROWN` of the crown: the full, heavy
   * lower skirt of a roadside conifer that grows in the open.
   */
  lowerExtra: number;
  /** Downward tilt of the branches at the crown's base and at its top, rad (negative: up). */
  droop: readonly [number, number];
  /** Trunk radius at the foot. */
  trunkRadius: number;
  /** Colour multiplier of the bark, linear RGB. */
  bark: readonly [number, number, number];
  /** Height of the trunk's top (hidden in the crown above it). */
  trunkTop: number;
}

export const SPECIES_SHAPES: Readonly<Record<TreeSpeciesId, Readonly<SpeciesShape>>> = {
  spruce: {
    crownBase: 0.05,
    radius: 0.245,
    profile: (s) => Math.pow(1 - s, 0.88) * (0.93 + 0.07 * Math.min(s * 6, 1)),
    whorls: 16,
    branchesPerWhorl: 6,
    lowerExtra: 3,
    droop: [0.42, 0.05],
    trunkRadius: 0.018,
    bark: [0.85, 0.75, 0.66],
    trunkTop: 0.5,
  },
  fir: {
    crownBase: 0.03,
    radius: 0.2,
    profile: (s) => Math.pow(1 - s, 0.8) * (0.92 + 0.08 * Math.min(s * 5, 1)),
    whorls: 18,
    branchesPerWhorl: 6,
    lowerExtra: 2,
    droop: [0.12, -0.1],
    trunkRadius: 0.015,
    bark: [0.72, 0.72, 0.76],
    trunkTop: 0.5,
  },
  pine: {
    crownBase: 0.4,
    radius: 0.15,
    // A rounded crown, widest about a third of the way up.
    profile: (s) => Math.max(0.15, Math.sqrt(Math.max(0, 1 - ((s - 0.3) / 0.72) ** 2))),
    whorls: 11,
    branchesPerWhorl: 5,
    lowerExtra: 1,
    droop: [0.15, -0.35],
    trunkRadius: 0.02,
    bark: [1.05, 0.72, 0.52],
    trunkTop: 0.9,
  },
};

/** A tree model: indexed triangles over vertices with their attributes (see the module doc). */
export interface TreeModel {
  /** x, y, z per vertex, in tree heights. */
  positions: Float32Array;
  /** Unit normals per vertex, pointing out of the crown (a soft, rounded light on the cards). */
  normals: Float32Array;
  /** u, v per vertex in the branch atlas (v grows down the image, as its rows). */
  uvs: Float32Array;
  /** Linear RGB per vertex: the shading inside the crown, and the bark's tint on the trunk. */
  colours: Float32Array;
  /** Per vertex: 1 where snow shows from both faces (side cards), 0 on the front face only. */
  snowFaces: Float32Array;
  indices: Uint16Array;
}

/** Collects the vertices and triangles of a model. */
class ModelBuilder {
  readonly positions: number[] = [];
  readonly normals: number[] = [];
  readonly uvs: number[] = [];
  readonly colours: number[] = [];
  readonly snowFaces: number[] = [];
  readonly indices: number[] = [];

  vertex(
    p: readonly number[],
    n: readonly number[],
    uv: readonly [number, number],
    colour: readonly number[],
    snowFace: number,
  ): number {
    const index = this.positions.length / 3;
    this.positions.push(p[0] as number, p[1] as number, p[2] as number);
    const len = Math.hypot(n[0] as number, n[1] as number, n[2] as number) || 1;
    this.normals.push((n[0] as number) / len, (n[1] as number) / len, (n[2] as number) / len);
    this.uvs.push(uv[0], uv[1]);
    this.colours.push(colour[0] as number, colour[1] as number, colour[2] as number);
    this.snowFaces.push(snowFace);
    return index;
  }

  /** Two triangles over the quad a, b, c, d (in order around it), facing where a-b-c winds. */
  quad(a: number, b: number, c: number, d: number): void {
    this.indices.push(a, b, c, a, c, d);
  }

  build(): TreeModel {
    return {
      positions: new Float32Array(this.positions),
      normals: new Float32Array(this.normals),
      uvs: new Float32Array(this.uvs),
      colours: new Float32Array(this.colours),
      snowFaces: new Float32Array(this.snowFaces),
      indices: new Uint16Array(this.indices),
    };
  }
}

const add = (a: readonly number[], b: readonly number[], k = 1): number[] =>
  a.map((x, i) => x + k * (b[i] as number));

/**
 * The model of one species. Deterministic for a seed: the same seed gives the same branches.
 */
export function treeModel(species: TreeSpeciesId, seed = 7): TreeModel {
  const shape = SPECIES_SHAPES[species];
  const random = seededRandom(seed * 31 + species.length);
  const out = new ModelBuilder();
  const side = branchTile(species, 'side');
  const top = branchTile(species, 'top');
  const spine = SIDE_SPINE[species];
  const crownTop = 0.985;
  // Light inside the crown: darker toward the trunk and at the bottom.
  const shading = (r: number, reach: number, s: number): number[] => {
    const v = (0.55 + 0.45 * Math.min(r / Math.max(reach, 1e-3), 1)) * (0.85 + 0.15 * s);
    return [v, v, v];
  };
  const normalAt = (p: readonly number[], reach: number): number[] => {
    const r = Math.hypot(p[0] as number, p[2] as number);
    const k = Math.min(r / Math.max(reach, 1e-3), 1);
    return r > 1e-6 ? [((p[0] as number) / r) * k, 0.55, ((p[2] as number) / r) * k] : [0, 1, 0];
  };

  const card = (
    origin: readonly number[],
    along: readonly number[],
    across: readonly number[],
    tile: TileRect,
    reach: number,
    s: number,
    snowFace: number,
    tip: readonly [number, number] = [0, tile.height],
  ): void => {
    // `across` points to the tile's top row (v0) from the branch line. At the tip the card spans
    // only the rows `tip` (tile rows, px), the outline the texture is trimmed to.
    const row = (r: number): number => tile.v0 + ((tile.v1 - tile.v0) * r) / tile.height;
    const at = (r: number): number => 1 - r / (spine.fraction * tile.height);
    const corners: [number[], [number, number]][] = [
      [add(origin, across), [tile.u0, tile.v0]],
      [add(add(origin, across, at(tip[0])), along), [tile.u1, row(tip[0])]],
      [add(add(origin, across, at(tip[1])), along), [tile.u1, row(tip[1])]],
      [add(origin, across, -1 / spine.fraction + 1), [tile.u0, tile.v1]],
    ];
    const ids = corners.map(([p, uv]) => {
      const r = Math.hypot(p[0] as number, p[2] as number);
      return out.vertex(p, normalAt(p, reach), uv, shading(r, reach, s), snowFace);
    }) as [number, number, number, number];
    out.quad(...ids);
  };

  const flatCard = (
    origin: readonly number[],
    along: readonly number[],
    sideways: readonly number[],
    reach: number,
    s: number,
  ): void => {
    // The front face looks up: v0 on the +sideways edge, wound so the normal points up.
    const corners: [number[], [number, number]][] = [
      [add(origin, sideways), [top.u0, top.v0]],
      [add(origin, sideways, -1), [top.u0, top.v1]],
      [add(add(origin, sideways, -1), along), [top.u1, top.v1]],
      [add(add(origin, sideways), along), [top.u1, top.v0]],
    ];
    const ids = corners.map(([p, uv]) => {
      const r = Math.hypot(p[0] as number, p[2] as number);
      return out.vertex(p, normalAt(p, reach), uv, shading(r, reach, s), 0);
    }) as [number, number, number, number];
    // Wind so that the face normal points up.
    const [a, b, c] = ids.map((i) => out.positions.slice(3 * i, 3 * i + 3)) as [
      number[],
      number[],
      number[],
    ];
    const e1 = add(b, a, -1);
    const e2 = add(c, a, -1);
    const ny = (e1[2] as number) * (e2[0] as number) - (e1[0] as number) * (e2[2] as number);
    if (ny >= 0) out.quad(...ids);
    else out.quad(ids[3], ids[2], ids[1], ids[0]);
  };

  // Branches, whorl by whorl.
  const golden = Math.PI * (3 - Math.sqrt(5));
  for (let w = 0; w < shape.whorls; w++) {
    const s = Math.min((w + 0.35 + 0.3 * random()) / shape.whorls, 1);
    const y = shape.crownBase + s * (crownTop - 0.06 - shape.crownBase);
    const reach = shape.radius * shape.profile(s);
    const droop = shape.droop[0] + (shape.droop[1] - shape.droop[0]) * s;
    const k = branchesInWhorl(shape, s);
    for (let b = 0; b < k; b++) {
      const az = (2 * Math.PI * (b + 0.45 * (random() - 0.5))) / k + w * golden;
      // The card runs a little past the branch's tip (the tile's margin).
      const length = Math.min(reach * (0.78 + 0.4 * random()), TREE_MAX_RADIUS * 0.98);
      const tilt = droop + 0.12 * (random() - 0.5);
      const dir = [Math.cos(az) * Math.cos(tilt), -Math.sin(tilt), -Math.sin(az) * Math.cos(tilt)];
      const flat = [Math.sin(az), 0, Math.cos(az)];
      const origin = [0, y + 0.01 * (random() - 0.5), 0];
      const along = dir.map((x) => x * length);
      // Side card: as tall as half its length (the tile's 2:1), the spine at its row.
      // Stretched a little taller than the tile's 2:1, so the layers overlap into a full crown.
      const height = (CARD_STRETCH * length * side.height) / side.width;
      const across = [0, height * spine.fraction, 0];
      card(origin, along, across, side, reach, s, 1, SIDE_TIP_ROWS[species]);
      // Flat card: as wide as half its length, tilted like the spine's mean slope.
      const half = length * 0.25;
      const lift = [0, -spine.slope * length, 0];
      flatCard(
        origin,
        add(along, lift),
        flat.map((x) => x * half),
        reach,
        s,
      );
    }
  }
  // The crown's core: crossed cards through the trunk, a dense dark cone from the crown's base to
  // the top, narrower than the branches so their ragged tips stay the silhouette.
  for (let i = 0; i < CORE_CARDS; i++) {
    const az = 0.4 + (i * Math.PI) / CORE_CARDS;
    const half = shape.radius * shape.profile(0.1) * CORE_WIDTH;
    const across = [Math.cos(az) * half, 0, -Math.sin(az) * half];
    const y0 = shape.crownBase;
    const corners: [number[], [number, number]][] = [
      [add([0, y0, 0], across), [CORE_TILE.u0, CORE_TILE.v0]],
      [add([0, 1, 0], across), [CORE_TILE.u1, CORE_TILE.v0]],
      [add([0, 1, 0], across, -1), [CORE_TILE.u1, CORE_TILE.v1]],
      [add([0, y0, 0], across, -1), [CORE_TILE.u0, CORE_TILE.v1]],
    ];
    const ids = corners.map(([p, uv]) =>
      out.vertex(p, normalAt(p, half * 2), uv, [0.5, 0.5, 0.5], 1),
    ) as [number, number, number, number];
    out.quad(...ids);
  }
  // Trunk: a tapered, open prism from below the ground to near the top.
  const n = 6;
  const footY = -0.03;
  const topY = shape.trunkTop;
  const bark = shape.bark;
  const ring = (y: number, r: number, v: number): number[] =>
    Array.from({ length: n + 1 }, (_, i) => {
      const a = (2 * Math.PI * i) / n;
      const p = [r * Math.cos(a), y, -r * Math.sin(a)];
      const u = BARK_TILE.u0 + ((BARK_TILE.u1 - BARK_TILE.u0) * i) / n;
      return out.vertex(p, [Math.cos(a), 0.15, -Math.sin(a)], [u, v], bark, 0);
    });
  const foot = ring(footY, shape.trunkRadius, BARK_TILE.v1);
  const head = ring(topY, shape.trunkRadius * (1 - 0.8 * topY), BARK_TILE.v0);
  for (let i = 0; i < n; i++)
    out.quad(foot[i] as number, foot[i + 1] as number, head[i + 1] as number, head[i] as number);
  return out.build();
}

/** Branches in the whorl at `s` along the crown (0: its base, 1: its top). */
export function branchesInWhorl(shape: Readonly<SpeciesShape>, s: number): number {
  const lower = Math.max(0, 1 - s / LOWER_CROWN);
  return shape.branchesPerWhorl + Math.round(shape.lowerExtra * lower);
}

/** Triangles in a model. */
export function triangleCount(model: Readonly<TreeModel>): number {
  return model.indices.length / 3;
}
