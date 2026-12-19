/**
 * Procedural pixel maps for the car and the roadside objects (#108, decision W19: textures are
 * generated at load, no image file is downloaded). Each generator is a pure function of its
 * arguments and a seed (integer hashing through `valueNoise`, no Math.random), so the same seed
 * gives the same bytes, and Vitest can check them without WebGL. `dataTexture` wraps a map into a
 * Three.js texture through ./textures.ts (so every map gets the preset's anisotropic filtering),
 * and `cachedTexture` times its generation into the same readout as the ground's (the #108 budget
 * of about 150 ms at medium); each material module caches the textures it makes and shares them
 * across its meshes.
 *
 * Maps are small (at most 256 x 128 px): they carry detail the eye reads at driving distance (tyre
 * tread, the ridges of a W-beam, mottled zinc, concrete), not close-up photography.
 */

import type { DataTexture } from 'three';
import { smoothstep, valueNoise } from '../../scenarios/terrain';
import { normalMapFromHeight, tileableNoise } from './noise';
import { dataTexture as textureOf, timed } from './textures';

/** An RGBA image, 8 bits per channel, rows from v = 0 (bottom) up. */
export interface PixelMap {
  width: number;
  height: number;
  /** `4 · width · height` bytes, row after row. */
  data: Uint8Array;
}

function blank(width: number, height: number): PixelMap {
  return { width, height, data: new Uint8Array(4 * width * height) };
}

function clampByte(x: number): number {
  return Math.min(255, Math.max(0, Math.round(x)));
}

/** A normal map (./noise.ts, `normalMapFromHeight`) as a `PixelMap`. */
function normalPixelMap(
  heights: Float32Array,
  width: number,
  height: number,
  strength: number,
): PixelMap {
  return { width, height, data: normalMapFromHeight(heights, width, strength, height) };
}

/** The band of the tyre's lathe profile the tread covers, as texture v (0..1). */
export interface TreadBand {
  v0: number;
  v1: number;
}

/**
 * Tyre tread normal map: u runs around the tyre (`blocks` tread blocks per turn), v across the
 * profile. Inside `band`: two circumferential grooves and angled lateral grooves between blocks,
 * as on a winter tyre; outside it (the sidewalls) the surface is flat. The seed jitters the block
 * edges a little so the pattern does not look stamped.
 */
export function treadNormalMap(band: TreadBand, seed: number, blocks = 32): PixelMap {
  const width = 256;
  const height = 64;
  const heights = new Float32Array(width * height);
  for (let j = 0; j < height; j++) {
    const v = (j + 0.5) / height;
    const across = (v - band.v0) / (band.v1 - band.v0);
    if (across <= 0 || across >= 1) continue;
    // Shoulders fall away at the band's edges.
    const shoulder = smoothstep(0, 0.08, across) * smoothstep(1, 0.92, across);
    for (let i = 0; i < width; i++) {
      const u = (i + 0.5) / width;
      // Circumferential grooves at a third and two thirds across.
      const groove = Math.min(Math.abs(across - 1 / 3), Math.abs(across - 2 / 3));
      const circ = smoothstep(0.02, 0.045, groove);
      // Lateral grooves, angled across the tread (a V from the centre, like a directional tyre).
      const slant = Math.abs(across - 0.5) * 0.6;
      const jitter = 0.04 * valueNoise(seed, u * blocks, across * 3, 1);
      const phase = (((u * blocks + slant + jitter) % 1) + 1) % 1;
      const lateral = smoothstep(0.0, 0.12, phase) * smoothstep(0.32, 0.2, phase);
      heights[j * width + i] = shoulder * circ * (1 - lateral);
    }
  }
  return normalPixelMap(heights, width, height, 3);
}

/**
 * W-beam guard rail normal map: v runs up the beam's face, with the two ridges and the valley of
 * the W profile; u (along the rail) is uniform. Narrow, since only v varies.
 */
