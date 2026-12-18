import { describe, expect, it } from 'vitest';
import { greyBytes, normalMapFromHeight, seededRandom, tileableNoise } from './noise';

describe('procedural texture helpers', () => {
  it('gives the same random sequence for the same seed, another for another seed', () => {
    const a = seededRandom(5);
    const b = seededRandom(5);
    const c = seededRandom(6);
    const first = Array.from({ length: 8 }, () => a());
    expect(Array.from({ length: 8 }, () => b())).toEqual(first);
    expect(Array.from({ length: 8 }, () => c())).not.toEqual(first);
    for (const x of first) expect(x >= 0 && x < 1).toBe(true);
  });

  it('builds deterministic noise in [0, 1] that tiles on both axes', () => {
    const size = 64;
    const octaves = [
      { cells: 4, weight: 0.6 },
      { cells: 16, weight: 0.4 },
    ];
    const field = tileableNoise(size, 3, octaves);
    expect(tileableNoise(size, 3, octaves)).toEqual(field);
    expect(tileableNoise(size, 4, octaves)).not.toEqual(field);
    let min = Infinity;
    let max = -Infinity;
    for (const v of field) {
      min = Math.min(min, v);
      max = Math.max(max, v);
    }
    expect(min).toBeGreaterThanOrEqual(0);
    expect(max).toBeLessThanOrEqual(1);
    expect(max - min).toBeGreaterThan(0.2);
    // Across each edge the step is no larger than the largest step inside the texture.
    const at = (k: number): number => field[k] as number;
    let inner = 0;
    let seam = 0;
    for (let y = 0; y < size; y++) {
      for (let x = 0; x + 1 < size; x++)
        inner = Math.max(inner, Math.abs(at(y * size + x + 1) - at(y * size + x)));
      seam = Math.max(seam, Math.abs(at(y * size) - at(y * size + size - 1)));
    }
    for (let x = 0; x < size; x++)
      seam = Math.max(seam, Math.abs(at(x) - at((size - 1) * size + x)));
    expect(seam).toBeLessThanOrEqual(inner + 1e-6);
  });

  it('rejects an octave whose cells do not divide the size', () => {
    expect(() => tileableNoise(64, 1, [{ cells: 5, weight: 1 }])).toThrow();
  });

  it('makes a flat normal map from a flat field and tilts it against the slope', () => {
    const size = 8;
    const flat = normalMapFromHeight(new Float32Array(size * size).fill(0.5), size, 4);
    for (let k = 0; k < flat.length; k += 4) {
      expect([flat[k], flat[k + 1], flat[k + 2]]).toEqual([128, 128, 255]);
    }
    // Height rising with x: the normal leans towards -x (red under 128).
    const ramp = new Float32Array(size * size);
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) ramp[y * size + x] = x / size;
    const tilted = normalMapFromHeight(ramp, size, 4);
    const k = 4 * (3 * size + 3);
    expect(tilted[k]).toBeLessThan(128);
    expect(tilted[k + 1]).toBe(128);
  });

  it('makes normal maps of fields that are not square, wrapping on both axes', () => {
    const width = 8;
    const rows = 4;
    const flat = normalMapFromHeight(new Float32Array(width * rows).fill(0.4), width, 10, rows);
    expect(flat.length).toBe(4 * width * rows);
    for (let k = 0; k < flat.length; k += 4) {
      expect([flat[k], flat[k + 1], flat[k + 2], flat[k + 3]]).toEqual([128, 128, 255, 255]);
    }
    // A ridge rising along v (rows): the normal leans toward -v (green under 128), red stays flat.
    const ridge = new Float32Array(width * rows);
    for (let y = 0; y < rows; y++)
      for (let x = 0; x < width; x++) ridge[y * width + x] = y < 2 ? y : 3 - y;
    const tilted = normalMapFromHeight(ridge, width, 1, rows);
    const k = 4 * (1 * width + 5);
    expect(tilted[k]).toBe(128);
    expect(tilted[k + 1]).not.toBe(128);
  });

  it('writes grey bytes, clamped to [0, 1]', () => {
    expect(Array.from(greyBytes(new Float32Array([0, 0.5, 2])))).toEqual([
      0, 0, 0, 255, 128, 128, 128, 255, 255, 255, 255, 255,
    ]);
  });
});
