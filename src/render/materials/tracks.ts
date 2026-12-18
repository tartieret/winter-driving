/**
 * Materials of the tire tracks in snow (../tireTracks.ts; spec 9: one module per object type;
 * #108). Snow pressed by a tyre is denser, a little darker and smoother than the fresh snow
 * beside it, so it catches the low sun: a light material for the low preset (the imprint's colour map only), a
 * physically based one with the tread imprint's normal map and a lower roughness for medium and
 * high (./tier.ts).
 *
 * Both blend over the road: their alpha is the track's strength (a vertex colour alpha) times a
 * fade with distance behind the car, computed in the vertex shader from the distance the car had
 * travelled when each vertex was laid (`trackDistance`) and the distance it has travelled now
 * (`TrackUniforms.head`), so no vertex is rewritten as the tracks age. Looks only: the tracks give
 * no grip of their own (Product Rule 1; owner review R52, R54).
 *
 * Colours are look and feel (docs/owner-review.md).
 */

import {
  Color,
  MeshLambertMaterial,
  MeshStandardMaterial,
  Vector2,
  type DataTexture,
  type Material,
  type WebGLProgramParametersWithUniforms,
} from 'three';
import { cachedTexture, dataTexture, trackImprintMaps, type TrackMaps } from './proceduralMaps';
import type { TieredMaterial } from './tier';

/** Look of the pressed snow in a track (sRGB colour, roughness of the physically based material). */
export const TRACK_LOOK = {
  /** Pressed snow: a cool grey a step darker than the packed snow road. */
  colour: 0xc2ccd7,
  roughness: 0.38,
  /** Strength of the tread imprint's relief. */
  normalScale: 0.8,
} as const;

/** Share of the track length over which it fades out, at its far end. Dimensionless. */
export const TRACK_FADE_SHARE = 0.35;

/** The uniforms the track materials share: the car's travelled distance now and the track length. */
export interface TrackUniforms {
  /** Distance the car has travelled, m, the same measure as the vertices' `trackDistance`. */
  head: { value: number };
  /** Length after which a track has faded out, m. */
  length: { value: number };
}

let maps: TrackMaps | undefined;
function imprint(): TrackMaps {
  maps ??= trackImprintMaps(31);
  return maps;
}

/** The tread imprint's colour map (cached, shared). */
function albedoTexture(): DataTexture {
  return cachedTexture('track-albedo', () => dataTexture(imprint().albedo, 'colour'));
}

/** The tread imprint's normal map (cached, shared). */
function normalTexture(): DataTexture {
  return cachedTexture('track-normal', () => dataTexture(imprint().normal, 'data'));
}

/** Adds the fade with distance to a built-in material's shaders. */
function withFade(material: Material, uniforms: TrackUniforms): Material {
  material.onBeforeCompile = (shader: WebGLProgramParametersWithUniforms) => {
    shader.uniforms['trackHead'] = uniforms.head;
    shader.uniforms['trackLength'] = uniforms.length;
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
attribute float trackDistance;
uniform float trackHead;
uniform float trackLength;
varying float vTrackFade;`,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
vTrackFade = clamp((trackLength - (trackHead - trackDistance)) / (${TRACK_FADE_SHARE.toFixed(3)} * trackLength), 0.0, 1.0);`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vTrackFade;')
      .replace(
        '#include <color_fragment>',
        '#include <color_fragment>\ndiffuseColor.a *= vTrackFade;',
      );
  };
  material.customProgramCacheKey = () => 'tire-tracks';
  return material;
}

/** Builds the tracks' tiered materials over the shared `uniforms`. */
export function createTrackMaterials(uniforms: TrackUniforms): TieredMaterial {
  const common = {
    color: new Color(TRACK_LOOK.colour),
    vertexColors: true,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -4,
  } as const;
  return {
    basic: withFade(new MeshLambertMaterial({ ...common, map: albedoTexture() }), uniforms),
    pbr: withFade(
      new MeshStandardMaterial({
        ...common,
        map: albedoTexture(),
        normalMap: normalTexture(),
        normalScale: new Vector2(TRACK_LOOK.normalScale, TRACK_LOOK.normalScale),
        roughness: TRACK_LOOK.roughness,
        metalness: 0,
      }),
      uniforms,
    ),
  };
}
