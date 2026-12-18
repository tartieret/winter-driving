/**
 * The conifers' materials (spec 9: one module per object type; #108). Two kinds, each in both
 * material tiers (./tier.ts):
 *
 * - `near`: the branch cards of the near trees (../trees.ts, ../treeSpecies.ts), alpha-tested
 *   against the branch atlas, double-sided, lit with the crown's rounded normals (not flipped on
 *   the back faces, so a card lights the same from both sides).
 * - `impostor`: the far trees, one quad per tree turned toward the camera about the vertical, with
 *   the species' picture from the impostor atlas.
 *
 * Both draw the needles from the colour texture and the snow from the snow texture
 * (./treeTextures.ts): a tree's snow amount (an instance attribute) scales the snow, and the flat
 * cards show it on their upper face only. Near trees and impostors cross-fade by distance with a
 * screen-door dither, so at any pixel exactly one of the two is drawn: the near tree inside
 * `detailDistance`, the impostor beyond it. Alpha test, no blending, so no sorting.
 *
 * The textures are generated once per page, in a worker, and shared (W19, `treeAssets`).
 */

import {
  ClampToEdgeWrapping,
  Color,
  DoubleSide,
  MeshLambertMaterial,
  MeshStandardMaterial,
  Vector2,
  type DataTexture,
  type Material,
  type Object3D,
  type WebGLProgramParametersWithUniforms,
} from 'three';
import type { TreeModel } from '../treeSpecies';
import type { TieredMaterial } from './tier';
import { dataTexture, timed } from './textures';
import {
  BRANCH_ATLAS,
  buildTreeImages,
  IMPOSTOR_ATLAS,
  treeModels,
  type TreeImages,
  type TreeSpeciesId,
} from './treeTextures';

/** Snow on the branches, sRGB. */
export const TREE_SNOW_COLOUR = 0xeef3f7;

/** Width of the near-to-impostor cross-fade, m. */
export const TREE_FADE_BAND = 12;

/** The species models and the textures built from them, once per page. */
interface TreeAssets {
  models: Record<TreeSpeciesId, TreeModel>;
  branchColour: DataTexture;
  branchSnow: DataTexture;
  impostorColour: DataTexture;
  impostorSnow: DataTexture;
}

let assets: TreeAssets | null = null;

/** A texture of the atlas's size, empty (transparent: no tree shows) until `fill`. */
function emptyTexture(size: { width: number; height: number }, colour: boolean): DataTexture {
  return dataTexture(new Uint8Array(4 * size.width * size.height), size.width, size.height, {
    colour,
    wrapS: ClampToEdgeWrapping,
    wrapT: ClampToEdgeWrapping,
  });
}

function fill(texture: DataTexture, bytes: Uint8Array): void {
  texture.image.data = bytes;
  texture.needsUpdate = true;
}

/**
 * The species models and the trees' textures, shared by every scenario. The textures start empty
 * and are painted by a worker (./treeTextures.worker.ts), so the main thread only uploads them;
 * where there is no worker (Vitest), or it fails or does not answer in time
 * (`requestTreeImages`), they are painted here, and the time counts in `textureStats`.
 */
export function treeAssets(): TreeAssets {
  if (assets) return assets;
  const models = treeModels();
  const branchColour = emptyTexture(BRANCH_ATLAS, true);
  const branchSnow = emptyTexture(BRANCH_ATLAS, false);
  const impostorColour = emptyTexture(IMPOSTOR_ATLAS, true);
  const impostorSnow = emptyTexture(IMPOSTOR_ATLAS, false);
  const apply = (images: TreeImages): void => {
    fill(branchColour, images.branches.colour);
    fill(branchSnow, images.branches.snow);
    fill(impostorColour, images.impostors.colour);
    fill(impostorSnow, images.impostors.snow);
  };
  const paintHere = (): TreeImages => timed(() => buildTreeImages(models));
  if (typeof Worker === 'undefined') apply(paintHere());
  else
    requestTreeImages(
      () => new Worker(new URL('./treeTextures.worker.ts', import.meta.url), { type: 'module' }),
      paintHere,
      apply,
    );
  assets = { models, branchColour, branchSnow, impostorColour, impostorSnow };
  return assets;
}

/**
 * How long the worker may take to answer before the textures are painted on the main thread
 * instead, ms. A worker that loads but never answers (a stalled module fetch, a broken extension)
 * would otherwise leave the trees transparent for the whole session. Painting takes well under a
 * second even on a weak laptop, so a few seconds only ever fire when something is wrong.
 */
export const TREE_WORKER_TIMEOUT_MS = 4000;

