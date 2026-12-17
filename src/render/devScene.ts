/**
 * Development view of the scene, behind the `?scene` URL flag (src/main.ts): the sedan at rest on
 * the snow, wheels steering and turning, and a slowly orbiting camera. `?quality=low|medium|high`
 * picks a preset. The app shell replaces this view.
 */
import type { PerWheel } from '../physics/types';
import { DEFAULT_QUALITY_PRESET, parseQualityPreset, renderSettingsFor } from './quality';
import {
  applyRendererSettings,
  applySceneSettings,
  createRenderer,
  createWinterScene,
} from './scene';
import { GENERIC_SEDAN_DIMENSIONS, SedanModel, type SedanPose } from './sedan';

/** Camera orbit radius and height, m, and angular speed, rad/s. */
const ORBIT_RADIUS = 7.5;
const ORBIT_HEIGHT = 2.4;
const ORBIT_RATE = 0.15;

export function startDevScene(host: HTMLElement, search: string): void {
  const params = new URLSearchParams(search);
  const preset = parseQualityPreset(params.get('quality')) ?? DEFAULT_QUALITY_PRESET;

  const view = document.createElement('div');
  view.className = 'scene-view';
  const canvas = document.createElement('canvas');
  canvas.setAttribute('aria-label', 'Winter scene with a sedan on snow');
  view.append(canvas);
  host.replaceChildren(view);
  document.body.classList.add('scene-mode');

  let renderer;
  try {
    renderer = createRenderer(canvas);
  } catch {
    const message = document.createElement('p');
    message.className = 'scene-message';
    message.textContent =
      'This browser could not start WebGL, which the simulator needs. Try another browser, or turn on hardware acceleration.';
    view.replaceChildren(message);
    host.dataset['scene'] = 'no-webgl';
    return;
  }

  const winter = createWinterScene();
  const car = new SedanModel(GENERIC_SEDAN_DIMENSIONS);
  winter.scene.add(car.root, car.contactShadow);

  const settings = renderSettingsFor(preset, window.devicePixelRatio);
  applySceneSettings(winter, settings);
  applyRendererSettings(renderer, settings);
  car.setContactShadow(settings.contactShadow);

  const resize = (): void => {
    const width = view.clientWidth || window.innerWidth;
    const height = view.clientHeight || window.innerHeight;
    renderer.setSize(width, height, false);
    winter.camera.aspect = width / height;
    winter.camera.updateProjectionMatrix();
  };
  window.addEventListener('resize', resize);
  resize();

  const restCompression = [
    GENERIC_SEDAN_DIMENSIONS.staticCompressionFront,
    GENERIC_SEDAN_DIMENSIONS.staticCompressionFront,
    GENERIC_SEDAN_DIMENSIONS.staticCompressionRear,
    GENERIC_SEDAN_DIMENSIONS.staticCompressionRear,
  ] as const;

  const frame = (timeMs: number): void => {
    const t = timeMs / 1000;
    const steerAngle = 0.35 * Math.sin(t * 0.8);
    const spinAngle = (t * 2) % (2 * Math.PI);
    const pose: SedanPose = {
      position: { x: 0, y: GENERIC_SEDAN_DIMENSIONS.cgHeight, z: 0 },
      orientation: { x: 0, y: 0, z: 0, w: 1 },
      wheels: restCompression.map((suspensionCompression, i) => ({
        steerAngle: i < 2 ? steerAngle : 0,
        spinAngle,
        suspensionCompression,
      })) as unknown as PerWheel<SedanPose['wheels'][0]>,
    };
    car.applyVehicleState(pose);

    const angle = t * ORBIT_RATE + 0.8;
    winter.camera.position.set(
      ORBIT_RADIUS * Math.sin(angle),
      ORBIT_HEIGHT,
      ORBIT_RADIUS * Math.cos(angle),
    );
    winter.camera.lookAt(0, 0.6, 0);

    renderer.render(winter.scene, winter.camera);
    host.dataset['scene'] = 'ready';
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}
