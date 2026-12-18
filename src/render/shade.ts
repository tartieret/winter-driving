/**
 * Shaded corners (docs/spec.md, section 6.2: visual only in the MVP): the road and the terrain are
 * drawn darker and cooler along a scenario's `scenery.shaded` station ranges, as a corner in the
 * shadow of the mountain looks on an overcast winter day. Only the colour changes: the surface
 * stays what the scenario says (packed snow on the highway), so the grip is the same as in the sun.
 *
 * Pure functions over typed arrays (no WebGL), so they are tested in Vitest. The meshes multiply
 * their material colour by the per-vertex colour these return (`vertexColors`). A later
 * photorealistic look (#108) can read the same shade amount for its own lighting.
 *
 * Colour and ramp are look-and-feel choices (docs/owner-review.md, R32).
 */

import type { StationRange } from '../scenarios/types';

/** Colour multiplier at full shade, linear RGB 0..1: darker, and bluer than the sunlit snow. */
export const SHADE_COLOUR = [0.72, 0.77, 0.88] as const;

/** Length over which the shade fades in and out at each end of a shaded range, m. */
export const SHADE_RAMP = 20;

/**
 * How shaded a station of a road is, 0 (sunlit) to 1 (full shade): 1 inside a range, fading
 * linearly to 0 over `SHADE_RAMP` outside each end.
 */
export function shadeAmount(
  shaded: readonly StationRange[],
  road: string,
  station: number,
): number {
  let amount = 0;
  for (const range of shaded) {
    if (range.road !== road) continue;
    const outside = Math.max(range.stationStart - station, station - range.stationEnd, 0);
    amount = Math.max(amount, 1 - Math.min(outside / SHADE_RAMP, 1));
  }
  return amount;
}

/**
 * Per-vertex colour multipliers (r, g, b per vertex) for vertices at `stations` on the roads named
 * by `roadOf(vertex)`: white in the sun, `SHADE_COLOUR` in full shade.
 */
export function shadeColours(
  shaded: readonly StationRange[],
  stations: ArrayLike<number>,
  roadOf: (vertex: number) => string,
): Float32Array {
  const count = stations.length;
  const colours = new Float32Array(3 * count).fill(1);
  if (shaded.length === 0) return colours;
  for (let v = 0; v < count; v++) {
    const a = shadeAmount(shaded, roadOf(v), stations[v] as number);
    if (a === 0) continue;
    colours[3 * v] = 1 + (SHADE_COLOUR[0] - 1) * a;
    colours[3 * v + 1] = 1 + (SHADE_COLOUR[1] - 1) * a;
    colours[3 * v + 2] = 1 + (SHADE_COLOUR[2] - 1) * a;
  }
  return colours;
}