/** The part of a worker `requestTreeImages` uses (a fake one in the tests). */
export type TreeWorker = Pick<Worker, 'postMessage' | 'terminate' | 'onmessage' | 'onerror'>;

/**
 * Gets the trees' images to `apply`, once: from the worker that `start` makes, or, where there is
 * no worker, it fails, throws or does not answer within `timeoutMs`, from `paintHere` on the main
 * thread. A late answer after the fallback is ignored.
 */
export function requestTreeImages(
  start: () => TreeWorker,
  paintHere: () => TreeImages,
  apply: (images: TreeImages) => void,
  timeoutMs: number = TREE_WORKER_TIMEOUT_MS,
): void {
  let settled = false;
  let worker: TreeWorker | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const settle = (images: TreeImages | null): void => {
    if (settled) return;
    settled = true;
    if (timer !== undefined) clearTimeout(timer);
    worker?.terminate();
    apply(images ?? paintHere());
  };
  try {
    worker = start();
    worker.onmessage = (event: MessageEvent<TreeImages>) => settle(event.data);
    worker.onerror = () => settle(null);
    timer = setTimeout(() => settle(null), timeoutMs);
    worker.postMessage(null);
  } catch {
    settle(null);
  }
}

/** The uniforms every tree material shares: the level-of-detail distance and fade band, m. */
export interface TreeLod {
  value: Vector2;
}

const SHARED_VERTEX = /* glsl */ `
uniform vec2 uTreeLod;
varying float vTreeFade;
varying float vTreeSnow;
varying float vSnowFace;
`;

const SHARED_FRAGMENT = /* glsl */ `
uniform sampler2D uTreeSnowMap;
uniform vec3 uTreeSnowColour;
varying float vTreeFade;
varying float vTreeSnow;
varying float vSnowFace;
`;

/** Needles and snow from the two textures, the mip-level alpha boost and the LOD dither. */
const MAP_FRAGMENT = /* glsl */ `
vec4 treeTex = texture2D( map, vMapUv );
vec4 treeSnowTex = texture2D( uTreeSnowMap, vMapUv );
float treeSnow = treeSnowTex.r * vTreeSnow * max( vSnowFace, gl_FrontFacing ? 1.0 : 0.0 );
float treeSnowMix = smoothstep( 0.2, 0.55, treeSnow );
float treeAlpha = treeTex.a;
// Alpha-tested edges thin out in the smaller mipmaps: raise the alpha with the mip level.
vec2 treeTexel = vMapUv * vec2( textureSize( map, 0 ) );
float treeMip = max( 0.0, 0.5 * log2( max( dot( dFdx( treeTexel ), dFdx( treeTexel ) ), dot( dFdy( treeTexel ), dFdy( treeTexel ) ) ) ) );
// The impostors more so: a far stand reads as a solid silhouette, and the low sun's disc does not
// glint through the gaps between its needles.
treeAlpha *= 1.0 + TREE_ALPHA_PER_MIP * treeMip;
// In the smallest mipmaps the averaged snow would win over the needles and a far tree would turn
// into a pale speck in the fog: fade the snow out with the mip level, so distant trees read as
// dark green-grey shapes that the fog softens (the snow clumps are too small to see there anyway).
treeSnowMix *= 1.0 - smoothstep( TREE_SNOW_MIP_FADE, TREE_SNOW_MIP_GONE, treeMip );
// Screen-door cross-fade: the near tree keeps the pixels under its fade, the impostor the rest.
float treeDither = fract( 52.9829189 * fract( dot( gl_FragCoord.xy, vec2( 0.06711056, 0.00583715 ) ) ) );
#ifdef TREE_IMPOSTOR
	if ( treeDither < 1.0 - vTreeFade ) discard;
#else
	if ( treeDither >= vTreeFade ) discard;
#endif
diffuseColor.rgb *= mix( treeTex.rgb, uTreeSnowColour * treeSnowTex.g, treeSnowMix );
diffuseColor.a *= treeAlpha;
`;

/** The normal as the geometry gives it, on both faces (no flip on the back of a card). */
const NORMAL_FRAGMENT = /* glsl */ `
float faceDirection = gl_FrontFacing ? 1.0 : - 1.0;
vec3 normal = normalize( vNormal );
vec3 nonPerturbedNormal = normal;
`;

/**
 * Needles and snow on a branch scatter light without a sheen: no specular term, so the cards seen
 * edge-on do not catch the sky's reflection (the standard material only; Lambert has none).
 */
const NO_SPECULAR = /* glsl */ `
#include <lights_physical_fragment>
material.specularColor = vec3( 0.0 );
material.specularColorBlended = vec3( 0.0 );
material.specularF90 = 0.0;
`;

