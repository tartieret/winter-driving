/**
 * The trees' generated textures (#108, W19: made at load, no image file): a branch atlas for the
 * near trees' cards and an impostor atlas for the far trees, each as two RGBA images:
 *
 * - `colour` (sRGB): the needles and the bark; alpha the coverage of the needles and the snow on
 *   them (alpha-tested).
 * - `snow` (data): R the snow lying on the branches (0..1), G a light factor for that snow and the
 *   needles' shading baked into the impostors (1 in the branch atlas, where the cards' vertex
 *   colours carry it).
 *
 * Branch tiles (256 x 128 px) show one branch from the trunk (left) to its tip (right), seen from
 * the side (the spine, branchlets and needles, snow resting on the upper contour) and from above (a
 * frond with snow clumps). The impostor atlas holds each species drawn from its near model
 * (../treeSpecies.ts) by a small software rasteriser, so a far tree looks like the near one.
 *
 * Pure functions over typed arrays, deterministic for a seed (seeded generator and integer-hash
 * noise, no Math.random), so Vitest checks them without WebGL. Rows run down the image, and a
 * texture's v follows them (row 0 at v = 0).
 */

import { valueNoise } from '../../scenarios/terrain';
import { treeModel, type TreeModel } from '../treeSpecies';
import { seededRandom } from './noise';

export const TREE_SPECIES = ['spruce', 'fir', 'pine'] as const;
export type TreeSpeciesId = (typeof TREE_SPECIES)[number];

/** A tile of an atlas: its pixel rectangle and its uv rectangle (v down the rows). */
export interface TileRect {
  x: number;
  y: number;
  width: number;
  height: number;
  u0: number;
  v0: number;
  u1: number;
  v1: number;
}

/** Size of the branch atlas, px: a 2 x 4 grid of 256 x 128 tiles. */
export const BRANCH_ATLAS = { width: 512, height: 512 } as const;
const BRANCH_TILE = { width: 256, height: 128 } as const;

function tileAt(
  atlas: { width: number; height: number },
  col: number,
  row: number,
  w: number,
  h: number,
): TileRect {
  const x = col * w;
  const y = row * h;
  // Half a texel in from the edges, so bilinear filtering never reads the neighbouring tile.
  return {
    x,
    y,
    width: w,
    height: h,
    u0: (x + 0.5) / atlas.width,
    v0: (y + 0.5) / atlas.height,
    u1: (x + w - 0.5) / atlas.width,
    v1: (y + h - 0.5) / atlas.height,
  };
}

/** The branch tile of a species, seen from the side or from above. */
export function branchTile(species: TreeSpeciesId, view: 'side' | 'top'): TileRect {
  return tileAt(
    BRANCH_ATLAS,
    view === 'side' ? 0 : 1,
    TREE_SPECIES.indexOf(species),
    BRANCH_TILE.width,
    BRANCH_TILE.height,
  );
}

/** The bark tile (the trunks). */
export const BARK_TILE: TileRect = tileAt(
  BRANCH_ATLAS,
  0,
  3,
  BRANCH_TILE.width,
  BRANCH_TILE.height,
);

/**
 * The crown's core tile: a dense, dark mass of needles in a ragged cone (base at the left, tip at
 * the right), drawn on a few large cards through the trunk so the crown reads as solid where the
 * branch cards leave gaps.
 */
export const CORE_TILE: TileRect = tileAt(
  BRANCH_ATLAS,
  1,
  3,
  BRANCH_TILE.width,
  BRANCH_TILE.height,
);

/**
 * The spine of a side tile: its row at the trunk, px, and its drop toward the tip as a function of
 * the share of the length (px, down positive). `fraction` is the spine's row over the tile height;
 * `slope` its mean drop over the tile width.
 */
interface Spine {
  y0: number;
  drop: (t: number) => number;
  fraction: number;
  slope: number;
}

function spine(y0: number, drop: (t: number) => number): Spine {
  return {
    y0,
    drop,
    fraction: y0 / BRANCH_TILE.height,
    slope: drop(1) / BRANCH_TILE.width,
  };
}

/** Side-view spines: the spruce's droops then turns up, the fir's is flat, the pine's sweeps up. */
export const SIDE_SPINE: Readonly<Record<TreeSpeciesId, Spine>> = {
  spruce: spine(24, (t) => 30 * t - 18 * t * t),
  fir: spine(50, (t) => 10 * t - 14 * t * t),
  pine: spine(88, (t) => -18 * t - 22 * t * t),
};

/**
 * Rows of a side tile's content at its tip (right) edge, px: the card narrows from the full tile
 * height at the trunk to these rows at the tip, so no fragment is spent on the empty corners. The
 * painting is trimmed to the same outline.
 */
