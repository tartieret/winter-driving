/**
 * The winter scene (docs/spec.md, section 9; #108): a clear winter sky with a low sun (./sky.ts),
 * fog of the horizon's colour, snow-capped mountains beyond it (./mountains.ts), sky and sun
 * lights, and a snow-covered ground plane under the scenario's terrain. The renderer maps the scene's light to the screen with a filmic tone curve,
 * so sunlit snow is bright without clipping to flat white.
 */
import {
  ACESFilmicToneMapping,
  Color,
  DirectionalLight,
  Fog,
  HemisphereLight,
  Mesh,
  MeshLambertMaterial,
  PCFShadowMap,
  PerspectiveCamera,
  PlaneGeometry,
  SRGBColorSpace,
  Scene,
  Vector3,
  WebGLRenderer,
  type Texture,
  type Vector3Like,
} from 'three';
import type { RenderSettings } from './quality';
import { createMountains } from './mountains';
import { acesFilmic, createSky, createSkyEnvironment, type Sky } from './sky';

/** Scene colours (look and feel: docs/owner-review.md). */
export const SCENE_COLOURS = {
  /** Light from the sky: pale blue, so snow out of the sun turns cool. */
  hemisphereSky: 0xcfe0f2,
  /** Light bounced off the snow. */
  hemisphereGround: 0xdfe3e8,
  /** A low winter sun, a little warm. */
  sun: 0xfff0dc,
  snow: 0xeef2f6,
} as const;

/**
 * Light intensities (three.js units: the directional light in lux-like units, the others
 * dimensionless). The sky light is lower when the sky's environment map also lights the ground.
 */
export const LIGHT_INTENSITY = {
  sun: 6,
  hemisphere: 1.6,
  hemisphereWithEnvironment: 0.6,
  environment: 0.45,
  /** The sky light on the distant mountains' shaded faces (./mountains.ts). */
  mountainSky: 0.5,
} as const;

/** Exposure of the tone mapping: sunlit snow sits just under white. */
export const EXPOSURE = 0.8;

/**
 * Direction towards the sun (unit): about 21 degrees above the horizon, as a December sun stands
 * near noon in southern BC (latitude 49 to 50 degrees: 90 - 49.5 - 23.4), from the front left of
 * the scenario frame.
 */
export const SUN_DIRECTION: Readonly<Vector3Like> = (() => {
  const elevation = (21 * Math.PI) / 180;
  const azimuth = (-125 * Math.PI) / 180;
  return {
    x: Math.cos(elevation) * Math.cos(azimuth),
    y: Math.sin(elevation),
    z: Math.cos(elevation) * Math.sin(azimuth),
  };
})();

/** Distance from the focus point to the directional light, m (inside the shadow camera's range). */
const SUN_DISTANCE = 80;

/** Side of the square placeholder ground, m. Larger than the longest draw distance. */
export const GROUND_SIZE = 4000;

/** Half-size of the area around the focus point where the sun casts shadows, m. */
export const SHADOW_HALF_EXTENT = 12;

export interface WinterScene {
  scene: Scene;
  camera: PerspectiveCamera;
  sun: DirectionalLight;
  hemisphere: HemisphereLight;
  ground: Mesh;
  sky: Sky;
  /** Distant mountain ranges around the horizon (./mountains.ts), drawn like the sky. */
  mountains: Mesh;
  /** The sky's environment map, built the first time a preset asks for it (needs WebGL). */
  environment: Texture | null;
}

/** Builds the scene graph. Needs no WebGL, so it also runs in Vitest. */
export function createWinterScene(): WinterScene {
  const scene = new Scene();
  const sky = createSky(SUN_DIRECTION);
  scene.add(sky.mesh);
  scene.background = new Color().copy(sky.horizon);
  scene.fog = new Fog(new Color().copy(sky.horizon), 90, 600);

  const camera = new PerspectiveCamera(60, 16 / 9, 0.1, 600);

  const mountains = createMountains({
    sunDirection: SUN_DIRECTION,
    sunColour: SCENE_COLOURS.sun,
    sunIntensity: LIGHT_INTENSITY.sun,
    skyColour: SCENE_COLOURS.hemisphereSky,
    skyIntensity: LIGHT_INTENSITY.mountainSky,
    horizon: sky.horizon,
  });
  scene.add(mountains);

  const hemisphere = new HemisphereLight(
    SCENE_COLOURS.hemisphereSky,
    SCENE_COLOURS.hemisphereGround,
    LIGHT_INTENSITY.hemisphere,
  );
  scene.add(hemisphere);

  const sun = new DirectionalLight(SCENE_COLOURS.sun, LIGHT_INTENSITY.sun);
  const shadowCamera = sun.shadow.camera;
  shadowCamera.left = -SHADOW_HALF_EXTENT;
  shadowCamera.right = SHADOW_HALF_EXTENT;
  shadowCamera.top = SHADOW_HALF_EXTENT;
  shadowCamera.bottom = -SHADOW_HALF_EXTENT;
  shadowCamera.near = 1;
  shadowCamera.far = 2 * SUN_DISTANCE;
  sun.shadow.bias = -0.0004;
  // The low sun meets the ground at a grazing angle: offset along the normal against acne.
  sun.shadow.normalBias = 0.02;
  scene.add(sun, sun.target);

  const ground = new Mesh(
    new PlaneGeometry(GROUND_SIZE, GROUND_SIZE).rotateX(-Math.PI / 2),
    new MeshLambertMaterial({ color: SCENE_COLOURS.snow }),
  );
  ground.name = 'ground';
  ground.receiveShadow = true;
  scene.add(ground);

  const winter: WinterScene = {
    scene,
    camera,
    sun,
    hemisphere,
    ground,
    sky,
    mountains,
    environment: null,
  };
  focusSunOn(winter, { x: 0, y: 0, z: 0 });
  return winter;
}

