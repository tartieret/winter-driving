import { describe, expect, it } from 'vitest';
import {
  heightToNormalMap,
  mottleMap,
  stripeMap,
  treadNormalMap,
  wBeamNormalMap,
  type PixelMap,
} from './proceduralMaps';

function pixel(map: PixelMap, i: number, j: number): number[] {
  const k = 4 * (j * map.width + i);
  return Array.from(map.data.slice(k, k + 4));
}

describe('procedural maps (#108, W19)', () => {
  it('turn a flat height field into the "no change" normal', () => {
    const map = heightToNormalMap(new Float32Array(16).fill(0.4), 4, 4, 10);
    for (let j = 0; j < 4; j++)
      for (let i = 0; i < 4; i++) expect(pixel(map, i, j)).toEqual([128, 128, 255, 255]);
  });

  it('tilt a normal away from a rise in u', () => {
    // Height rising with u: the surface faces back toward -u, so the normal's x is below 128.
    const heights = new Float32Array(8 * 4);
    for (let j = 0; j < 4; j++) for (let i = 0; i < 8; i++) heights[j * 8 + i] = i < 4 ? i : 7 - i;
    const map = heightToNormalMap(heights, 8, 4, 1);
    expect(pixel(map, 2, 1)[0]).toBeLessThan(128);
    expect(pixel(map, 2, 1)[1]).toBe(128);
  });

  it('give the same bytes for the same seed and different bytes for another', () => {
    const band = { v0: 0.3, v1: 0.7 };
    expect(treadNormalMap(band, 7).data).toEqual(treadNormalMap(band, 7).data);
    expect(treadNormalMap(band, 7).data).not.toEqual(treadNormalMap(band, 8).data);
    expect(mottleMap(32, 5, 128, 60).data).toEqual(mottleMap(32, 5, 128, 60).data);
    expect(mottleMap(32, 5, 128, 60).data).not.toEqual(mottleMap(32, 6, 128, 60).data);
  });

  it('put the tread only inside its band: the sidewalls stay flat', () => {
    const band = { v0: 0.3, v1: 0.7 };
    const map = treadNormalMap(band, 7);
    let flat = true;
    let grooved = false;
    for (let j = 0; j < map.height; j++) {
      const v = (j + 0.5) / map.height;
      for (let i = 0; i < map.width; i++) {
        const [r, g, b] = pixel(map, i, j);
        const isFlat = r === 128 && g === 128 && b === 255;
        // One pixel of slope reaches past each edge of the band (central differences).
        if (v < band.v0 - 2 / map.height || v > band.v1 + 2 / map.height) flat &&= isFlat;
        else if (!isFlat) grooved = true;
      }
    }
    expect(flat).toBe(true);
    expect(grooved).toBe(true);
  });

  it('draw the W-beam ridges across v only', () => {
    const map = wBeamNormalMap();
    for (let j = 0; j < map.height; j++) {
      const row = pixel(map, 0, j);
      for (let i = 1; i < map.width; i++) expect(pixel(map, i, j)).toEqual(row);
    }
    const greens = Array.from({ length: map.height }, (_, j) => pixel(map, 0, j)[1] as number);
    expect(Math.max(...greens) - Math.min(...greens)).toBeGreaterThan(100);
  });

  it('keep a mottle within its spread and tile it without a seam', () => {
    const map = mottleMap(64, 11, 120, 40, 8);
    let min = 255;
    let max = 0;
    for (let k = 0; k < map.data.length; k += 4) {
      min = Math.min(min, map.data[k] as number);
      max = Math.max(max, map.data[k] as number);
    }
    expect(min).toBeGreaterThanOrEqual(80);
    expect(max).toBeLessThanOrEqual(160);
    expect(max - min).toBeGreaterThan(10);
    // Across the wrap, neighbours differ no more than neighbours inside the map do.
    let inside = 0;
    let across = 0;
    for (let j = 0; j < 64; j++) {
      inside = Math.max(
        inside,
        Math.abs((pixel(map, 31, j)[0] as number) - (pixel(map, 32, j)[0] as number)),
      );
      across = Math.max(
        across,
        Math.abs((pixel(map, 63, j)[0] as number) - (pixel(map, 0, j)[0] as number)),
      );
    }
    expect(across).toBeLessThanOrEqual(Math.max(inside, 4) + 2);
  });

  it('paint stripes from their v upward', () => {
    const map = stripeMap(
      [
        { v: 0, rgb: [0, 0, 0] },
        { v: 0.5, rgb: [255, 0, 0] },
      ],
      8,
    );
    expect(pixel(map, 0, 0)).toEqual([0, 0, 0, 255]);
    expect(pixel(map, 1, 7)).toEqual([255, 0, 0, 255]);
  });
});