export const SIDE_TIP_ROWS: Readonly<Record<TreeSpeciesId, readonly [number, number]>> = {
  spruce: [16, 72],
  fir: [22, 72],
  pine: [22, 78],
};

/**
 * The impostor's outline: half-widths (tree heights) at heights 0, `IMPOSTOR_OUTLINE.shoulder` and
 * 1. The quad is cut to it, and the impostor's picture is trimmed to it.
 */
export const IMPOSTOR_OUTLINE = { base: 0.25, shoulder: 0.35, top: 0.11 } as const;

/** Half-width of the impostor outline at height `y` (tree heights). */
export function impostorHalfWidth(y: number): number {
  const o = IMPOSTOR_OUTLINE;
  if (y <= o.shoulder) return o.base;
  return o.base + ((o.top - o.base) * (y - o.shoulder)) / (1 - o.shoulder);
}

/** Size of the impostor atlas, px: one 128 x 256 tile per species. */
export const IMPOSTOR_ATLAS = { width: 512, height: 256 } as const;

/** The impostor tile of a species: the tree from x = -0.25 to 0.25 and y = 0 to 1 (heights). */
export function impostorTile(species: TreeSpeciesId): TileRect {
  return tileAt(IMPOSTOR_ATLAS, TREE_SPECIES.indexOf(species), 0, 128, 256);
}

/** A tree texture: colour (sRGB, alpha) and snow (R snow, G light) bytes, RGBA. */
export interface TreeImage {
  width: number;
  height: number;
  colour: Uint8Array;
  snow: Uint8Array;
}

type Rgb = readonly [number, number, number];

/** Needle colours (sRGB 0..1) of each species: at the base of a needle and at its tip. */
const NEEDLES: Readonly<Record<TreeSpeciesId, { base: Rgb; tip: Rgb; wood: Rgb }>> = {
  spruce: { base: [0.12, 0.21, 0.18], tip: [0.24, 0.36, 0.31], wood: [0.24, 0.18, 0.13] },
  fir: { base: [0.1, 0.2, 0.14], tip: [0.2, 0.34, 0.22], wood: [0.22, 0.18, 0.14] },
  pine: { base: [0.17, 0.23, 0.11], tip: [0.32, 0.4, 0.19], wood: [0.3, 0.21, 0.14] },
};

/** A float image being painted: straight colour, coverage and snow per pixel. */
class Canvas {
  readonly rgb: Float32Array;
  readonly alpha: Float32Array;
  readonly snow: Float32Array;
  /** The rectangle strokes are clipped to (the current tile, 2 px in from its edges). */
  clip = { x0: 0, y0: 0, x1: 0, y1: 0 };

  constructor(
    readonly width: number,
    readonly height: number,
  ) {
    this.rgb = new Float32Array(3 * width * height);
    this.alpha = new Float32Array(width * height);
    this.snow = new Float32Array(width * height);
    this.clip = { x0: 0, y0: 0, x1: width, y1: height };
  }

  setClip(tile: TileRect, margin = 2): void {
    this.clip = {
      x0: tile.x + margin,
      y0: tile.y + margin,
      x1: tile.x + tile.width - margin,
      y1: tile.y + tile.height - margin,
    };
  }

  /**
   * A capsule from (x0, y0) to (x1, y1), radius r0 to r1 (px), anti-aliased, painted over the
   * image in `colour` at `opacity`; when `snow` is set, it adds snow instead of needles.
   */
  stroke(
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    r0: number,
    r1: number,
    colour: Rgb | null,
    opacity = 1,
  ): void {
    const rMax = Math.max(r0, r1) + 0.5;
    const xa = Math.max(Math.floor(Math.min(x0, x1) - rMax), this.clip.x0);
    const xb = Math.min(Math.ceil(Math.max(x0, x1) + rMax), this.clip.x1);
    const ya = Math.max(Math.floor(Math.min(y0, y1) - rMax), this.clip.y0);
    const yb = Math.min(Math.ceil(Math.max(y0, y1) + rMax), this.clip.y1);
    const dx = x1 - x0;
    const dy = y1 - y0;
    const len2 = dx * dx + dy * dy;
    const inv = len2 > 0 ? 1 / len2 : 0;
    const reach2 = rMax * rMax;
    const cr = colour ? colour[0] : 0;
    const cg = colour ? colour[1] : 0;
    const cb = colour ? colour[2] : 0;
    const { rgb, alpha, snow, width } = this;
    for (let y = ya; y < yb; y++) {
      const py = y + 0.5 - y0;
      for (let x = xa; x < xb; x++) {
        const px = x + 0.5 - x0;
        let t = (px * dx + py * dy) * inv;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        const ex = px - t * dx;
        const ey = py - t * dy;
        const d2 = ex * ex + ey * ey;
        if (d2 >= reach2) continue;
        let cover = r0 + (r1 - r0) * t + 0.5 - Math.sqrt(d2);
        if (cover <= 0) continue;
        if (cover > 1) cover = 1;
        const k = y * width + x;
        const a = cover * opacity;
        if (colour === null) {
          snow[k] = (snow[k] as number) + (1 - (snow[k] as number)) * a;
          continue;
        }
        const old = alpha[k] as number;
        const keep = old * (1 - a);
        const out = a + keep;
        const i = 3 * k;
        rgb[i] = (cr * a + (rgb[i] as number) * keep) / out;
        rgb[i + 1] = (cg * a + (rgb[i + 1] as number) * keep) / out;
        rgb[i + 2] = (cb * a + (rgb[i + 2] as number) * keep) / out;
        alpha[k] = out;
      }
    }
  }