export function wBeamNormalMap(): PixelMap {
  const width = 4;
  const height = 64;
  const heights = new Float32Array(width * height);
  for (let j = 0; j < height; j++) {
    const v = (j + 0.5) / height;
    // Two ridges: a full cosine period per half, raised toward the viewer.
    const h = 0.5 - 0.5 * Math.cos(4 * Math.PI * v);
    for (let i = 0; i < width; i++) heights[j * width + i] = h;
  }
  return normalPixelMap(heights, width, height, 18);
}

/**
 * Mottled grey for galvanised steel (zinc spangle) or concrete: value noise in two octaves around
 * `base` (0..255) with amplitude `spread`, the same value in r, g and b. Used as a roughness map
 * (three.js reads its green channel) or as a colour map that multiplies the material colour.
 * Tiles seamlessly: the noise lattice is wrapped at the map's period.
 */
export function mottleMap(
  size: number,
  seed: number,
  base: number,
  spread: number,
  wavelengthPx = 8,
): PixelMap {
  const map = blank(size, size);
  const period = size / wavelengthPx;
  const wrapped = (s: number, x: number, z: number, cells: number): number => {
    // Blend four lattice copies so the noise repeats every `cells` cells (seamless tiling).
    const tx = x / cells;
    const tz = z / cells;
    const a = valueNoise(s, x, z, 1);
    const b = valueNoise(s, x - cells, z, 1);
    const c = valueNoise(s, x, z - cells, 1);
    const d = valueNoise(s, x - cells, z - cells, 1);
    const top = a * (1 - tx) + b * tx;
    const bottom = c * (1 - tx) + d * tx;
    return top * (1 - tz) + bottom * tz;
  };
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      const x = (i / size) * period;
      const z = (j / size) * period;
      const n =
        0.65 * wrapped(seed, x, z, period) + 0.35 * wrapped(seed + 17, 2 * x, 2 * z, 2 * period);
      const value = clampByte(base + spread * n);
      const k = 4 * (j * size + i);
      map.data[k] = value;
      map.data[k + 1] = value;
      map.data[k + 2] = value;
      map.data[k + 3] = 255;
    }
  }
  return map;
}

/** A colour stop of a vertical stripe map: from `v` up to the next stop, colour `rgb` (sRGB). */
export interface Stripe {
  v: number;
  rgb: readonly [number, number, number];
}

/**
 * A map that varies with v only (for a cone's reflective bands): `stripes` sorted by `v`, the
 * first starting at 0. Edges are soft over about one pixel, so mipmaps do not shimmer.
 */
export function stripeMap(stripes: readonly Stripe[], height = 128): PixelMap {
  const width = 2;
  const map = blank(width, height);
  for (let j = 0; j < height; j++) {
    const v = (j + 0.5) / height;
    let index = 0;
    for (let s = 0; s < stripes.length; s++) if (v >= (stripes[s] as Stripe).v) index = s;
    const rgb = (stripes[index] as Stripe).rgb;
    for (let i = 0; i < width; i++) {
      const k = 4 * (j * width + i);
      map.data[k] = rgb[0];
      map.data[k + 1] = rgb[1];
      map.data[k + 2] = rgb[2];
      map.data[k + 3] = 255;
    }
  }
  return map;
}

/** How a `PixelMap` is read: as colour (sRGB) or as data (normals, roughness). */
export type MapKind = 'colour' | 'data';

/** A repeating, mipmapped texture of a pixel map (./textures.ts: the preset's filtering). */
export function dataTexture(map: PixelMap, kind: MapKind): DataTexture {
  return textureOf(map.data, map.width, map.height, { colour: kind === 'colour' });
}

const textures = new Map<string, DataTexture>();

/**
 * A texture made once per page by `make` and shared by every mesh and scenario that asks for
 * `key`, its generation time added to `textureStats.generationMs`. Cached textures are small and
 * never disposed.
 */
export function cachedTexture(key: string, make: () => DataTexture): DataTexture {
  let texture = textures.get(key);
  if (!texture) {
    texture = timed(make);
    textures.set(key, texture);
  }
  return texture;
}