/** Near trees: the instance's distance sets the fade; a tree entirely faded out is collapsed. */
const NEAR_BEGIN_VERTEX = /* glsl */ `
#include <begin_vertex>
vec4 treeFoot = modelMatrix * instanceMatrix * vec4( 0.0, 0.0, 0.0, 1.0 );
float treeDistance = length( cameraPosition.xz - treeFoot.xz );
vTreeFade = 1.0 - smoothstep( uTreeLod.x - uTreeLod.y, uTreeLod.x, treeDistance );
vTreeSnow = aTreeSnow;
vSnowFace = aSnowFace;
`;

const COLLAPSE = /* glsl */ `
if ( vTreeFade <= 0.0 ) gl_Position = vec4( 0.0, 0.0, 2.0, 1.0 );
`;

/**
 * Impostors: a quad from x = -0.25 to 0.25 and y = 0 to 1 (tree heights), its foot at the
 * instance's origin, turned toward the camera about the vertical; the instance matrix carries the
 * foot and the scale only. Normals lean outward from the quad's middle, as the near crown's do.
 */
const IMPOSTOR_NORMAL_VERTEX = /* glsl */ `
vec4 treeFoot = modelMatrix * instanceMatrix * vec4( 0.0, 0.0, 0.0, 1.0 );
float treeWidth = length( instanceMatrix[ 0 ].xyz );
float treeHeight = length( instanceMatrix[ 1 ].xyz );
vec2 treeToCamera = cameraPosition.xz - treeFoot.xz;
float treeDistance = length( treeToCamera );
vec2 treeFacing = treeToCamera / max( treeDistance, 1e-3 );
vec3 treeRight = vec3( treeFacing.y, 0.0, - treeFacing.x );
vec3 treeWorld = treeFoot.xyz + treeRight * ( position.x * treeWidth ) + vec3( 0.0, position.y * treeHeight, 0.0 );
vec3 objectNormal = normalize( vec3( treeFacing.x, 0.0, treeFacing.y ) * 0.6 + treeRight * ( position.x * 3.0 ) + vec3( 0.0, 0.55, 0.0 ) );
vTreeFade = smoothstep( uTreeLod.x - uTreeLod.y, uTreeLod.x, treeDistance );
vTreeSnow = aTree.y;
vSnowFace = 1.0;
`;

const IMPOSTOR_DEFAULTNORMAL_VERTEX = /* glsl */ `
vec3 transformedNormal = normalize( mat3( viewMatrix ) * objectNormal );
`;

const IMPOSTOR_PROJECT_VERTEX = /* glsl */ `
vec4 mvPosition = viewMatrix * vec4( treeWorld, 1.0 );
gl_Position = projectionMatrix * mvPosition;
`;

const IMPOSTOR_WORLDPOS_VERTEX = /* glsl */ `
#if defined( USE_ENVMAP ) || defined( DISTANCE ) || defined ( USE_SHADOWMAP ) || defined ( USE_TRANSMISSION ) || NUM_SPOT_LIGHT_COORDS > 0
	vec4 worldPosition = vec4( treeWorld, 1.0 );
#endif
`;

/** Species tile of an impostor: four tiles across the atlas, the tree's top at v = 0. */
const IMPOSTOR_UV_VERTEX = /* glsl */ `
#include <uv_vertex>
vMapUv = vec2( ( aTree.x + clamp( uv.x, 0.004, 0.996 ) ) * 0.25, uv.y );
`;

/**
 * Mip levels over which the snow fades out (from the first to the second; see `MAP_FRAGMENT`).
 * The impostors' tiles are small (128 x 256 texels a tree), so their snow starts fading at about
 * 180 m for a 12 m tree at 1280x800 (more in a larger window); the near trees' branch cards keep
 * theirs out to the detail distance.
 */
export const TREE_SNOW_MIP = {
  near: [4, 6.5],
  impostor: [2.5, 5],
} as const satisfies Record<'near' | 'impostor', readonly [number, number]>;

/**
 * Alpha boost per mip level (see `MAP_FRAGMENT`): the near cards keep their see-through edges,
 * the impostors fill in, as a far stand of conifers is a solid silhouette.
 */
export const TREE_ALPHA_PER_MIP = { near: 0.25, impostor: 0.6 } as const;

function mipDefines(kind: 'near' | 'impostor'): string {
  const [fade, gone] = TREE_SNOW_MIP[kind];
  return [
    `#define TREE_SNOW_MIP_FADE ${fade.toFixed(2)}`,
    `#define TREE_SNOW_MIP_GONE ${gone.toFixed(2)}`,
    `#define TREE_ALPHA_PER_MIP ${TREE_ALPHA_PER_MIP[kind].toFixed(2)}`,
    '',
  ].join('\n');
}

