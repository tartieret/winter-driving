/**
 * Procedural texture helpers for the ground materials (#108, W19: textures are generated at load,
 * no image files): a seeded random generator, tileable value noise and a normal map from a height
 * field. Pure functions over typed arrays, no DOM and no WebGL, so they run in Vitest. The same
 * seed gives the same bytes on every run (no Math.random).
 */

/** A seeded pseudo-random generator (mulberry32): numbers in [0, 1). */
export function seededRandom(seed: number): () => number {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * One octave of noise: `cells` lattice cells across the texture (a divisor of its width), and
 * `cellsY` along it (a divisor of its height; `cells` when omitted).
 */
export interface NoiseOctave {
  cells: number;
  cellsY?: number;
  weight: number;
}

/** Per pixel along one axis: the lattice cell, the next one (wrapped) and the smoothed weight. */
function axisTable(
  size: number,
  cells: number,
): { c0: Int32Array; c1: Int32Array; t: Float32Array } {
  if (size % cells !== 0) throw new Error(`${cells} cells do not divide ${size} px`);
  const step = size / cells;
  const c0 = new Int32Array(size);
  const c1 = new Int32Array(size);
  const t = new Float32Array(size);
  for (let p = 0; p < size; p++) {
    const f = p / step;
    const c = Math.floor(f);
    const u = f - c;
    c0[p] = c;
    c1[p] = (c + 1) % cells;
    t[p] = u * u * (3 - 2 * u);
  }
  return { c0, c1, t };
}

/**
 * A `width` x `height` field of value noise in [0, 1] (rows of `width`) that tiles on both axes:
 * each octave is a random lattice, wrapped at the edges and smoothly interpolated, and the octaves
 * are summed with their weights and normalised. `height` defaults to `width`.
 */
export function tileableNoise(
  width: number,
  seed: number,
  octaves: readonly NoiseOctave[],
  height = width,
): Float32Array {
  const field = new Float32Array(width * height);
  const random = seededRandom(seed);
  let weightSum = 0;
  for (const octave of octaves) {
    const cellsX = octave.cells;
    const cellsY = octave.cellsY ?? octave.cells;
    const ax = axisTable(width, cellsX);
    const ay = axisTable(height, cellsY);
    const lattice = new Float32Array(cellsX * cellsY);
    for (let k = 0; k < lattice.length; k++) lattice[k] = random();
    const w = octave.weight;
    for (let y = 0; y < height; y++) {
      const row0 = (ay.c0[y] as number) * cellsX;
      const row1 = (ay.c1[y] as number) * cellsX;
      const ty = ay.t[y] as number;
      const base = y * width;
      for (let x = 0; x < width; x++) {
        const x0 = ax.c0[x] as number;
        const x1 = ax.c1[x] as number;
        const tx = ax.t[x] as number;
        const a = lattice[row0 + x0] as number;
        const b = lattice[row0 + x1] as number;
        const c = lattice[row1 + x0] as number;
        const d = lattice[row1 + x1] as number;
        const top = a + (b - a) * tx;
        const bottom = c + (d - c) * tx;
        field[base + x] = (field[base + x] as number) + w * (top + (bottom - top) * ty);
      }
    }
    weightSum += w;
  }
  if (weightSum > 0) {
    const inv = 1 / weightSum;
    for (let k = 0; k < field.length; k++) field[k] = (field[k] as number) * inv;
  }
  return field;
}

/**
 * Tangent-space normal map bytes (RGBA, OpenGL convention: +y up) from a height field of `width` x
 * `rows` values (rows of `width`; `rows` defaults to `width`), wrapping at the edges (the maps
 * repeat). `slope` is the height difference, in texels, that one unit of the field makes: larger
 * gives stronger relief. A flat field gives (128, 128, 255), the "no change" normal. The one
 * height-to-normal helper of the generated maps (ground, car, roadside, tracks).
 */
export function normalMapFromHeight(
  height: Float32Array,
  width: number,
  slope: number,
  rows = width,
): Uint8Array {
  const data = new Uint8Array(4 * width * rows);
  for (let y = 0; y < rows; y++) {
    const up = ((y + rows - 1) % rows) * width;
    const down = ((y + 1) % rows) * width;
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const left = x === 0 ? width - 1 : x - 1;
      const right = x === width - 1 ? 0 : x + 1;
      const nx = ((height[row + left] as number) - (height[row + right] as number)) * slope;
      // Row y grows with the texture's v (up in OpenGL texture space).
      const ny = ((height[up + x] as number) - (height[down + x] as number)) * slope;
      const inv = 1 / Math.sqrt(nx * nx + ny * ny + 4);
      const k = 4 * (row + x);
      // (n * 0.5 + 0.5) * 255, rounded: n in [-1, 1] maps to 0..255.
      data[k] = (nx * inv * 127.5 + 128) | 0;
      data[k + 1] = (ny * inv * 127.5 + 128) | 0;
      data[k + 2] = (2 * inv * 127.5 + 128) | 0;
      data[k + 3] = 255;
    }
  }
  return data;
}

/** Grey bytes (RGBA, the value in every colour channel) from a field of values in [0, 1]. */
export function greyBytes(values: Float32Array): Uint8Array {
  const data = new Uint8Array(4 * values.length);
  for (let k = 0; k < values.length; k++) {
    const v = (Math.min(Math.max(values[k] as number, 0), 1) * 255 + 0.5) | 0;
    data[4 * k] = v;
    data[4 * k + 1] = v;
    data[4 * k + 2] = v;
    data[4 * k + 3] = 255;
  }
  return data;
}