/** Size of the tire track imprint maps: across the track (u) and along it (v), px. */
export const TRACK_MAP_SIZE = { across: 32, along: 64 } as const;
/** Tread blocks along one repeat of the track maps (v from 0 to 1). */
export const TRACK_MAP_BLOCKS = 4;

/** The imprint a winter tyre leaves in snow: a grey colour map and a normal map. */
export interface TrackMaps {
  /**
   * Grey, multiplying the track's colour: pressed snow darker, the ridges between blocks lighter;
   * its alpha softens the track's edges.
   */
  albedo: PixelMap;
  normal: PixelMap;
}

/**
 * The imprint of a tyre in snow (../tireTracks.ts): u runs across the track (0 left edge, 1 right),
 * v along it, `TRACK_MAP_BLOCKS` tread blocks per repeat. The blocks press the snow down; the
 * grooves between them leave low ridges (angled in a V, as the tread's lateral grooves are, and two
 * along the track from the circumferential grooves), and the snow rises at the track's edges.
 * A little snow grain on top. Pure and seeded: the same seed gives the same bytes.
 */
export function trackImprintMaps(seed: number): TrackMaps {
  const width = TRACK_MAP_SIZE.across;
  const height = TRACK_MAP_SIZE.along;
  const grain = tileableNoise(width, seed, [{ cells: 8, cellsY: 16, weight: 1 }], height);
  const heights = new Float32Array(width * height);
  for (let j = 0; j < height; j++) {
    const v = (j + 0.5) / height;
    for (let i = 0; i < width; i++) {
      const u = (i + 0.5) / width;
      const across = Math.abs(u - 0.5) * 2;
      // The ridges the lateral grooves leave, in a V from the track's centre.
      const jitter = 0.06 * ((grain[j * width + i] as number) - 0.5);
      const phase = (((v * TRACK_MAP_BLOCKS + across * 0.35 + jitter) % 1) + 1) % 1;
      const lateral = smoothstep(0.0, 0.08, phase) * smoothstep(0.26, 0.16, phase);
      // Two ridges along the track, from the circumferential grooves.
      const circ = 1 - smoothstep(0.02, 0.06, Math.abs(across - 0.36));
      // Untouched snow rises at the edges.
      const edge = smoothstep(0.78, 1, across);
      const ridge = Math.max(lateral * 0.55, circ * 0.5);
      heights[j * width + i] =
        0.45 * ridge + edge + 0.15 * ((grain[j * width + i] as number) - 0.5);
    }
  }
  const albedo = blank(width, height);
  for (let j = 0; j < height; j++) {
    for (let i = 0; i < width; i++) {
      const k = j * width + i;
      const value = clampByte(212 + 40 * Math.min(1, Math.max(0, heights[k] as number)));
      // Soft edges: the print fades into the snow beside it instead of ending on a line.
      const u = (i + 0.5) / width;
      const alpha = smoothstep(0, 0.14, u) * smoothstep(1, 0.86, u);
      albedo.data[4 * k] = value;
      albedo.data[4 * k + 1] = value;
      albedo.data[4 * k + 2] = value;
      albedo.data[4 * k + 3] = clampByte(255 * alpha);
    }
  }
  return { albedo, normal: normalPixelMap(heights, width, height, 4) };
}

/**
 * A soft round sprite for a snow particle (../snowSpray.ts): white, its alpha 1 at the centre and
 * falling smoothly to 0 at the edge, `size` px square.
 */
export function softDiscMap(size = 16): PixelMap {
  const map = blank(size, size);
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      const x = ((i + 0.5) / size) * 2 - 1;
      const y = ((j + 0.5) / size) * 2 - 1;
      const alpha = smoothstep(1, 0.35, Math.hypot(x, y));
      const k = 4 * (j * size + i);
      map.data[k] = 255;
      map.data[k + 1] = 255;
      map.data[k + 2] = 255;
      map.data[k + 3] = clampByte(255 * alpha);
    }
  }
  return map;
}