function patch(
  material: Material,
  kind: 'near' | 'impostor',
  lod: TreeLod,
  snowMap: DataTexture,
): void {
  const snowColour = new Color(TREE_SNOW_COLOUR);
  material.customProgramCacheKey = () => `tree-${kind}`;
  material.onBeforeCompile = (shader: WebGLProgramParametersWithUniforms) => {
    shader.uniforms['uTreeLod'] = lod;
    shader.uniforms['uTreeSnowMap'] = { value: snowMap };
    shader.uniforms['uTreeSnowColour'] = { value: snowColour };
    let vertex = shader.vertexShader.replace(
      '#include <common>',
      `#include <common>${SHARED_VERTEX}`,
    );
    if (kind === 'near') {
      vertex = vertex
        .replace(
          '#include <common>',
          '#include <common>\nattribute float aSnowFace;\nattribute float aTreeSnow;',
        )
        .replace('#include <begin_vertex>', NEAR_BEGIN_VERTEX)
        .replace('#include <project_vertex>', `#include <project_vertex>${COLLAPSE}`);
    } else {
      vertex = vertex
        .replace('#include <common>', '#include <common>\nattribute vec2 aTree;')
        .replace('#include <uv_vertex>', IMPOSTOR_UV_VERTEX)
        .replace('#include <beginnormal_vertex>', IMPOSTOR_NORMAL_VERTEX)
        .replace('#include <defaultnormal_vertex>', IMPOSTOR_DEFAULTNORMAL_VERTEX)
        .replace('#include <project_vertex>', `${IMPOSTOR_PROJECT_VERTEX}${COLLAPSE}`)
        .replace('#include <worldpos_vertex>', IMPOSTOR_WORLDPOS_VERTEX);
    }
    shader.vertexShader = vertex;
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>\n${kind === 'impostor' ? '#define TREE_IMPOSTOR\n' : ''}${mipDefines(kind)}${SHARED_FRAGMENT}`,
      )
      .replace('#include <map_fragment>', MAP_FRAGMENT)
      .replace('#include <normal_fragment_begin>', NORMAL_FRAGMENT)
      .replace('#include <lights_physical_fragment>', NO_SPECULAR);
  };
}

/**
 * Draws `object` (a tree mesh) without writing the canvas's alpha channel. Alpha to coverage
 * writes each fragment's alpha into the samples it covers, and the canvas is composited with its
 * alpha (three.js always asks the browser for one, and clears it to 1), so the soft edge of a
 * branch and the thin far impostors would let the page behind the canvas show through as pale
 * specks. With the alpha masked, the coverage still comes from the alpha and the canvas stays
 * opaque. Three.js's own colour-mask cache is set first, so that it does not undo the mask.
 */
export function keepCanvasOpaque(object: Object3D): void {
  object.onBeforeRender = (renderer) => {
    renderer.state.buffers.color.setMask(true);
    renderer.getContext().colorMask(true, true, true, false);
  };
  object.onAfterRender = (renderer) => {
    renderer.getContext().colorMask(true, true, true, true);
  };
}

/** The trees' materials, sharing one level-of-detail uniform. */
export interface TreeMaterials {
  near: TieredMaterial;
  impostor: TieredMaterial;
  /** `value.x`: distance up to which trees are drawn in full, m; `value.y`: the fade band, m. */
  lod: TreeLod;
}

export function treeMaterials(): TreeMaterials {
  const { branchColour, branchSnow, impostorColour, impostorSnow } = treeAssets();
  const lod: TreeLod = { value: new Vector2(0, TREE_FADE_BAND) };
  const make = (kind: 'near' | 'impostor', map: DataTexture, snow: DataTexture): TieredMaterial => {
    const common = {
      map,
      alphaTest: 0.5,
      // With the canvas's multisampling, the needles' alpha-tested edges are smoothed.
      alphaToCoverage: true,
      side: DoubleSide,
      vertexColors: kind === 'near',
    };
    const basic = new MeshLambertMaterial(common);
    const pbr = new MeshStandardMaterial({
      ...common,
      roughness: 0.95,
      metalness: 0,
      envMapIntensity: 0.55,
    });
    patch(basic, kind, lod, snow);
    patch(pbr, kind, lod, snow);
    return { basic, pbr };
  };
  return {
    near: make('near', branchColour, branchSnow),
    impostor: make('impostor', impostorColour, impostorSnow),
    lod,
  };
}
