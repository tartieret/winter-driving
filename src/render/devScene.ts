/**
 * Development view of the scene, behind the `?scene` URL flag (src/main.ts): the tiny example
 * scenario's road and terrain, and the sedan driving along the road from the scenario's start
 * from a synthetic 60 Hz snapshot stream (./devStream, no physics), drawn through the snapshot
 * buffer and the cameras, as the app will draw the worker's snapshots.
 *
 * Keys: C cycles the camera (driver, chase, top-down), [ and ] narrow and widen the field of view.
 * URL parameters: `quality=low|medium|high` picks a preset, `camera=driver|chase|topDown` the
 * first camera, `station=120` where along the road the drive starts, `scenario=highway` the
 * mountain highway (#44) instead of the tiny example, `orbit=35` a fixed view of the car from
 * outside, that many degrees around from straight ahead of its nose toward its left side (0 looks
 * at the nose, 90 at the left side, 180 at the tail), for screenshots of the car (#158). The app
 * shell replaces this view.
 *
 * Frame cost (./frameStats.ts): a readout at the top of the view, and on `#app` the data attributes
 * `data-fps`, `data-frame-ms` (mean main-thread time of the frame callback, ms), `data-frame-p95-ms`
 * and `data-render-ms` (the frame's draw call's share, ./post.ts), over the last `FRAME_STATS_WINDOW`
 * frames, and `data-texture-ms` (time spent generating the ground textures and the distant mountains, ms), for the Playwright check that records them (tests/e2e/highway.spec.ts).
 * `data-near-trees`: how many trees are drawn in full (./trees.ts) around the camera.
 */
import { Vector3 } from 'three';
import { eulerFromOrientation } from '../physics/frames';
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
import { FrameStats, formatFrameStats, writeFrameStats } from './frameStats';
import { SnapshotBuffer, SNAPSHOT_INTERVAL_S } from './interpolation';
import { DEFAULT_QUALITY_PRESET, parseQualityPreset, renderSettingsFor } from './quality';
import {
  applyRendererSettings,
  applySceneSettings,
  createRenderer,
  createWinterScene,
  focusSunOn,
} from './scene';
import { applyMaterialTier } from './materials/tier';
import { textureStats } from './materials/textures';
import { FrameRenderer } from './post';
import { createScenarioWorld } from './roadMesh';
import { createScenarioTrees } from './trees';
import { GENERIC_SEDAN_DIMENSIONS, SedanModel } from './sedan';

/** Field of view change per key press, degrees. */
const FOV_STEP_DEG = 5;
/** The `orbit` view: distance from the car's centre and camera height above the ground, m. */
const ORBIT_DISTANCE = 6.2;
const ORBIT_HEIGHT = 1.45;
/** Height above the ground the `orbit` view looks at, m. */
const ORBIT_LOOK_HEIGHT = 0.7;
const orbitAngles = { heading: 0, pitch: 0, roll: 0 };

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
  const settings = renderSettingsFor(preset, window.devicePixelRatio);
  const world = createScenarioWorld(scenario, {}, settings);
  const trees = createScenarioTrees(scenario, world.terrain);
  world.group.add(trees.group);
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
  winter.scene.add(car.root, car.contactShadow, car.effects.group);

  trees.setDensity(settings.treeDensity);
  trees.setDetailDistance(settings.treeDetailDistance);
  applySceneSettings(winter, settings, renderer);
  // Time spent generating the ground textures and the mountains so far (#108 budget: about 150 ms at medium).
  host.dataset['textureMs'] = textureStats.generationMs.toFixed(1);
  applyRendererSettings(renderer, settings);
  const frameRenderer = new FrameRenderer(renderer, winter);
  frameRenderer.apply(settings);
  car.setContactShadow(settings.contactShadow);
  car.applyQuality(settings);
  applyMaterialTier(world.group, settings.materialTier);

  const orbitParam = Number(params.get('orbit') ?? Number.NaN);
  const orbitDeg = Number.isFinite(orbitParam) ? orbitParam : undefined;
  const orbitTarget = new Vector3();

  const rig = new CameraRig(
    winter.camera,
    dims,
    parseCameraMode(params.get('camera')) ?? DEFAULT_CAMERA_MODE,
  );

  const label = document.createElement('p');
  label.className = 'scene-label';
  const readout = document.createElement('p');
  readout.className = 'perf-readout';
  view.append(label, readout);
  const showCamera = (): void => {
    host.dataset['camera'] = rig.mode;
    // The `orbit` view replaces the rig's camera: say so, so a screenshot is not read as the
    // driver's (or chase) view.
    label.textContent =
      orbitDeg !== undefined
        ? `Orbit view at ${orbitDeg}° around the car, field of view ${rig.fov}°. Set by the orbit URL parameter.`
        : `${CAMERA_LABELS[rig.mode]} camera, field of view ${rig.fov}°. C: change camera, [ and ]: field of view.`;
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
    frameRenderer.setSize(width, height);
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
  const stats = new FrameStats();
  let frames = 0;
  const frame = (timeMs: number): void => {
    const began = performance.now();
    const nowS = timeMs / 1000;
    const dtS = lastS === undefined ? 0 : nowS - lastS;
    const intervalS = lastS === undefined ? undefined : dtS;
    lastS = nowS;
    const state = buffer.sample(nowS);
    if (state) {
      car.applyVehicleState(state);
      car.effects.update(state);
      focusSunOn(winter, state.position);
      rig.update(state, dtS);
      if (orbitDeg !== undefined) {
        // A fixed view from outside: around the car from its nose toward its left side.
        const { heading } = eulerFromOrientation(state.orientation, orbitAngles);
        const around = heading + (orbitDeg * Math.PI) / 180;
        const ground = state.position.y - dims.cgHeight;
        orbitTarget.set(state.position.x, ground + ORBIT_LOOK_HEIGHT, state.position.z);
        winter.camera.position.set(
          state.position.x - ORBIT_DISTANCE * Math.sin(around),
          ground + ORBIT_HEIGHT,
          state.position.z - ORBIT_DISTANCE * Math.cos(around),
        );
        winter.camera.lookAt(orbitTarget);
      }
      car.setDriverView(rig.mode === 'driver' && orbitDeg === undefined);
      trees.update(winter.camera);
      host.dataset['nearTrees'] = String(trees.nearCount());
      const renderBegan = performance.now();
      frameRenderer.render();
      const ended = performance.now();
      stats.record(intervalS, ended - began, ended - renderBegan);
      host.dataset['scene'] = 'ready';
      const summary = stats.summary();
      // The figures change every frame; a readout refreshed twice a second stays legible.
      if (summary && frames++ % 30 === 0) {
        const draw = {
          calls: renderer.info.render.calls,
          triangles: renderer.info.render.triangles,
        };
        writeFrameStats(host, summary, draw);
        readout.textContent = formatFrameStats(summary, draw);
      }
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}