  /** A round clump of snow, radius r px. */
  snowBlob(x: number, y: number, r: number, amount = 1): void {
    this.stroke(x, y, x, y, r, r, null, amount);
  }

  /**
   * Gives the transparent pixels of `tile` the mean colour of its needles, so the mipmaps do not
   * darken or lighten the cards' ragged edges.
   */
  bleed(tile: TileRect): void {
    const sum = [0, 0, 0];
    let weight = 0;
    for (let y = tile.y; y < tile.y + tile.height; y++)
      for (let x = tile.x; x < tile.x + tile.width; x++) {
        const k = y * this.width + x;
        const a = this.alpha[k] as number;
        for (let c = 0; c < 3; c++)
          sum[c] = (sum[c] as number) + a * (this.rgb[3 * k + c] as number);
        weight += a;
      }
    if (weight === 0) return;
    for (let y = tile.y; y < tile.y + tile.height; y++)
      for (let x = tile.x; x < tile.x + tile.width; x++) {
        const k = y * this.width + x;
        const a = this.alpha[k] as number;
        if (a >= 0.99) continue;
        for (let c = 0; c < 3; c++) {
          const i = 3 * k + c;
          this.rgb[i] = (this.rgb[i] as number) * a + ((sum[c] as number) / weight) * (1 - a);
        }
      }
  }

  /** The image as colour and snow bytes; `light` (per pixel, 0..1) fills the snow image's G. */
  bytes(light?: Float32Array): TreeImage {
    const n = this.width * this.height;
    // Clamped arrays round and clamp on assignment.
    const colour = new Uint8ClampedArray(4 * n);
    const snow = new Uint8ClampedArray(4 * n);
    const { rgb, alpha } = this;
    const snowField = this.snow;
    for (let k = 0; k < n; k++) {
      const a = alpha[k] as number;
      const s = snowField[k] as number;
      colour[4 * k] = (rgb[3 * k] as number) * 255;
      colour[4 * k + 1] = (rgb[3 * k + 1] as number) * 255;
      colour[4 * k + 2] = (rgb[3 * k + 2] as number) * 255;
      colour[4 * k + 3] = (a > s ? a : s) * 255;
      snow[4 * k] = s * 255;
      snow[4 * k + 1] = light ? (light[k] as number) * 255 : 255;
      snow[4 * k + 3] = 255;
    }
    return {
      width: this.width,
      height: this.height,
      colour: new Uint8Array(colour.buffer),
      snow: new Uint8Array(snow.buffer),
    };
  }
}

const mixRgb = (a: Rgb, b: Rgb, t: number): Rgb => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
];

/** Needles along a twig from (x0, y0) to (x1, y1): pairs of short strokes, swept toward the tip. */
function needles(
  canvas: Canvas,
  random: () => number,
  species: TreeSpeciesId,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  options: { step: number; length: number; angle: number; spread: number; hang?: number },
): void {
  const colours = NEEDLES[species];
  const len = Math.hypot(x1 - x0, y1 - y0);
  if (len < 0.5) return;
  const ux = (x1 - x0) / len;
  const uy = (y1 - y0) / len;
  for (let d = 0; d <= len; d += options.step * (0.7 + 0.6 * random())) {
    const px = x0 + ux * d;
    const py = y0 + uy * d;
    // Needles shorten toward the tip of the twig.
    const l = options.length * (1 - 0.45 * (d / len)) * (0.75 + 0.5 * random());
    for (const sign of [-1, 1]) {
      const a = sign * (options.angle + options.spread * (random() - 0.5));
      let nx = ux * Math.cos(a) - uy * Math.sin(a);
      let ny = ux * Math.sin(a) + uy * Math.cos(a);
      if (options.hang) {
        ny += options.hang;
        const n = Math.hypot(nx, ny);
        nx /= n;
        ny /= n;
      }
      const shade = random();
      const colour = mixRgb(colours.base, colours.tip, 0.25 + 0.75 * shade * shade);
      canvas.stroke(px, py, px + nx * l, py + ny * l, 0.9, 0.55, colour);
    }
  }
}

