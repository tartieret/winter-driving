/**
 * Terrain materials: the snow beside the roads and the snowbanks (docs/spec.md, section 9
 * guardrail; #108). Visual only: the terrain mesh keeps the collider's positions and triangles
 * (src/render/roadMesh.ts), so the snowbank the driver sees is the one the car hits. Its soft,
 * uneven look comes from smooth normals, a lumpy normal map and colour, not from moving vertices.
 *
 * - Colour per vertex (`terrainColours`): gentle brightness and tint variation over tens of metres,
 *   so the snowfield is not one flat white, and greyer, plowed snow on the bank next to the road.
 * - Maps in world space (`uv` = world x and z in metres): a soft, lumpy normal map and a
 *   roughness map. At the high preset they are finer and carry scattered ice-crystal facets: tiny
 *   glossy texels tilted at random, which catch the sun and glint as the view moves (sparkle from
 *   the lighting model, not a painted effect).
 *
 * The low preset keeps the flat-shaded Lambert snow of the MVP. Look-and-feel values:
 * docs/owner-review.md.
 */
import {
  MeshLambertMaterial,
  MeshStandardMaterial,
  Vector2,
  type DataTexture,
  type Material,
} from 'three';
import type { TerrainMesh } from '../../scenarios/terrain';
import { smoothstep, valueNoise } from '../../scenarios/terrain';
import { greyBytes, normalMapFromHeight, seededRandom, tileableNoise } from './noise';
import type { GroundMaterialTier } from './road';
import { dataTexture, timed } from './textures';

/** Snow colour, sRGB hex (multiplied by the vertex colours). */
export const SNOW_COLOUR = 0xf2f5f8;

/** Plowed snow on the bank next to the road, linear RGB multiplier (greyer, a little warmer). */
export const PLOWED_SNOW = [0.74, 0.72, 0.7] as const;
/** The plowed look is full up to this distance from the paved edge and gone beyond the next, m. */
export const PLOWED_NEAR = 0.8;
export const PLOWED_FAR = 2.6;

/** Ground covered by one repeat of the terrain maps, m. */
export const TERRAIN_TILE = 4;
/** Terrain map side, px: medium, and high (finer, with sparkle). */
const TERRAIN_MAP_SIZE = 256;
const TERRAIN_SPARKLE_MAP_SIZE = 512;
/** Base roughness of loose snow and its variation (+/-). */
const SNOW_ROUGHNESS = 0.82;
const SNOW_ROUGHNESS_VARIATION = 0.1;
/** Share of texels that are ice-crystal facets at the high preset, and their roughness. */
export const SPARKLE_DENSITY = 0.006;
const SPARKLE_ROUGHNESS = 0.06;
/** Largest tilt of a facet from the surface normal, rad. */
const SPARKLE_MAX_TILT = 0.75;

/**
 * Colour multipliers (r, g, b per vertex, linear) for the terrain: `shade` (./shade.ts, one triple
 * per vertex) times the snowfield's variation, mixed towards plowed snow near the road edge.
 */
export function terrainColours(terrain: TerrainMesh, shade: Float32Array): Float32Array {
  const count = terrain.positions.length / 3;
  const colours = new Float32Array(3 * count);
  for (let v = 0; v < count; v++) {
    const x = terrain.positions[3 * v] as number;
    const z = terrain.positions[3 * v + 2] as number;
    // Brightness variation over tens of metres, cooler where darker (n in [0, 1]).
    const n = 0.5 + 0.5 * (0.65 * valueNoise(31, x, z, 26) + 0.35 * valueNoise(37, x, z, 7));
    let r = 1 - 0.07 * n;
    let g = 1 - 0.055 * n;
    let b = 1 - 0.025 * n;
    const d = terrain.edgeDistances[v] as number;
    const plowed =
      (1 - smoothstep(PLOWED_NEAR, PLOWED_FAR, d)) * (0.8 + 0.2 * valueNoise(41, x, z, 1.7));
    r += (PLOWED_SNOW[0] - r) * plowed;
    g += (PLOWED_SNOW[1] - g) * plowed;
    b += (PLOWED_SNOW[2] - b) * plowed;
    colours[3 * v] = r * (shade[3 * v] as number);
    colours[3 * v + 1] = g * (shade[3 * v + 1] as number);
    colours[3 * v + 2] = b * (shade[3 * v + 2] as number);
  }
  return colours;
}

