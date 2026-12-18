/**
 * The winter scene (docs/spec.md, section 9): overcast sky, distance fog, hemisphere and sun
 * lights, and a snow-covered ground plane. Scenario roads and terrain replace the plane later.
 */
import {
  Color,
  DirectionalLight,
  Fog,
  HemisphereLight,
  Mesh,
  MeshLambertMaterial,
  PCFShadowMap,
  PerspectiveCamera,
  PlaneGeometry,
  Scene,
  WebGLRenderer,
  type Vector3Like,
} from 'three';
import type { RenderSettings } from './quality';

/** Scene colours (look and feel: docs/owner-review.md). */
export const SCENE_COLOURS = {
  sky: 0xc8d3dd,
  hemisphereSky: 0xe4ecf3,
  hemisphereGround: 0x9aa6b0,
  sun: 0xfff3e2,
  snow: 0xeef2f6,
} as const;

/** Side of the square placeholder ground, m. Larger than the longest draw distance. */
export const GROUND_SIZE = 4000;

/** Half-size of the area around the focus point where the sun casts shadows, m. */
export const SHADOW_HALF_EXTENT = 12;

/** Sun direction from the focus point (unnormalised): high, from the front left. */
const SUN_OFFSET = { x: -30, y: 60, z: -20 } as const;

export interface WinterScene {
  scene: Scene;
  camera: PerspectiveCamera;
  sun: DirectionalLight;
  hemisphere: HemisphereLight;
  ground: Mesh;
}

/** Builds the scene graph. Needs no WebGL, so it also runs in Vitest. */
export function createWinterScene(): WinterScene {
  const scene = new Scene();
  scene.background = new Color(SCENE_COLOURS.sky);
  scene.fog = new Fog(SCENE_COLOURS.sky, 90, 600);

  const camera = new PerspectiveCamera(60, 16 / 9, 0.1, 600);

  const hemisphere = new HemisphereLight(
    SCENE_COLOURS.hemisphereSky,
    SCENE_COLOURS.hemisphereGround,
    1.8,
  );
  scene.add(hemisphere);

  const sun = new DirectionalLight(SCENE_COLOURS.sun, 2.2);
  const shadowCamera = sun.shadow.camera;
  shadowCamera.left = -SHADOW_HALF_EXTENT;
  shadowCamera.right = SHADOW_HALF_EXTENT;
  shadowCamera.top = SHADOW_HALF_EXTENT;
  shadowCamera.bottom = -SHADOW_HALF_EXTENT;
  shadowCamera.near = 1;
  shadowCamera.far = 200;
  sun.shadow.bias = -0.0005;
  scene.add(sun, sun.target);

  const ground = new Mesh(
    new PlaneGeometry(GROUND_SIZE, GROUND_SIZE).rotateX(-Math.PI / 2),
    new MeshLambertMaterial({ color: SCENE_COLOURS.snow }),
  );
  ground.name = 'ground';
  ground.receiveShadow = true;
  scene.add(ground);

  const winter = { scene, camera, sun, hemisphere, ground };
  focusSunOn(winter, { x: 0, y: 0, z: 0 });
  return winter;
}

/** Moves the sun and its shadow area with the point of interest (the car), keeping its direction. */
export function focusSunOn(winter: WinterScene, point: Vector3Like): void {
  winter.sun.target.position.set(point.x, point.y, point.z);
  winter.sun.position.set(point.x + SUN_OFFSET.x, point.y + SUN_OFFSET.y, point.z + SUN_OFFSET.z);
}

/** Applies the scene side of a quality preset: fog, far plane and whether the sun casts shadows. */
export function applySceneSettings(winter: WinterScene, settings: RenderSettings): void {
  const fog = winter.scene.fog;
  if (fog instanceof Fog) {
    fog.near = settings.fogNear;
    fog.far = settings.fogFar;
  }
  winter.camera.far = settings.cameraFar;
  winter.camera.updateProjectionMatrix();
  winter.sun.castShadow = settings.shadows;
  if (winter.sun.shadow.mapSize.x !== settings.shadowMapSize) {
    winter.sun.shadow.mapSize.set(settings.shadowMapSize, settings.shadowMapSize);
    // A new size takes effect when the shadow map is reallocated.
    winter.sun.shadow.map?.dispose();
    winter.sun.shadow.map = null;
  }
}

/** Creates the WebGL renderer (W2). Throws when the browser cannot create a WebGL context. */
export function createRenderer(canvas: HTMLCanvasElement): WebGLRenderer {
  const renderer = new WebGLRenderer({
    canvas,
    antialias: true,
    powerPreference: 'high-performance',
  });
  renderer.shadowMap.type = PCFShadowMap;
  return renderer;
}

/** Applies the renderer side of a quality preset: pixel ratio and shadows. */
export function applyRendererSettings(renderer: WebGLRenderer, settings: RenderSettings): void {
  renderer.setPixelRatio(settings.pixelRatio);
  renderer.shadowMap.enabled = settings.shadows;
  renderer.shadowMap.needsUpdate = true;
}