/** Axes of the sun's view (across and up in its shadow map), perpendicular to its direction. */
const SUN_AXES = (() => {
  const towards = new Vector3(SUN_DIRECTION.x, SUN_DIRECTION.y, SUN_DIRECTION.z).normalize();
  const across = new Vector3(0, 1, 0).cross(towards).normalize();
  const up = towards.clone().cross(across).normalize();
  return { towards, across, up };
})();

/**
 * The point the shadow map centres on for a point of interest: the point moved, across the sun's
 * view, onto the shadow map's texel grid (at most half a texel), so shadow edges do not crawl as
 * the car moves. `texel` is the size of one shadow map texel, m.
 */
export function snapToShadowTexels(point: Vector3Like, texel: number): Vector3 {
  const p = new Vector3(point.x, point.y, point.z);
  const { towards, across, up } = SUN_AXES;
  const a = Math.round(p.dot(across) / texel) * texel;
  const b = Math.round(p.dot(up) / texel) * texel;
  const c = p.dot(towards);
  return across.clone().multiplyScalar(a).addScaledVector(up, b).addScaledVector(towards, c);
}

/** Moves the sun and its shadow area with the point of interest (the car), keeping its direction. */
export function focusSunOn(winter: WinterScene, point: Vector3Like): void {
  const texel = (2 * SHADOW_HALF_EXTENT) / winter.sun.shadow.mapSize.x;
  const centre = snapToShadowTexels(point, texel);
  winter.sun.target.position.copy(centre);
  winter.sun.position.copy(centre).addScaledVector(SUN_AXES.towards, SUN_DISTANCE);
}

/**
 * Applies the scene side of a quality preset: fog, far plane, the sun's shadows, the clouds, the
 * distant mountains, and the sky's environment light. The environment map needs `renderer`; without one (tests) it stays off.
 */
export function applySceneSettings(
  winter: WinterScene,
  settings: RenderSettings,
  renderer?: WebGLRenderer,
): void {
  const fog = winter.scene.fog;
  if (fog instanceof Fog) {
    fog.near = settings.fogNear;
    fog.far = settings.fogFar;
  }
  winter.camera.far = settings.cameraFar;
  winter.camera.updateProjectionMatrix();
  winter.sun.castShadow = settings.shadows;
  winter.sky.setClouds(settings.skyClouds);
  winter.mountains.visible = settings.distantMountains;
  winter.sun.shadow.radius = settings.shadowSoftness;
  if (settings.environmentLighting && renderer && !winter.environment)
    winter.environment = createSkyEnvironment(renderer, SUN_DIRECTION);
  const lit = settings.environmentLighting && winter.environment !== null;
  winter.scene.environment = lit ? winter.environment : null;
  winter.scene.environmentIntensity = LIGHT_INTENSITY.environment;
  winter.hemisphere.intensity = lit
    ? LIGHT_INTENSITY.hemisphereWithEnvironment
    : LIGHT_INTENSITY.hemisphere;
  if (winter.sun.shadow.mapSize.x !== settings.shadowMapSize) {
    winter.sun.shadow.mapSize.set(settings.shadowMapSize, settings.shadowMapSize);
    // A new size takes effect when the shadow map is reallocated.
    winter.sun.shadow.map?.dispose();
    winter.sun.shadow.map = null;
  }
}

/**
 * Sets the fog's and the background's colour so that whatever the fog swallows at its far end
 * shows exactly the colour of the sky at the horizon, with no pale band between them.
 *
 * three.js mixes the fog in after the tone curve when it draws straight to the screen (medium and
 * low), but the sky's shader puts its horizon colour through the curve: the fog must then be the
 * horizon as the curve leaves it. Drawn into the post-processing buffer (high), nothing is tone
 * mapped until the output pass, which maps the fog and the sky alike: the fog is the horizon
 * itself. The distant mountains fade to the horizon in their own shader, through the curve, so
 * they match the sky either way.
 */
export function setFogForOutput(winter: WinterScene, toneMappedLater: boolean, exposure: number) {
  const colour = toneMappedLater
    ? new Color().copy(winter.sky.horizon)
    : acesFilmic(winter.sky.horizon, exposure);
  if (winter.scene.fog) winter.scene.fog.color.copy(colour);
  if (winter.scene.background instanceof Color) winter.scene.background.copy(colour);
}

/** Creates the WebGL renderer (W2). Throws when the browser cannot create a WebGL context. */
export function createRenderer(canvas: HTMLCanvasElement): WebGLRenderer {
  const renderer = new WebGLRenderer({
    canvas,
    antialias: true,
    powerPreference: 'high-performance',
  });
  // PCF with a radius (sun.shadow.radius) is three's soft shadow filter.
  renderer.shadowMap.type = PCFShadowMap;
  renderer.outputColorSpace = SRGBColorSpace;
  // ACES Filmic rolls bright snow off softly instead of clipping it to flat white.
  renderer.toneMapping = ACESFilmicToneMapping;
  renderer.toneMappingExposure = EXPOSURE;
  return renderer;
}

/** Applies the renderer side of a quality preset: pixel ratio and shadows. */
export function applyRendererSettings(renderer: WebGLRenderer, settings: RenderSettings): void {
  renderer.setPixelRatio(settings.pixelRatio);
  renderer.shadowMap.enabled = settings.shadows;
  renderer.shadowMap.needsUpdate = true;
}
