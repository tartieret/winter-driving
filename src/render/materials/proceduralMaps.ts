/**
 * Procedural pixel maps for the car and the roadside objects (#108, decision W19: textures are
 * generated at load, no image file is downloaded). Each generator is a pure function of its
 * arguments and a seed (integer hashing through `valueNoise`, no Math.random), so the same seed
 * gives the same bytes, and Vitest can check them without WebGL. `dataTexture` wraps a map into a
 * Three.js texture; each material module caches the textures it makes and shares them across its
 * meshes.
 *
 * Maps are small (at most 256 x 128 px): they carry detail the eye reads at driving distance (tyre
 * tread, the ridges of a W-beam, mottled zinc, concrete), not close-up photography.
 */

import {
  DataTexture,
  LinearFilter,
  LinearMipmapLinearFilter,
  NoColorSpace,
  RepeatWrapping,
  RGBAFormat,
  SRGBColorSpace,
  UnsignedByteType,
} from 'three';
import { smoothstep, valueNoise } from '../../scenarios/terrain';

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

/**
 * A tangent-space normal map from a height field (`width · height` values, 0..1, rows from v = 0),
 * wrapping at the edges (the maps repeat). `strength` scales the slopes: the height unit is
 * `strength` pixels. A flat field gives (128, 128, 255), the "no change" normal.
 */
export function heightToNormalMap(
  heights: Float32Array,
  width: number,
  height: number,
  strength: number,
): PixelMap {
  const map = blank(width, height);
  const at = (i: number, j: number): number =>
    heights[((j + height) % height) * width + ((i + width) % width)] as number;
  for (let j = 0; j < height; j++) {
    for (let i = 0; i < width; i++) {
      const dx = ((at(i + 1, j) - at(i - 1, j)) / 2) * strength;
      const dy = ((at(i, j + 1) - at(i, j - 1)) / 2) * strength;
      const len = Math.hypot(dx, dy, 1);
      const k = 4 * (j * width + i);
      map.data[k] = clampByte((-dx / len) * 127.5 + 127.5);
      map.data[k + 1] = clampByte((-dy / len) * 127.5 + 127.5);
      map.data[k + 2] = clampByte((1 / len) * 127.5 + 127.5);
      map.data[k + 3] = 255;
    }
  }
  return map;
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
  return heightToNormalMap(heights, width, height, 3);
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
  return heightToNormalMap(heights, width, height, 18);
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

/** A repeating, mipmapped texture of a pixel map. */
export function dataTexture(map: PixelMap, kind: MapKind): DataTexture {
  const texture = new DataTexture(map.data, map.width, map.height, RGBAFormat, UnsignedByteType);
  texture.colorSpace = kind === 'colour' ? SRGBColorSpace : NoColorSpace;
  texture.wrapS = RepeatWrapping;
  texture.wrapT = RepeatWrapping;
  texture.magFilter = LinearFilter;
  texture.minFilter = LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.anisotropy = 4;
  texture.needsUpdate = true;
  return texture;
}

const textures = new Map<string, DataTexture>();

/**
 * A texture made once per page by `make` and shared by every mesh and scenario that asks for
 * `key`. Cached textures are small and never disposed.
 */
export function cachedTexture(key: string, make: () => DataTexture): DataTexture {
  let texture = textures.get(key);
  if (!texture) {
    texture = make();
    textures.set(key, texture);
  }
  return texture;
}
