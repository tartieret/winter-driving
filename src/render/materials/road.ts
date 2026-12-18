/**
 * Road surface materials, one per surface type (docs/spec.md, section 9 guardrail; #108). The
 * surface comes from the scenario data unchanged; only its look is chosen here. Product Rule 1:
 * nothing here touches the physics, a glossy wheel track is drawn, not made slippery.
 *
 * Two textures per surface, both generated in code (W19, no image file):
 * - a road-scale texture (`uv`: across the road and along one marking period) with the colour
 *   and the roughness: two lanes with a dashed yellow centre line and solid white edge lines (the
 *   usual BC two-lane highway marking). On packed snow the markings show only in patches through
 *   the snow, and the wheel tracks in each lane are packed darker and polished smooth by tires
 *   (glossier). On dry asphalt the markings are clear, a little snow lies along the edges, and the
 *   band just inside it is wet from melt (darker and glossier).
 * - a fine detail normal map (`uv1`: world x and z in metres, so it never lines up with the
 *   road-scale texture's repeat): snow grain on packed snow, aggregate on asphalt. Mipmaps flatten
 *   it with distance, which fades the detail out before it can shimmer.
 *
 * The low preset draws the colour texture alone on a Lambert material (cheap); medium and high use
 * a physically based material with the roughness and normal maps, lit by the sky's environment.
 * Look-and-feel values: docs/owner-review.md.
 */
import {
  ClampToEdgeWrapping,
  MeshLambertMaterial,
  MeshStandardMaterial,
  RepeatWrapping,
  Vector2,
  type DataTexture,
  type Material,
} from 'three';
import { SURFACE_IDS, type SurfaceId } from '../../physics/types';
import { smoothstep } from '../../scenarios/terrain';
import { normalMapFromHeight, tileableNoise, type NoiseOctave } from './noise';
import { dataTexture, timed } from './textures';

/**
 * Length of road one texture repeat covers, m: two 3 m dashes with 6 m gaps. A broken yellow
 * centre line on a rural two-lane highway is 3 m painted, 6 m gap in the Alberta Highway Pavement
 * Marking Guide (2003) and the Ontario Traffic Manual Book 11; the 3 m / 9 m pattern applies to
 * white lane lines between lanes of the same direction on rural roads (Ontario), not to the
 * centre line. The BC MoTI manual could not be read here; see owner review R9.
 */
export const MARKING_PERIOD = 18;
/** Dash length and the gap after it, m. */
export const DASH_LENGTH = 3;
/** Painted line width, m. */
export const LINE_WIDTH = 0.12;

/** Road-scale texture size: across the road (u) and along one period (v), px; powers of two. */
export const ROAD_TEXTURE_WIDTH = 128;
export const ROAD_TEXTURE_HEIGHT = 512;

/** Road colours, sRGB 0..255 (look and feel: docs/owner-review.md). */
export const ROAD_COLOURS = {
  asphalt: [62, 64, 68],
  wetAsphalt: [44, 46, 50],
  packedSnow: [214, 220, 226],
  wheelTrack: [168, 175, 184],
  white: [236, 236, 230],
  yellow: [222, 176, 40],
} as const;

/**
 * Surface roughness (the material's microfacet roughness, 0 mirror to 1 matte). Polished wheel
 * tracks and the wet band are the glossy parts that catch the low sun.
 */
export const ROAD_ROUGHNESS = {
  packedSnow: 0.72,
  wheelTrack: 0.3,
  paint: 0.55,
  asphalt: 0.86,
  wetAsphalt: 0.32,
  edgeSnow: 0.8,
} as const;

/** Side of the detail normal map, px, and the ground it covers, m. */
const DETAIL_SIZE = 256;
const DETAIL_TILE: Readonly<Record<SurfaceId, number>> = { dryAsphalt: 0.8, packedSnow: 1.6 };
const DETAIL_OCTAVES: Readonly<Record<SurfaceId, readonly NoiseOctave[]>> = {
  dryAsphalt: [
    { cells: 32, weight: 0.35 },
    { cells: 128, weight: 0.65 },
  ],
  packedSnow: [
    { cells: 8, weight: 0.45 },
    { cells: 32, weight: 0.35 },
    { cells: 128, weight: 0.2 },
  ],
};
/** Relief of the detail normal maps (height difference per texel for a unit of noise). */
const DETAIL_SLOPE: Readonly<Record<SurfaceId, number>> = { dryAsphalt: 3, packedSnow: 4 };
/** How strongly the detail normal map bends the surface normal. */
const DETAIL_NORMAL_SCALE: Readonly<Record<SurfaceId, number>> = {
  dryAsphalt: 0.6,
  packedSnow: 0.8,
};

type Rgb = readonly [number, number, number];

