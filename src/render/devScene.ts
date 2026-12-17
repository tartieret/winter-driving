/**
 * Development view of the scene, behind the `?scene` URL flag (src/main.ts): the sedan driving a
 * circle on the snow from a synthetic 60 Hz snapshot stream (./devStream, no physics), drawn
 * through the snapshot buffer and the cameras, as the app will draw the worker's snapshots.
 *
 * Keys: C cycles the camera (driver, chase, top-down), [ and ] narrow and widen the field of view.
 * URL parameters: `quality=low|medium|high` picks a preset, `camera=driver|chase|topDown` the
 * first camera. The app shell replaces this view.
 */
import { CylinderGeometry, InstancedMesh, MeshLambertMaterial, Object3D } from 'three';
import { PROTOCOL_VERSION, type SnapshotMessage } from '../worker/protocol';
import { encodeVehicleState } from '../worker/stateCodec';
import {
  CAMERA_LABELS,
  CameraRig,
  DEFAULT_CAMERA_MODE,
  nextCameraMode,
  parseCameraMode,
} from './cameras';
import { DEV_CIRCLE_RADIUS, circleDriveState } from './devStream';
import { SnapshotBuffer, SNAPSHOT_INTERVAL_S } from './interpolation';
import { DEFAULT_QUALITY_PRESET, parseQualityPreset, renderSettingsFor } from './quality';
import {
  applyRendererSettings,
  applySceneSettings,
  createRenderer,
  createWinterScene,
  focusSunOn,
  type WinterScene,
} from './scene';
import { GENERIC_SEDAN_DIMENSIONS, SedanModel } from './sedan';

/** Field of view change per key press, degrees. */
const FOV_STEP_DEG = 5;

/** Marker posts along both edges of the circle, so the motion reads on plain snow. */
function addCircleMarkers(winter: WinterScene): void {
  const perRing = 36;
  const radii = [DEV_CIRCLE_RADIUS - 4, DEV_CIRCLE_RADIUS + 4];
  const height = 1;
  const posts = new InstancedMesh(
    new CylinderGeometry(0.06, 0.06, height, 6),
    new MeshLambertMaterial({ color: 0x3b4650 }),
    perRing * radii.length,
  );
  const dummy = new Object3D();
  let index = 0;
  for (const radius of radii) {
    for (let i = 0; i < perRing; i++) {
      const angle = (i / perRing) * 2 * Math.PI;
      dummy.position.set(radius * Math.cos(angle), height / 2, radius * Math.sin(angle));
      dummy.updateMatrix();
      posts.setMatrixAt(index++, dummy.matrix);
    }
  }
  posts.castShadow = true;
  posts.name = 'dev-markers';
  winter.scene.add(posts);
}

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
  const dims = GENERIC_SEDAN_DIMENSIONS;
  const car = new SedanModel(dims);
  winter.scene.add(car.root, car.contactShadow);
  addCircleMarkers(winter);

  const settings = renderSettingsFor(preset, window.devicePixelRatio);
  applySceneSettings(winter, settings);
  applyRendererSettings(renderer, settings);
  car.setContactShadow(settings.contactShadow);

  const rig = new CameraRig(
    winter.camera,
    dims,
    parseCameraMode(params.get('camera')) ?? DEFAULT_CAMERA_MODE,
  );

  const label = document.createElement('p');
  label.className = 'scene-label';
  view.append(label);
  const showCamera = (): void => {
    host.dataset['camera'] = rig.mode;
    label.textContent = `${CAMERA_LABELS[rig.mode]} camera, field of view ${rig.fov}°. C: change camera, [ and ]: field of view.`;
  };
  showCamera();

  window.addEventListener('keydown', (event) => {
    if (event.key === 'c' || event.key === 'C') rig.setMode(nextCameraMode(rig.mode));
    else if (event.key === '[') rig.setFov(rig.fov - FOV_STEP_DEG);
    else if (event.key === ']') rig.setFov(rig.fov + FOV_STEP_DEG);
    else return;
    showCamera();
  });

  const resize = (): void => {
    const width = view.clientWidth || window.innerWidth;
    const height = view.clientHeight || window.innerHeight;
    renderer.setSize(width, height, false);
    winter.camera.aspect = width / height;
    winter.camera.updateProjectionMatrix();
  };
  window.addEventListener('resize', resize);
  resize();

  // The synthetic "worker": a snapshot about every 1/60 s, its time on a 1 ms step grid like the
  // physics worker's, sent as an encoded snapshot message.
  const runId = 1;
  const buffer = new SnapshotBuffer();
  buffer.startRun(runId);
  const startMs = performance.now();
  const post = (): void => {
    const step = Math.floor(performance.now() - startMs);
    const state = circleDriveState(step / 1000, step, dims);
    const message: SnapshotMessage = {
      type: 'snapshot',
      v: PROTOCOL_VERSION,
      runId,
      time: state.time,
      step,
      state: encodeVehicleState(state),
    };
    buffer.pushMessage(message, performance.now() / 1000);
  };
  post();
  window.setInterval(post, SNAPSHOT_INTERVAL_S * 1000);

  let lastS: number | undefined;
  const frame = (timeMs: number): void => {
    const nowS = timeMs / 1000;
    const dtS = lastS === undefined ? 0 : nowS - lastS;
    lastS = nowS;
    const state = buffer.sample(nowS);
    if (state) {
      car.applyVehicleState(state);
      focusSunOn(winter, state.position);
      rig.update(state, dtS);
      renderer.render(winter.scene, winter.camera);
      host.dataset['scene'] = 'ready';
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}