/** A polyline along a curve, as `segments` strokes of a tapering width. */
function twig(
  canvas: Canvas,
  point: (t: number) => readonly [number, number],
  width: readonly [number, number],
  colour: Rgb,
  segments = 12,
): void {
  for (let i = 0; i < segments; i++) {
    const [ax, ay] = point(i / segments);
    const [bx, by] = point((i + 1) / segments);
    const r0 = width[0] + (width[1] - width[0]) * (i / segments);
    const r1 = width[0] + (width[1] - width[0]) * ((i + 1) / segments);
    canvas.stroke(ax, ay, bx, by, r0, r1, colour);
  }
}

/** Per species, how the side view's branchlets hang and how much snow they hold. */
const SIDE_STYLE: Readonly<
  Record<
    TreeSpeciesId,
    {
      /** Branchlet angle below the spine (rad, down positive): range. */
      angle: readonly [number, number];
      /** Branchlet length at the trunk and at the tip, px. */
      length: readonly [number, number];
      step: number;
      perStep: number;
      needle: { step: number; length: number; angle: number; spread: number; hang?: number };
      /** Snow thickness on the upper contour, px, and the share of it left bare. */
      snow: number;
      gaps: number;
    }
  >
> = {
  spruce: {
    angle: [0.45, 1.5],
    length: [100, 18],
    step: 0.026,
    perStep: 3,
    needle: { step: 2.3, length: 5.5, angle: 1.0, spread: 0.7, hang: 0.45 },
    snow: 9,
    gaps: 0.1,
  },
  fir: {
    angle: [-0.55, 0.75],
    length: [40, 12],
    step: 0.024,
    perStep: 3,
    needle: { step: 1.9, length: 5, angle: 1.3, spread: 0.4 },
    snow: 10,
    gaps: 0.05,
  },
  pine: {
    angle: [-1.1, -0.1],
    length: [30, 12],
    step: 0.07,
    perStep: 2,
    needle: { step: 2.2, length: 11, angle: 0.55, spread: 0.7 },
    snow: 7,
    gaps: 0.15,
  },
};

/** A tuft of long pine needles bursting from (x, y) around the direction `a` (rad). */
function tuft(canvas: Canvas, random: () => number, x: number, y: number, a: number): void {
  const colours = NEEDLES.pine;
  for (let i = 0; i < 30; i++) {
    const d = a + 2.4 * (random() - 0.5);
    const l = 11 + 8 * random();
    const colour = mixRgb(colours.base, colours.tip, random());
    canvas.stroke(x, y, x + Math.cos(d) * l, y + Math.sin(d) * l, 0.7, 0.45, colour);
  }
}

