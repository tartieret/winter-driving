/**
 * Material of the snow spray the wheels throw (../snowSpray.ts; spec 9: one module per object
 * type; #108): small soft white points, sized in metres so they shrink with distance, each with
 * its own fading alpha (a vertex colour alpha). Unlit, so a hint of grey keeps them from glowing
 * in the shade. Drawn only at medium and high (`QualityPreset.sprayParticles`), so there is no
 * light tier. Colours are look and feel (docs/owner-review.md).
 */

import { Color, PointsMaterial, type DataTexture } from 'three';
import { cachedTexture, dataTexture, softDiscMap } from './proceduralMaps';

/** Look of a snow particle: sRGB colour and size across, m. */
export const SPRAY_LOOK = { colour: 0xe6ecf2, size: 0.11 } as const;

function discTexture(): DataTexture {
  return cachedTexture('spray-disc', () => dataTexture(softDiscMap(16), 'colour'));
}

/** Builds the spray's material. */
export function createSprayMaterial(): PointsMaterial {
  return new PointsMaterial({
    color: new Color(SPRAY_LOOK.colour),
    size: SPRAY_LOOK.size,
    sizeAttenuation: true,
    map: discTexture(),
    vertexColors: true,
    transparent: true,
    depthWrite: false,
  });
}