/** Moves `colour` towards `target` by `t` (0 keeps it, 1 replaces it), in place. */
function mixInto(colour: Float64Array, target: Rgb, t: number): void {
  colour[0] = (colour[0] as number) + (target[0] - (colour[0] as number)) * t;
  colour[1] = (colour[1] as number) + (target[1] - (colour[1] as number)) * t;
  colour[2] = (colour[2] as number) + (target[2] - (colour[2] as number)) * t;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/** Coverage of a painted line of width `width` centred at `centre`, both in metres across. */
function lineCoverage(x: number, centre: number, width: number, pixel: number): number {
  const d = Math.abs(x - centre) - width / 2;
  return Math.min(Math.max(0.5 - d / pixel, 0), 1);
}

/** The road-scale texture bytes of one surface (RGBA each, the roughness in every channel). */
export interface RoadTextureData {
  albedo: Uint8Array;
  roughness: Uint8Array;
}

/**
 * The road-scale textures of one road surface for a reference 7 m two-lane road: u runs from the
 * right edge (0) to the left edge (1), v along one `MARKING_PERIOD`. Plain bytes, so it builds
 * without a DOM, and the same bytes on every call.
 */
export function buildRoadTextureData(surface: SurfaceId, roadWidth = 7): RoadTextureData {
  const width = ROAD_TEXTURE_WIDTH;
  const height = ROAD_TEXTURE_HEIGHT;
  const albedo = new Uint8Array(4 * width * height);
  const roughness = new Uint8Array(4 * width * height);
  const snowy = surface === 'packedSnow';
  const base: Rgb = snowy ? ROAD_COLOURS.packedSnow : ROAD_COLOURS.asphalt;
  const pixelAcross = roadWidth / width;
  const half = roadWidth / 2;
  // Wheel tracks: two per lane (lane centres at +/- half a lane), 1.8 m apart.
  const tracks = [half / 2 - 0.9, half / 2 + 0.9, -half / 2 - 0.9, -half / 2 + 0.9];
  // Noise fields over the texture, tiling along v (the period) so the pattern repeats seamlessly:
  // a fine grain (about 2 px), and two layers of snow cover over the paint ("blotch", high
  // values mean thin cover), elongated along the road as traffic smears it.
  const grainField = tileableNoise(width, 7, [{ cells: 64, cellsY: 256, weight: 1 }], height);
  const blotchA = tileableNoise(width, 23, [{ cells: 8, cellsY: 128, weight: 1 }], height);
  const blotchB = tileableNoise(width, 29, [{ cells: 32, cellsY: 256, weight: 1 }], height);
  const grainAmount = snowy ? 0.025 : 0.06;
  const colour = new Float64Array(3);
  for (let j = 0; j < height; j++) {
    const along = ((j + 0.5) / height) * MARKING_PERIOD;
    const dash = along % (MARKING_PERIOD / 2) < DASH_LENGTH ? 1 : 0;
    for (let i = 0; i < width; i++) {
      const across = ((i + 0.5) / width) * roadWidth - half; // m, + left
      const k = j * width + i;
      const grain = (2 * (grainField[k] as number) - 1) * grainAmount;
      colour[0] = base[0] * (1 + grain);
      colour[1] = base[1] * (1 + grain);
      colour[2] = base[2] * (1 + grain);
      let rough: number = snowy ? ROAD_ROUGHNESS.packedSnow : ROAD_ROUGHNESS.asphalt;
      rough += grain * 2;
      const blotch =
        (2 * (blotchA[k] as number) - 1) * 0.6 + (2 * (blotchB[k] as number) - 1) * 0.4;
      if (snowy) {
        // Wheel tracks, packed darker and polished by tires.
        for (const track of tracks) {
          const t = Math.max(0, 1 - Math.abs(across - track) / 0.38);
          if (t === 0) continue;
          mixInto(colour, ROAD_COLOURS.wheelTrack, t * t * (0.55 + 0.25 * blotch));
          rough = lerp(rough, ROAD_ROUGHNESS.wheelTrack, Math.min(1, t * t * 1.3));
        }
      } else {
        // Dry road: a band wet from melt out to 0.9 m from each edge, drying by 1.4 m, then a
        // little drifted snow within 0.4 m of the edge.
        const edgeDistance = half - Math.abs(across);
        const wet = (1 - smoothstep(0.9, 1.4, edgeDistance)) * (0.75 + 0.25 * blotch);
        mixInto(colour, ROAD_COLOURS.wetAsphalt, wet);
        rough = lerp(rough, ROAD_ROUGHNESS.wetAsphalt, wet);
        const drift = Math.min(Math.max(0, 1 - edgeDistance / 0.4) * (0.6 + 0.4 * blotch), 1);
        mixInto(colour, ROAD_COLOURS.packedSnow, drift);
        rough = lerp(rough, ROAD_ROUGHNESS.edgeSnow, drift);
      }
      // Paint: edge lines 0.3 m inside each edge, a dashed centre line.
      const edgeLines = Math.min(
        lineCoverage(across, half - 0.3, LINE_WIDTH, pixelAcross) +
          lineCoverage(across, -(half - 0.3), LINE_WIDTH, pixelAcross),
        1,
      );
      const centreLine = dash * lineCoverage(across, 0, LINE_WIDTH, pixelAcross);
      // On snow the paint shows through only where the cover is thin.
      const visible = snowy ? Math.min(Math.max((blotch - 0.05) * 2.2, 0), 0.75) : 0.95;
      mixInto(colour, ROAD_COLOURS.white, edgeLines * visible);
      mixInto(colour, ROAD_COLOURS.yellow, centreLine * visible);
      rough = lerp(rough, ROAD_ROUGHNESS.paint, Math.min(edgeLines + centreLine, 1) * visible);
      const p = 4 * k;
      albedo[p] = Math.round(Math.min(Math.max(colour[0] as number, 0), 255));
      albedo[p + 1] = Math.round(Math.min(Math.max(colour[1] as number, 0), 255));
      albedo[p + 2] = Math.round(Math.min(Math.max(colour[2] as number, 0), 255));
      albedo[p + 3] = 255;
      const r = Math.round(Math.min(Math.max(rough, 0.05), 1) * 255);
      roughness[p] = r;
      roughness[p + 1] = r;
      roughness[p + 2] = r;
      roughness[p + 3] = 255;
    }
  }
  return { albedo, roughness };
}

/** The detail normal map bytes of one surface (`DETAIL_SIZE` square, tiling). */
export function buildRoadDetailNormalData(surface: SurfaceId): Uint8Array {
  const seed = 101 + SURFACE_IDS.indexOf(surface);
  const height = tileableNoise(DETAIL_SIZE, seed, DETAIL_OCTAVES[surface]);
  return normalMapFromHeight(height, DETAIL_SIZE, DETAIL_SLOPE[surface]);
}

interface RoadTextures {
  albedo: DataTexture;
  roughness: DataTexture;
}

const textureCache = new Map<SurfaceId, RoadTextures>();
const detailCache = new Map<SurfaceId, DataTexture>();

function roadTextures(surface: SurfaceId): RoadTextures {
  const cached = textureCache.get(surface);
  if (cached) return cached;
  const data = timed(() => buildRoadTextureData(surface));
  const across = { wrapS: ClampToEdgeWrapping, wrapT: RepeatWrapping } as const;
  const w = ROAD_TEXTURE_WIDTH;
  const h = ROAD_TEXTURE_HEIGHT;
  const textures = {
    albedo: dataTexture(data.albedo, w, h, { colour: true, ...across }),
    roughness: dataTexture(data.roughness, w, h, { colour: false, ...across }),
  };
  textureCache.set(surface, textures);
  return textures;
}

/** The detail normal map, built only when a physically based material needs it. */
function detailNormal(surface: SurfaceId): DataTexture {
  const cached = detailCache.get(surface);
  if (cached) return cached;
  const bytes = timed(() => buildRoadDetailNormalData(surface));
  const texture = dataTexture(bytes, DETAIL_SIZE, DETAIL_SIZE, { colour: false, channel: 1 });
  const tile = DETAIL_TILE[surface];
  texture.repeat.set(1 / tile, 1 / tile);
  detailCache.set(surface, texture);
  return texture;
}

/** How the ground is drawn: `basic` (Lambert, colour only) or `physical` (PBR with maps). */
export type GroundMaterialTier = 'basic' | 'physical';

const materialCache = new Map<string, Material>();

/**
 * The material of one road surface for a tier, shared by every road mesh. Vertex colours carry the
 * shaded corners (./shade.ts) and are multiplied with the texture. Never dispose it: it is reused.
 */
export function roadMaterial(surface: SurfaceId, tier: GroundMaterialTier): Material {
  const key = `${surface}:${tier}`;
  const cached = materialCache.get(key);
  if (cached) return cached;
  const textures = roadTextures(surface);
  const material =
    tier === 'basic'
      ? new MeshLambertMaterial({ map: textures.albedo, vertexColors: true })
      : new MeshStandardMaterial({
          map: textures.albedo,
          roughnessMap: textures.roughness,
          roughness: 1,
          metalness: 0,
          normalMap: detailNormal(surface),
          normalScale: new Vector2(DETAIL_NORMAL_SCALE[surface], DETAIL_NORMAL_SCALE[surface]),
          vertexColors: true,
        });
  material.name = `road-${surface}-${tier}`;
  materialCache.set(key, material);
  return material;
}

/** The materials of every surface, in `SURFACE_IDS` order (a road mesh's material groups). */
export function roadMaterials(tier: GroundMaterialTier): Material[] {
  return SURFACE_IDS.map((surface) => roadMaterial(surface, tier));
}