/** The side view of a species' branch, in `tile`. */
function paintSide(canvas: Canvas, tile: TileRect, species: TreeSpeciesId, seed: number): void {
  const random = seededRandom(seed);
  const style = SIDE_STYLE[species];
  const sp = SIDE_SPINE[species];
  const colours = NEEDLES[species];
  const reach = tile.width * 0.93;
  canvas.setClip(tile);
  const at = (t: number): [number, number] => [tile.x + t * reach, tile.y + sp.y0 + sp.drop(t)];
  const twigs: [number, number, number, number][] = [];
  for (let t = 0.05; t < 0.97; t += style.step * (0.75 + 0.5 * random())) {
    const [x, y] = at(t);
    for (let k = 0; k < style.perStep; k++) {
      const a = style.angle[0] + (style.angle[1] - style.angle[0]) * random();
      const l =
        (style.length[0] + (style.length[1] - style.length[0]) * t) * (0.55 + 0.45 * random());
      // Branchlets point forward and hang (or rise) at `a`, curving a little further down.
      const ex = x + Math.cos(a) * l;
      const ey = y + Math.sin(a) * l;
      twigs.push([x, y, ex, ey]);
    }
  }
  if (species === 'pine') {
    // Pine: bare-ish twigs ending in tufts, and tufts along the outer half of the spine.
    twig(canvas, at, [2.6, 1], colours.wood);
    for (const [x, y, ex, ey] of twigs) {
      canvas.stroke(x, y, ex, ey, 1.1, 0.7, colours.wood);
      tuft(canvas, random, ex, ey, Math.atan2(ey - y, ex - x));
    }
    for (let t = 0.45; t <= 1.0; t += 0.08) {
      const [x, y] = at(Math.min(t, 1));
      const [x2, y2] = at(Math.min(t + 0.02, 1));
      tuft(canvas, random, x, y, Math.atan2(y2 - y, x2 - x) - 0.3);
    }
  } else {
    twig(canvas, at, [2.8, 0.9], colours.wood);
    for (const [x, y, ex, ey] of twigs) {
      canvas.stroke(x, y, ex, ey, 0.8, 0.5, colours.wood);
      needles(canvas, random, species, x, y, ex, ey, style.needle);
    }
    // Needles along the spine itself.
    for (let i = 0; i < 12; i++) {
      const [x, y] = at(i / 12);
      const [x2, y2] = at((i + 1) / 12);
      needles(canvas, random, species, x, y, x2, y2, { ...style.needle, hang: 0.2 });
    }
  }
  // Snow on the upper contour: clumps resting on the topmost needles, with bare gaps, thicker in
  // the middle of the branch than at the trunk (sheltered) or the tip (thin twigs).
  const top = new Float32Array(tile.width).fill(Number.NaN);
  for (let x = tile.x + 2; x < tile.x + tile.width - 2; x++)
    for (let y = tile.y + 2; y < tile.y + tile.height - 2; y++)
      if ((canvas.alpha[y * canvas.width + x] as number) > 0.5) {
        top[x - tile.x] = y;
        break;
      }
  for (let x = tile.x + 6; x < tile.x + reach; x += 1.6) {
    const t = (x - tile.x) / reach;
    const yTop = top[Math.round(x) - tile.x] as number;
    if (Number.isNaN(yTop)) continue;
    const gap = (valueNoise(seed, x, 0, 14) + 1) / 2;
    if (gap < style.gaps) continue;
    const bump = Math.pow(Math.sin(Math.PI * Math.min(0.15 + t * 0.95, 1)), 0.6);
    const r = style.snow * bump * (0.55 + 0.45 * gap) * (0.8 + 0.4 * random());
    if (r < 1) continue;
    canvas.snowBlob(x, yTop + 0.35 * r, r);
  }
  // Clumps caught lower down, on the upper side of the branchlets.
  for (const [x, y, ex, ey] of twigs) {
    if (random() > 0.6) continue;
    const f = 0.15 + 0.6 * random();
    canvas.snowBlob(x + (ex - x) * f, y + (ey - y) * f - 1.5, 2 + 2.5 * random(), 0.95);
  }
}

/** Clears what lies outside the side card's outline (`SIDE_TIP_ROWS`). */
function trimSide(canvas: Canvas, tile: TileRect, species: TreeSpeciesId): void {
  const [tipTop, tipBottom] = SIDE_TIP_ROWS[species];
  for (let x = tile.x; x < tile.x + tile.width; x++) {
    const t = (x + 0.5 - tile.x) / tile.width;
    const top = tile.y + tipTop * t;
    const bottom = tile.y + tile.height + (tipBottom - tile.height) * t;
    for (let y = tile.y; y < tile.y + tile.height; y++) {
      if (y + 0.5 >= top && y + 0.5 <= bottom) continue;
      const k = y * canvas.width + x;
      canvas.alpha[k] = 0;
      canvas.snow[k] = 0;
    }
  }
}

