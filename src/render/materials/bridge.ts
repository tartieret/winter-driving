/**
 * The bridge's materials (spec 9: one module per object type; #108): weathered concrete for the
 * deck and the piers (a generated mottle in the colour map), and the frozen creek under the deck,
 * ice under a dusting of snow with a soft sheen. Light materials for the low preset, physically
 * based ones for medium and high (./tier.ts).
 *
 * Colours are look and feel (docs/owner-review.md, R32).
 */

import { MeshLambertMaterial, MeshStandardMaterial } from 'three';
import { cachedTexture, dataTexture, mottleMap } from './proceduralMaps';
import type { TieredMaterial } from './tier';

/** Concrete, and the snow-dusted ice of the creek (a little greyer than the terrain's snow), sRGB. */
export const BRIDGE_COLOURS = { concrete: 0x9c9a94, creek: 0xd5dde4 } as const;

export function bridgeMaterials(): { concrete: TieredMaterial; creek: TieredMaterial } {
  return {
    concrete: {
      basic: new MeshLambertMaterial({ color: BRIDGE_COLOURS.concrete }),
      pbr: new MeshStandardMaterial({
        color: BRIDGE_COLOURS.concrete,
        map: cachedTexture('concrete', () =>
          dataTexture(mottleMap(128, 23, 214, 50, 16), 'colour'),
        ),
        roughness: 0.92,
        envMapIntensity: 0.6,
      }),
    },
    creek: {
      basic: new MeshLambertMaterial({ color: BRIDGE_COLOURS.creek }),
      pbr: new MeshStandardMaterial({
        color: BRIDGE_COLOURS.creek,
        roughness: 0.3,
        envMapIntensity: 1,
      }),
    },
  };
}
