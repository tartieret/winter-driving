import { describe, expect, it } from 'vitest';
import {
  TRACK_MAP_SIZE,
  mottleMap,
  softDiscMap,
  trackImprintMaps,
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

  it('print a tyre track the same for the same seed, with relief and darker pressed snow', () => {
    const a = trackImprintMaps(31);
    expect(a.albedo.data).toEqual(trackImprintMaps(31).albedo.data);
    expect(a.normal.data).toEqual(trackImprintMaps(31).normal.data);
    expect(a.normal.data).not.toEqual(trackImprintMaps(32).normal.data);
    expect([a.albedo.width, a.albedo.height]).toEqual([
      TRACK_MAP_SIZE.across,
      TRACK_MAP_SIZE.along,
    ]);
    const greys = Array.from(
      { length: a.albedo.width * a.albedo.height },
      (_, k) => a.albedo.data[4 * k] as number,
    );
    expect(Math.min(...greys)).toBeGreaterThanOrEqual(190);
    expect(Math.max(...greys) - Math.min(...greys)).toBeGreaterThan(30);
    // The untouched snow at the edges stands higher, so brighter, than the pressed middle.
    const at = (i: number, j: number) => pixel(a.albedo, i, j)[0] as number;
    expect(at(0, 10)).toBeGreaterThan(at(TRACK_MAP_SIZE.across / 2 - 3, 10));
  });

  it('draw a soft round sprite: opaque at the centre, clear at the corners', () => {
    const disc = softDiscMap(16);
    expect(pixel(disc, 8, 8)[3]).toBeGreaterThan(200);
    expect(pixel(disc, 0, 0)[3]).toBe(0);
    expect(pixel(disc, 8, 8).slice(0, 3)).toEqual([255, 255, 255]);
  });
});