/** The view from above of a species' branch, in `tile`: a frond with snow clumps. */
function paintTop(canvas: Canvas, tile: TileRect, species: TreeSpeciesId, seed: number): void {
  const random = seededRandom(seed);
  const colours = NEEDLES[species];
  const reach = tile.width * 0.93;
  const mid = tile.y + tile.height / 2;
  canvas.setClip(tile);
  const at = (t: number): [number, number] => [
    tile.x + t * reach,
    mid + 2.5 * valueNoise(seed, t * 40, 1, 6),
  ];
  const twigs: [number, number, number, number][] = [];
  const wide = species === 'fir' ? 1.45 : species === 'spruce' ? 1.0 : 0.6;
  const step = species === 'pine' ? 0.07 : 0.03;
  for (let t = 0.06; t < 0.95; t += step * (0.75 + 0.5 * random())) {
    const [x, y] = at(t);
    for (const sign of [-1, 1]) {
      const a = sign * (species === 'fir' ? 1.2 : 0.85 + 0.4 * random());
      const l = Math.min(58 * (1 - 0.6 * t) * (0.6 + 0.4 * random()) * wide, tile.height / 2 - 4);
      twigs.push([x, y, x + Math.cos(a) * l, y + Math.sin(a) * l]);
    }
  }
  twig(canvas, at, [2.6, 0.9], colours.wood);
  for (const [x, y, ex, ey] of twigs) {
    canvas.stroke(x, y, ex, ey, 0.8, 0.5, colours.wood);
    if (species === 'pine') tuft(canvas, random, ex, ey, Math.atan2(ey - y, ex - x));
    else
      needles(canvas, random, species, x, y, ex, ey, {
        step: 2.2,
        length: species === 'fir' ? 5 : 5.5,
        angle: species === 'fir' ? 1.4 : 0.9,
        spread: 0.5,
      });
  }
  if (species === 'pine')
    for (let t = 0.5; t <= 1.0; t += 0.1) {
      const [x, y] = at(Math.min(t, 1));
      tuft(canvas, random, x, y, 0);
    }
  // Snow: clumps along the spine and the inner part of the twigs, broken up by noise.
  const load = species === 'fir' ? 1.15 : species === 'pine' ? 0.8 : 1;
  const clump = (x: number, y: number, r: number): void => {
    const n = (valueNoise(seed + 5, x, y, 11) + 1) / 2;
    if (n < 0.3) return;
    canvas.snowBlob(x, y, r * (0.6 + 0.6 * n) * load);
  };
  for (let t = 0.04; t < 0.95; t += 0.02) {
    const [x, y] = at(t);
    clump(x, y, 6 * Math.sin(Math.PI * Math.min(0.2 + t, 1)));
  }
  for (const [x, y, ex, ey] of twigs)
    for (let f = 0.15; f < 0.75; f += 0.2) clump(x + (ex - x) * f, y + (ey - y) * f, 3.6);
}

/** Bark: grey-brown with vertical streaks and darker furrows (the trunks tint it per species). */
function paintBark(canvas: Canvas, tile: TileRect, seed: number): void {
  for (let y = tile.y; y < tile.y + tile.height; y++)
    for (let x = tile.x; x < tile.x + tile.width; x++) {
      const streak = (valueNoise(seed, x * 6, y * 0.4, 9) + 1) / 2;
      const fleck = (valueNoise(seed + 1, x, y, 3) + 1) / 2;
      const v = 0.55 + 0.35 * streak + 0.15 * fleck;
      const k = y * canvas.width + x;
      canvas.rgb[3 * k] = 0.36 * v;
      canvas.rgb[3 * k + 1] = 0.3 * v;
      canvas.rgb[3 * k + 2] = 0.25 * v;
      canvas.alpha[k] = 1;
    }
}

/** The crown's core: needle strokes filling a ragged cone along the tile. */
function paintCore(canvas: Canvas, tile: TileRect, seed: number): void {
  const random = seededRandom(seed);
  canvas.setClip(tile, 1);
  const mid = tile.y + tile.height / 2;
  const colours = NEEDLES.spruce;
  for (let i = 0; i < 1400; i++) {
    const t = random();
    const half = (tile.height / 2 - 3) * Math.pow(1 - t, 0.9) * (0.75 + 0.25 * random());
    const x = tile.x + 2 + t * (tile.width - 6);
    const y = mid + (2 * random() - 1) * half;
    const a = Math.PI / 2 + (random() - 0.5) * 2.2;
    const l = 4 + 4 * random();
    const colour = mixRgb(colours.base, colours.tip, 0.4 * random());
    canvas.stroke(x, y, x + Math.cos(a) * l, y + Math.sin(a) * l, 1.1, 0.7, colour);
  }
}

/** The branch atlas: side and top tiles of each species, the bark and the crown's core. */
export function buildBranchAtlas(seed = 11): TreeImage {
  const canvas = new Canvas(BRANCH_ATLAS.width, BRANCH_ATLAS.height);
  TREE_SPECIES.forEach((species, i) => {
    const side = branchTile(species, 'side');
    const top = branchTile(species, 'top');
    paintSide(canvas, side, species, seed + 101 * i);
    trimSide(canvas, side, species);
    paintTop(canvas, top, species, seed + 101 * i + 50);
    canvas.bleed(side);
    canvas.bleed(top);
  });
  paintBark(canvas, BARK_TILE, seed + 7);
  paintCore(canvas, CORE_TILE, seed + 9);
  canvas.bleed(CORE_TILE);
  return canvas.bytes();
}

/** Linear to sRGB, for the vertex colours (linear) applied to the atlas colours (sRGB). */
function toSrgbFactor(linear: number): number {
  return linear <= 0.0031308 ? 12.92 * linear : 1.055 * Math.pow(linear, 1 / 2.4) - 0.055;
}

