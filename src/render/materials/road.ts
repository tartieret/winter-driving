/**
 * Road surface materials, one per surface type (docs/spec.md, section 9 guardrail; #108). The
 * surface comes from the scenario data unchanged; only its look is chosen here. Product Rule 1:
 * nothing here touches the physics, a glossy wheel track is drawn, not made slippery.
 *
 * Two textures per surface, both generated in code (W19, no image file):
 * - a road-scale texture (`uv`: across the road and along one marking period) with the colour
 *   and the roughness: two lanes with a dashed yellow centre line and solid white edge lines (the
 *   usual BC two-lane highway marking). On packed snow the markings are partly covered (a thin
 *   film everywhere, brighter patches where traffic wore it thin), the road is a step greyer than
 *   the snowbank beside it so its edges read, and the wheel tracks in each lane are packed darker
 *   and polished smooth by tires (glossier; the grip is the same, Product Rule 1). On dry asphalt
 *   the markings are clear, a little snow lies along the edges, with a faint damp sheen just
 *   inside it that stays out of the wheel paths.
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
  packedSnow: [184, 190, 199],
  wheelTrack: [150, 157, 168],
  white: [236, 236, 230],
  yellow: [222, 176, 40],
} as const;

/**
 * Surface roughness (the material's microfacet roughness, 0 mirror to 1 matte). Polished wheel
 * tracks are the glossy parts that catch the low sun. Paint is as matte as the snow around it (a
 * film of snow and grime), so the sky's reflection at grazing angles does not wash it out.
 */
export const ROAD_ROUGHNESS = {
  packedSnow: 0.72,
  wheelTrack: 0.3,
  paint: 0.78,
  asphalt: 0.86,
  wetAsphalt: 0.32,
  edgeSnow: 0.8,
} as const;

/** How far the damp edge sheen on dry asphalt goes towards wet (0 dry, 1 fully wet). */
export const WET_SHEEN = 0.35;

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

/**
 * How much of the paint shows through packed snow (0 none, 1 all) for a snow-cover noise value
 * `blotch` (about -0.5..0.5, high means thin cover). Every stretch of line keeps `PAINT_FLOOR`,
 * so the centre line and edge lines stay readable as lane cues (owner review R9), with brighter
 * patches where traffic has worn the cover thin. Tested in road.test.ts.
 */
export const PAINT_FLOOR = 0.3;
const PAINT_PATCH_GAIN = 3.4;
const PAINT_MAX = 0.85;
/** How much more of the white edge lines shows than of the centre line on packed snow. */
const EDGE_LINE_BOOST = 0.25;
export function paintVisibility(blotch: number): number {
  return Math.min(Math.max(PAINT_FLOOR + blotch * PAINT_PATCH_GAIN, PAINT_FLOOR), PAINT_MAX);
}

/** Coverage of a painted line of width `width` centred at `centre`, both in metres across. */
function lineCoverage(x: number, centre: number, width: number, pixel: number): number {
  const d = Math.abs(x - centre) - width / 2;
  return Math.min(Math.max(0.5 - d / pixel, 0), 1);
}

/** The road-scale texture bytes of one surface (RGBA each, the roughness in every channel). */
export interface RoadTextureData {
  albedo: Uint8Array;
  roughness: Uint8Array | null;
}

/** The noise fields every road surface shares (built once, reused: generation time, #108). */
interface RoadNoise {
  /** Fine grain, -1..1. */
  grain: Float32Array;
  /** Snow cover over the paint, about -0.5..0.5: high values mean thin cover. */
  blotch: Float32Array;
}
let sharedNoise: RoadNoise | null = null;

/**
 * Noise fields over the road-scale texture, tiling along v (the period) so the pattern repeats
 * seamlessly: a fine grain (about 2 px), and two layers of snow cover over the paint, elongated
 * along the road as traffic smears it.
 */
