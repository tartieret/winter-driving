/**
 * Development view of the scene, behind the `?scene` URL flag (src/main.ts): the tiny example
 * scenario's road and terrain, and the sedan driving along the road from the scenario's start
 * from a synthetic 60 Hz snapshot stream (./devStream, no physics), drawn through the snapshot
 * buffer and the cameras, as the app will draw the worker's snapshots.
 *
 * Keys: C cycles the camera (driver, chase, top-down), [ and ] narrow and widen the field of view.
 * URL parameters: `quality=low|medium|high` picks a preset, `camera=driver|chase|topDown` the
 * first camera, `station=120` where along the road the drive starts, `scenario=highway` the
 * mountain highway (#44) instead of the tiny example. The app shell replaces this view.
 *
 * Frame cost: `#app` carries `data-frame-ms` (mean main-thread time of the frame callback, ms) and
 * `data-fps` (frames per second), over the last `FRAME_WINDOW` frames, for the Playwright check
 * that records them (tests/e2e/highway.spec.ts).
 */
import { tinyScenario } from '../scenarios/examples/tiny';
import { mountainHighway } from '../scenarios/highway';
import { buildRoadGeometry } from '../scenarios/geometry';
import { PROTOCOL_VERSION, type SnapshotMessage } from '../worker/protocol';
import { encodeVehicleState } from '../worker/stateCodec';
import {
  CAMERA_LABELS,
  CameraRig,
  DEFAULT_CAMERA_MODE,
  nextCameraMode,
  parseCameraMode,
} from './cameras';
import { roadDriveState } from './devStream';
import { SnapshotBuffer, SNAPSHOT_INTERVAL_S } from './interpolation';
import { DEFAULT_QUALITY_PRESET, parseQualityPreset, renderSettingsFor } from './quality';
import {
  applyRendererSettings,
  applySceneSettings,
  createRenderer,
  createWinterScene,
  focusSunOn,
} from './scene';
import { createScenarioWorld } from './roadMesh';
import { GENERIC_SEDAN_DIMENSIONS, SedanModel } from './sedan';

/** Field of view change per key press, degrees. */
const FOV_STEP_DEG = 5;

/** Frames the frame-cost figures average over. */
const FRAME_WINDOW = 120;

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
  const scenario = params.get('scenario') === 'highway' ? mountainHighway : tinyScenario;
  host.dataset['scenario'] = scenario.id;
  const world = createScenarioWorld(scenario);
  winter.scene.add(world.group);
  // The placeholder ground stays as a far snowfield, just under the lowest terrain.
  winter.ground.position.y = world.minY - 0.5;

  // The synthetic car drives the start road from the scenario's start (or `station`), at the
  // start's offset, along the road's heading, grade and bank.
  const start = scenario.start;
  const startRoad = scenario.roads.find((road) => road.id === start.road);
  if (!startRoad) throw new Error(`no road "${start.road}"`);
  const road = buildRoadGeometry(startRoad);
  const stationParam = Number(params.get('station') ?? Number.NaN);
  const startStation = Math.min(
    Math.max(Number.isFinite(stationParam) ? stationParam : start.station, 0),
    road.length,
  );

  const car = new SedanModel(dims);
  winter.scene.add(car.root, car.contactShadow);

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
    const state = roadDriveState(step / 1000, step, dims, road, startStation, start.offset);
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
  const costs: number[] = [];
  const intervals: number[] = [];
  const record = (list: number[], value: number): number => {
    list.push(value);
    if (list.length > FRAME_WINDOW) list.shift();
    return list.reduce((a, b) => a + b, 0) / list.length;
  };
  const frame = (timeMs: number): void => {
    const began = performance.now();
    const nowS = timeMs / 1000;
    if (lastS !== undefined) {
      const interval = record(intervals, nowS - lastS);
      host.dataset['fps'] = (1 / interval).toFixed(1);
    }
    const dtS = lastS === undefined ? 0 : nowS - lastS;
    lastS = nowS;
    const state = buffer.sample(nowS);
    if (state) {
      car.applyVehicleState(state);
      focusSunOn(winter, state.position);
      rig.update(state, dtS);
      renderer.render(winter.scene, winter.camera);
      host.dataset['scene'] = 'ready';
      host.dataset['frameMs'] = record(costs, performance.now() - began).toFixed(2);
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}