/**
 * Narrows `span` (pixel columns) to the pixels of row centre `sy` on the inner side of the edge from
 * (x0, y0) to (x1, y1), for a triangle of winding `sign` (the sign of its doubled area).
 */
function clipSpan(
  span: { left: number; right: number },
  sign: number,
  sy: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): void {
  if (y0 === y1) {
    if (sign * (x1 - x0) * (sy - y0) < 0) span.right = -1;
    return;
  }
  const xc = x0 + ((sy - y0) * (x1 - x0)) / (y1 - y0);
  if (sign * (y1 - y0) > 0) span.right = Math.min(span.right, Math.floor(xc - 0.5));
  else span.left = Math.max(span.left, Math.ceil(xc - 0.5));
}

/** Supersampling of the impostor rasteriser (per axis). */
const IMPOSTOR_SUPERSAMPLE = 1;

/**
 * The impostor atlas: each species' near model seen from the side (looking along -z, orthographic),
 * drawn with the branch atlas's texels and alpha test, a depth buffer, and the model's vertex
 * colours (the shading inside the crown, baked into the colour and the snow's light).
 */
export function buildImpostorAtlas(
  models: Readonly<Record<TreeSpeciesId, Readonly<TreeModel>>>,
  branches: Readonly<TreeImage>,
): TreeImage {
  const ss = IMPOSTOR_SUPERSAMPLE;
  const out = new Canvas(IMPOSTOR_ATLAS.width, IMPOSTOR_ATLAS.height);
  const light = new Float32Array(IMPOSTOR_ATLAS.width * IMPOSTOR_ATLAS.height).fill(1);
  for (const species of TREE_SPECIES) {
    const tile = impostorTile(species);
    const model = models[species];
    const w = tile.width * ss;
    const h = tile.height * ss;
    const depth = new Float32Array(w * h).fill(-Infinity);
    const rgb = new Float32Array(3 * w * h);
    const snow = new Float32Array(w * h);
    const shade = new Float32Array(w * h);
    const cover = new Uint8Array(w * h);
    const p = model.positions;
    const px = (i: number): number => ((p[3 * i] as number) / 0.5 + 0.5) * w;
    const py = (i: number): number => (1 - (p[3 * i + 1] as number)) * h;
    const { colour: atlasColour, snow: atlasSnow, width: aw, height: ah } = branches;
    const uv = model.uvs;
    // Vertex colours as sRGB factors (the atlas colours are sRGB), interpolated over the faces.
    const col = model.colours.map(toSrgbFactor);
    const faces = model.snowFaces;
    for (let t = 0; t < model.indices.length; t += 3) {
      const ia = model.indices[t] as number;
      const ib = model.indices[t + 1] as number;
      const ic = model.indices[t + 2] as number;
      const ax = px(ia);
      const ay = py(ia);
      const bx = px(ib);
      const by = py(ib);
      const cx = px(ic);
      const cy = py(ic);
      const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
      if (Math.abs(area) < 1e-6) continue;
      // Image y runs down: a negative area is a counter-clockwise (front) face toward +z.
      const snowFace = (faces[ia] as number) > 0.5 || area < 0 ? 1 : 0;
      // Attributes as planes over the image: value = a0 + ax · x + ay · y (from barycentrics).
      const plane = (va: number, vb: number, vc: number): [number, number, number] => {
        const gx = ((vb - va) * (cy - ay) - (vc - va) * (by - ay)) / area;
        const gy = ((vc - va) * (bx - ax) - (vb - va) * (cx - ax)) / area;
        return [va - gx * ax - gy * ay, gx, gy];
      };
      const pz = plane(p[3 * ia + 2] as number, p[3 * ib + 2] as number, p[3 * ic + 2] as number);
      const pu = plane(uv[2 * ia] as number, uv[2 * ib] as number, uv[2 * ic] as number);
      const pv = plane(
        uv[2 * ia + 1] as number,
        uv[2 * ib + 1] as number,
        uv[2 * ic + 1] as number,
      );
      const pr = plane(col[3 * ia] as number, col[3 * ib] as number, col[3 * ic] as number);
      const pg = plane(
        col[3 * ia + 1] as number,
        col[3 * ib + 1] as number,
        col[3 * ic + 1] as number,
      );
      const pb = plane(
        col[3 * ia + 2] as number,
        col[3 * ib + 2] as number,
        col[3 * ic + 2] as number,
      );
      const x0 = Math.max(Math.floor(Math.min(ax, bx, cx)), 0);
      const x1 = Math.min(Math.ceil(Math.max(ax, bx, cx)), w - 1);
      const y0 = Math.max(Math.floor(Math.min(ay, by, cy)), 0);
      const y1 = Math.min(Math.ceil(Math.max(ay, by, cy)), h - 1);
      // Edge functions, each positive inside (whatever the winding).
      const sign = area > 0 ? 1 : -1;
      for (let y = y0; y <= y1; y++) {
        const sy = y + 0.5;
        // The row's span inside the triangle: where each edge crosses the row.
        const span = { left: x0, right: x1 };
        clipSpan(span, sign, sy, ax, ay, bx, by);
        clipSpan(span, sign, sy, bx, by, cx, cy);
        clipSpan(span, sign, sy, cx, cy, ax, ay);
        const left = span.left;
        const right = span.right;
        // Only inside the impostor's outline.
        const half = impostorHalfWidth(1 - sy / h) * 2 * w;
        const inLeft = Math.max(left, Math.ceil(w / 2 - half / 2 - 0.5));
        const inRight = Math.min(right, Math.floor(w / 2 + half / 2 - 0.5));
        for (let x = inLeft; x <= inRight; x++) {
          const sx = x + 0.5;
          const k = y * w + x;
          const z = pz[0] + pz[1] * sx + pz[2] * sy;
          if (z <= (depth[k] as number)) continue;
          const u = pu[0] + pu[1] * sx + pu[2] * sy;
          const v = pv[0] + pv[1] * sx + pv[2] * sy;
          const tx = Math.min(Math.max(Math.floor(u * aw), 0), aw - 1);
          const ty = Math.min(Math.max(Math.floor(v * ah), 0), ah - 1);
          const q = 4 * (ty * aw + tx);
          const s = ((atlasSnow[q] as number) / 255) * snowFace;
          const a = (atlasColour[q + 3] as number) / 255;
          if (a < 0.5 && s < 0.5) continue;
          depth[k] = z;
          cover[k] = 1;
          const g = pg[0] + pg[1] * sx + pg[2] * sy;
          rgb[3 * k] = ((atlasColour[q] as number) / 255) * (pr[0] + pr[1] * sx + pr[2] * sy);
          rgb[3 * k + 1] = ((atlasColour[q + 1] as number) / 255) * g;
          rgb[3 * k + 2] =
            ((atlasColour[q + 2] as number) / 255) * (pb[0] + pb[1] * sx + pb[2] * sy);
          snow[k] = s;
          shade[k] = g;
        }
      }
    }
    // Down to the tile: coverage, and colour, snow and light averaged over the covered samples.
    for (let y = 0; y < tile.height; y++)
      for (let x = 0; x < tile.width; x++) {
        let n = 0;
        const sum = [0, 0, 0, 0, 0];
        for (let j = 0; j < ss; j++)
          for (let i = 0; i < ss; i++) {
            const k = (y * ss + j) * w + (x * ss + i);
            if (!cover[k]) continue;
            n++;
            for (let c = 0; c < 3; c++) sum[c] = (sum[c] as number) + (rgb[3 * k + c] as number);
            sum[3] = (sum[3] as number) + (snow[k] as number);
            sum[4] = (sum[4] as number) + (shade[k] as number);
          }
        const k = (tile.y + y) * out.width + tile.x + x;
        out.alpha[k] = n / (ss * ss);
        if (n === 0) continue;
        for (let c = 0; c < 3; c++) out.rgb[3 * k + c] = (sum[c] as number) / n;
        out.snow[k] = (sum[3] as number) / n;
        light[k] = (sum[4] as number) / n;
      }
    out.bleed(tile);
  }
  return out.bytes(light);
}

/** Both atlases of the trees. */
export interface TreeImages {
  branches: TreeImage;
  impostors: TreeImage;
}

/** The species models (../treeSpecies.ts), as the impostors are drawn from them. */
export function treeModels(): Record<TreeSpeciesId, TreeModel> {
  return Object.fromEntries(TREE_SPECIES.map((species) => [species, treeModel(species)])) as Record<
    TreeSpeciesId,
    TreeModel
  >;
}

/** The branch and impostor atlases (deterministic: the same bytes on every run). */
export function buildTreeImages(models = treeModels()): TreeImages {
  const branches = buildBranchAtlas();
  return { branches, impostors: buildImpostorAtlas(models, branches) };
}

/** The images' buffers, to transfer them from the worker. */
export function treeImageBuffers(images: TreeImages): ArrayBuffer[] {
  return [images.branches, images.impostors].flatMap((image) => [
    image.colour.buffer as ArrayBuffer,
    image.snow.buffer as ArrayBuffer,
  ]);
}