function roadNoise(): RoadNoise {
  if (sharedNoise) return sharedNoise;
  const width = ROAD_TEXTURE_WIDTH;
  const height = ROAD_TEXTURE_HEIGHT;
  const grain = tileableNoise(width, 7, [{ cells: 64, cellsY: 256, weight: 1 }], height);
  const blotchA = tileableNoise(width, 23, [{ cells: 8, cellsY: 128, weight: 1 }], height);
  const blotchB = tileableNoise(width, 29, [{ cells: 32, cellsY: 256, weight: 1 }], height);
  const blotch = new Float32Array(width * height);
  for (let k = 0; k < blotch.length; k++) {
    grain[k] = 2 * (grain[k] as number) - 1;
    blotch[k] = (2 * (blotchA[k] as number) - 1) * 0.6 + (2 * (blotchB[k] as number) - 1) * 0.4;
  }
  sharedNoise = { grain, blotch };
  return sharedNoise;
}

/**
 * The road-scale textures of one road surface for a reference 7 m two-lane road: u runs from the
 * right edge (0) to the left edge (1), v along one `MARKING_PERIOD`. Plain bytes, so it builds
 * without a DOM, and the same bytes on every call. The roughness bytes are left out (null) when
 * `withRoughness` is false: the basic tier never reads them.
 */