/** The terrain map bytes: a normal map and a roughness map, `size` square, tiling. */
export interface TerrainMapData {
  size: number;
  normal: Uint8Array;
  roughness: Uint8Array;
}

/**
 * The terrain maps, optionally with sparkle facets. Deterministic: the same arguments give the
 * same bytes.
 */
export function buildTerrainMapData(sparkle: boolean): TerrainMapData {
  const size = sparkle ? TERRAIN_SPARKLE_MAP_SIZE : TERRAIN_MAP_SIZE;
  // Lattice cells per tile, the same ground scale at both sizes.
  const height = tileableNoise(size, 211, [
    { cells: 4, weight: 0.5 },
    { cells: 16, weight: 0.3 },
    { cells: 64, weight: 0.2 },
  ]);
  const normal = normalMapFromHeight(height, size, (2.5 * size) / TERRAIN_MAP_SIZE);
  const grain = tileableNoise(size, 223, [
    { cells: 32, weight: 0.5 },
    { cells: 128, weight: 0.5 },
  ]);
  const rough = new Float32Array(size * size);
  for (let k = 0; k < rough.length; k++)
    rough[k] = SNOW_ROUGHNESS + SNOW_ROUGHNESS_VARIATION * (2 * (grain[k] as number) - 1);
  if (sparkle) {
    const random = seededRandom(227);
    for (let k = 0; k < rough.length; k++) {
      if (random() >= SPARKLE_DENSITY) continue;
      const tilt = SPARKLE_MAX_TILT * Math.sqrt(random());
      const azimuth = 2 * Math.PI * random();
      const s = Math.sin(tilt);
      normal[4 * k] = Math.round((s * Math.cos(azimuth) * 0.5 + 0.5) * 255);
      normal[4 * k + 1] = Math.round((s * Math.sin(azimuth) * 0.5 + 0.5) * 255);
      normal[4 * k + 2] = Math.round((Math.cos(tilt) * 0.5 + 0.5) * 255);
      rough[k] = SPARKLE_ROUGHNESS;
    }
  }
  return { size, normal, roughness: greyBytes(rough) };
}

interface TerrainTextures {
  normal: DataTexture;
  roughness: DataTexture;
}

const textureCache = new Map<boolean, TerrainTextures>();

function terrainTextures(sparkle: boolean): TerrainTextures {
  const cached = textureCache.get(sparkle);
  if (cached) return cached;
  const data = timed(() => buildTerrainMapData(sparkle));
  const make = (bytes: Uint8Array): DataTexture => {
    const texture = dataTexture(bytes, data.size, data.size, { colour: false });
    texture.repeat.set(1 / TERRAIN_TILE, 1 / TERRAIN_TILE);
    return texture;
  };
  const textures = { normal: make(data.normal), roughness: make(data.roughness) };
  textureCache.set(sparkle, textures);
  return textures;
}

const materialCache = new Map<string, Material>();

/**
 * The terrain material for a tier, shared by every terrain mesh; `sparkle` (physical tier only)
 * picks the finer maps with ice-crystal facets. Never dispose it: it is reused.
 */
export function terrainMaterial(tier: GroundMaterialTier, sparkle: boolean): Material {
  const key = tier === 'basic' ? 'basic' : `physical:${sparkle}`;
  const cached = materialCache.get(key);
  if (cached) return cached;
  let material: Material;
  if (tier === 'basic') {
    material = new MeshLambertMaterial({
      color: SNOW_COLOUR,
      flatShading: true,
      vertexColors: true,
    });
  } else {
    const textures = terrainTextures(sparkle);
    material = new MeshStandardMaterial({
      color: SNOW_COLOUR,
      roughness: 1,
      roughnessMap: textures.roughness,
      metalness: 0,
      normalMap: textures.normal,
      normalScale: new Vector2(0.9, 0.9),
      vertexColors: true,
    });
  }
  material.name = `terrain-${key}`;
  materialCache.set(key, material);
  return material;
}
