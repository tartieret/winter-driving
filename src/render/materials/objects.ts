/**
 * Materials of the scenario objects drawn by ../objects.ts (spec 9: one module per object type;
 * #108): highway traffic cones (orange, two white retroreflective collars, a black base plate, all
 * from one generated colour map along the cone's height), the stopped car and the painted lines.
 * Light materials for the low preset, physically based ones for medium and high (./tier.ts). The
 * cone keeps its colour map at every preset: it costs nothing and the collars are how a cone reads.
 *
 * Colours are look and feel (docs/owner-review.md, R31).
 */

import { MeshLambertMaterial, MeshStandardMaterial, type DataTexture } from 'three';
import { cachedTexture, dataTexture, stripeMap, type Stripe } from './proceduralMaps';
import type { TieredMaterial } from './tier';

/** Colours of the objects and lines, sRGB. */
export const OBJECT_COLOURS = {
  cone: 0xf26a1b,
  coneCollar: 0xf4f6f2,
  coneBase: 0x1b1c1e,
  stoppedCar: 0x5b6670,
  line: 0xf4f6f8,
} as const;

/**
 * Where the cone's own surface starts on its colour map (texture v): the cone spans `CONE_V0` to 1
 * from its foot to its tip, and the base plate samples v below `CONE_V0`.
 */
export const CONE_V0 = 0.1;

function rgb(hex: number): [number, number, number] {
  return [(hex >> 16) & 255, (hex >> 8) & 255, hex & 255];
}

/** At a share of the cone's height (0 at the foot), the stripe's v. */
const along = (share: number): number => CONE_V0 + (1 - CONE_V0) * share;

/** Base plate, orange, and the two collars, as on a highway cone. */
export const CONE_STRIPES: readonly Stripe[] = [
  { v: 0, rgb: rgb(OBJECT_COLOURS.coneBase) },
  { v: CONE_V0 - 0.02, rgb: rgb(OBJECT_COLOURS.cone) },
  { v: along(0.42), rgb: rgb(OBJECT_COLOURS.coneCollar) },
  { v: along(0.56), rgb: rgb(OBJECT_COLOURS.cone) },
  { v: along(0.66), rgb: rgb(OBJECT_COLOURS.coneCollar) },
  { v: along(0.75), rgb: rgb(OBJECT_COLOURS.cone) },
];

const coneMap = (): DataTexture =>
  cachedTexture('cone', () => dataTexture(stripeMap(CONE_STRIPES), 'colour'));

export function objectMaterials(): {
  cone: TieredMaterial;
  stoppedCar: TieredMaterial;
  line: TieredMaterial;
} {
  return {
    cone: {
      basic: new MeshLambertMaterial({ map: coneMap() }),
      pbr: new MeshStandardMaterial({ map: coneMap(), roughness: 0.55, envMapIntensity: 0.6 }),
    },
    stoppedCar: {
      basic: new MeshLambertMaterial({ color: OBJECT_COLOURS.stoppedCar }),
      pbr: new MeshStandardMaterial({
        color: OBJECT_COLOURS.stoppedCar,
        roughness: 0.4,
        metalness: 0.3,
      }),
    },
    line: {
      basic: new MeshLambertMaterial({ color: OBJECT_COLOURS.line }),
      pbr: new MeshStandardMaterial({ color: OBJECT_COLOURS.line, roughness: 0.7 }),
    },
  };
}