export function buildRoadTextureData(
  surface: SurfaceId,
  roadWidth = 7,
  withRoughness = true,
): RoadTextureData {
  const width = ROAD_TEXTURE_WIDTH;
  const height = ROAD_TEXTURE_HEIGHT;
  const albedo = new Uint8Array(4 * width * height);
  const roughness = withRoughness ? new Uint8Array(4 * width * height) : null;
  const snowy = surface === 'packedSnow';
  const base: Rgb = snowy ? ROAD_COLOURS.packedSnow : ROAD_COLOURS.asphalt;
  const pixelAcross = roadWidth / width;
  const half = roadWidth / 2;
  // Profiles across the road, per texture column (they do not change along it).
  // Wheel tracks: two per lane (lane centres at +/- half a lane), 1.8 m apart; they never overlap.
  const tracks = [half / 2 - 0.9, half / 2 + 0.9, -half / 2 - 0.9, -half / 2 + 0.9];
  const track = new Float64Array(width);
  // Dry road: a faint damp sheen from melt just inside the drifted snow, gone by 0.75 m from the
  // edge so the wheel paths look as dry as the surface the physics models (drill 1 compares dry
  // with snow), then a little drifted snow within 0.4 m of the edge.
  const wet = new Float64Array(width);
  const drift = new Float64Array(width);
  // Paint: edge lines 0.3 m inside each edge, a dashed centre line.
  const edgeLines = new Float64Array(width);
  const centreLine = new Float64Array(width);
  for (let i = 0; i < width; i++) {
    const across = ((i + 0.5) / width) * roadWidth - half; // m, + left
    for (const centre of tracks) {
      const t = Math.max(0, 1 - Math.abs(across - centre) / 0.38);
      track[i] = Math.max(track[i] as number, t * t);
    }
    const edgeDistance = half - Math.abs(across);
    wet[i] = 1 - smoothstep(0.45, 0.75, edgeDistance);
    drift[i] = Math.max(0, 1 - edgeDistance / 0.4);
    edgeLines[i] = Math.min(
      lineCoverage(across, half - 0.3, LINE_WIDTH, pixelAcross) +
        lineCoverage(across, -(half - 0.3), LINE_WIDTH, pixelAcross),
      1,
    );
    centreLine[i] = lineCoverage(across, 0, LINE_WIDTH, pixelAcross);
  }
  const noise = roadNoise();
  const grainAmount = snowy ? 0.025 : 0.06;
  const colour = new Float64Array(3);
  for (let j = 0; j < height; j++) {
    const along = ((j + 0.5) / height) * MARKING_PERIOD;
    const dash = along % (MARKING_PERIOD / 2) < DASH_LENGTH ? 1 : 0;
    for (let i = 0; i < width; i++) {
      const k = j * width + i;
      const grain = (noise.grain[k] as number) * grainAmount;
      colour[0] = base[0] * (1 + grain);
      colour[1] = base[1] * (1 + grain);
      colour[2] = base[2] * (1 + grain);
      let rough: number = snowy ? ROAD_ROUGHNESS.packedSnow : ROAD_ROUGHNESS.asphalt;
      rough += grain * 2;
      const blotch = noise.blotch[k] as number;
      if (snowy) {
        // Wheel tracks, packed darker and polished by tires (drawn only: the grip is the same).
        const t = track[i] as number;
        if (t > 0) {
          mixInto(colour, ROAD_COLOURS.wheelTrack, t * (0.55 + 0.25 * blotch));
          rough = lerp(rough, ROAD_ROUGHNESS.wheelTrack, Math.min(1, t * 1.3));
        }
      } else {
        const w = (wet[i] as number) * (WET_SHEEN + 0.1 * blotch);
        if (w > 0) {
          mixInto(colour, ROAD_COLOURS.wetAsphalt, w);
          rough = lerp(rough, ROAD_ROUGHNESS.wetAsphalt, w);
        }
        const d = Math.min((drift[i] as number) * (0.6 + 0.4 * blotch), 1);
        if (d > 0) {
          mixInto(colour, ROAD_COLOURS.packedSnow, d);
          rough = lerp(rough, ROAD_ROUGHNESS.edgeSnow, d);
        }
      }
      const edge = edgeLines[i] as number;
      const centre = dash * (centreLine[i] as number);
      if (edge > 0 || centre > 0) {
        // On snow the paint shows through only partly.
        const visible = snowy ? paintVisibility(blotch) : 0.95;
        // White on grey snow has little contrast: the edge lines show a step more than the
        // yellow centre line (and they sit outside the wheel tracks, where the plow scrapes).
        const edgeVisible = snowy ? Math.min(visible + EDGE_LINE_BOOST, PAINT_MAX) : visible;
        mixInto(colour, ROAD_COLOURS.white, edge * edgeVisible);
        mixInto(colour, ROAD_COLOURS.yellow, centre * visible);
        rough = lerp(rough, ROAD_ROUGHNESS.paint, Math.min(edge + centre, 1) * edgeVisible);
      }
      const p = 4 * k;
      albedo[p] = Math.round(Math.min(Math.max(colour[0] as number, 0), 255));
      albedo[p + 1] = Math.round(Math.min(Math.max(colour[1] as number, 0), 255));
      albedo[p + 2] = Math.round(Math.min(Math.max(colour[2] as number, 0), 255));
      albedo[p + 3] = 255;
      if (roughness) {
        const r = Math.round(Math.min(Math.max(rough, 0.05), 1) * 255);
        roughness[p] = r;
        roughness[p + 1] = r;
        roughness[p + 2] = r;
        roughness[p + 3] = 255;
      }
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
  /** Built the first time the physical tier asks for it. */
  roughness: DataTexture | null;
}

const textureCache = new Map<SurfaceId, RoadTextures>();
const detailCache = new Map<SurfaceId, DataTexture>();

/**
 * The road-scale textures of one surface, built once and shared. The roughness map is built only
 * for the physical tier; if the basic tier came first, the colour texture it uses is kept (the
 * bytes are the same) and only the roughness is added.
 */
function roadTextures(surface: SurfaceId, withRoughness: boolean): RoadTextures {
  const cached = textureCache.get(surface);
  if (cached && (cached.roughness || !withRoughness)) return cached;
  const data = timed(() => buildRoadTextureData(surface, 7, withRoughness));
  const across = { wrapS: ClampToEdgeWrapping, wrapT: RepeatWrapping } as const;
  const w = ROAD_TEXTURE_WIDTH;
  const h = ROAD_TEXTURE_HEIGHT;
  const textures: RoadTextures = {
    albedo: cached?.albedo ?? dataTexture(data.albedo, w, h, { colour: true, ...across }),
    roughness: data.roughness
      ? dataTexture(data.roughness, w, h, { colour: false, ...across })
      : null,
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
  const textures = roadTextures(surface, tier === 'physical');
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
