/**
 * Development view of the replay viewer, behind the `?replay` URL flag (src/main.ts; issue #49):
 * the replay viewer (src/ui/replayViewer.ts) over the tiny example scenario, playing a synthetic
 * 90 s recording of the sedan driving its road (./devStream, no physics), with weaving inputs,
 * aid activity and a few markers so every row of the telemetry strip has something to draw.
 *
 * It exists for the Playwright check that scrubbing a 90 s replay stays above 30 fps
 * (tests/e2e/replay.spec.ts): the drills are shorter than 90 s, and driving one for 90 s in a test
 * would take minutes. Not a model of anything: a drill's replay always plays the recorded physics.
 *
 * URL parameters: `seconds=90` the length of the recording; `render=off` skips the WebGL draw
 * (everything else of the frame still runs: the replay clock, the frame blend, the car model, the
 * camera, the strip's playhead), so a headless browser on software WebGL, whose draw alone holds
 * it near 10 fps, can still measure what the replay itself costs. `#app` carries
 * `data-replay="ready"` once the first frame is done and `data-frame-ms`, the mean main-thread time
 * of a frame without the WebGL draw over the last `FRAME_WINDOW` frames; the viewer's root carries
 * `data-fps`.
 */

import type { TelemetryMarker } from '../coach/telemetry';
import type { VehicleState } from '../physics/types';
import { tinyScenario } from '../scenarios/examples/tiny';
import { buildRoadGeometry } from '../scenarios/geometry';
import { ReplayViewer } from '../ui/replayViewer';
import { CameraRig, frameAbovePanel } from './cameras';
import { roadDriveState } from './devStream';
import { SNAPSHOT_INTERVAL_S } from './interpolation';
import { DEFAULT_QUALITY_PRESET, renderSettingsFor } from './quality';
import { createScenarioWorld } from './roadMesh';
import {
  applyRendererSettings,
  applySceneSettings,
  createRenderer,
  createWinterScene,
  focusSunOn,
} from './scene';
import { GENERIC_SEDAN_DIMENSIONS, SedanModel } from './sedan';

/** Frames the frame-cost figure averages over. */
const FRAME_WINDOW = 60;

/** Default length of the synthetic recording, s. */
export const DEV_REPLAY_SECONDS = 90;

/**
 * The synthetic recording: a snapshot every 1/60 s on a 1 ms step grid, as the worker records,
 * with inputs, slip angles, yaw rates and aid activity that vary over the run.
 */
export function devReplaySnapshots(seconds: number): VehicleState[] {
  const dims = GENERIC_SEDAN_DIMENSIONS;
  const scenario = tinyScenario;
  const startRoad = scenario.roads.find((r) => r.id === scenario.start.road);
  if (!startRoad) throw new Error(`no road "${scenario.start.road}"`);
  const road = buildRoadGeometry(startRoad);
  const snapshots: VehicleState[] = [];
  const count = Math.floor(seconds / SNAPSHOT_INTERVAL_S) + 1;
  for (let i = 0; i < count; i++) {
    const step = Math.round(i * SNAPSHOT_INTERVAL_S * 1000);
    const t = step / 1000;
    const s = roadDriveState(t, step, dims, road, scenario.start.station, scenario.start.offset);
    const weave = Math.sin(t * 0.9);
    s.input = { ...s.input, steer: 0.4 * weave, throttle: Math.max(0, Math.sin(t * 0.3)) };
    s.input.brake = Math.max(0, -Math.sin(t * 0.3));
    s.speed = 8 + 3 * Math.sin(t * 0.2);
    s.wheels[0].slipAngle = 0.05 * weave;
    s.wheels[1].slipAngle = 0.05 * weave;
    s.wheels[2].slipAngle = 0.03 * Math.sin(t * 0.9 - 0.4);
    s.wheels[3].slipAngle = 0.03 * Math.sin(t * 0.9 - 0.4);
    s.angularVelocity = { ...s.angularVelocity, z: 0.3 * Math.sin(t * 0.9 - 0.2) };
    s.yawRateTarget = 0.3 * weave;
    const pulse = (period: number, phase: number): boolean => (t + phase) % period < 1.2;
    s.aids = {
      abs: { ...s.aids.abs, active: s.input.brake > 0.5 && pulse(4, 0) },
      tcs: { ...s.aids.tcs, active: s.input.throttle > 0.6 && pulse(7, 1) },
      esc: { ...s.aids.esc, active: pulse(11, 3) },
    };
    snapshots.push(s);
  }
  return snapshots;
}

/** A marker every few seconds, of every kind in turn. */
function devMarkers(seconds: number): TelemetryMarker[] {
  const kinds: TelemetryMarker['kind'][] = ['skid', 'reaction', 'recovery', 'pumping', 'hit'];
  const markers: TelemetryMarker[] = [];
  for (let t = 5, k = 0; t < seconds; t += 7, k++) {
    const kind = kinds[k % kinds.length] as TelemetryMarker['kind'];
    markers.push(kind === 'reaction' ? { time: t, kind, correct: k % 2 === 0 } : { time: t, kind });
  }
  return markers;
}

export function startDevReplay(host: HTMLElement, search: string): void {
  const params = new URLSearchParams(search);
  const secondsParam = Number(params.get('seconds') ?? Number.NaN);
  const seconds =
    Number.isFinite(secondsParam) && secondsParam > 1 ? secondsParam : DEV_REPLAY_SECONDS;
  const draw = params.get('render') !== 'off';

  const view = document.createElement('div');
  view.className = 'scene-view';
  const canvas = document.createElement('canvas');
  canvas.setAttribute('aria-label', 'Replay of a synthetic drive');
  view.append(canvas);
  host.replaceChildren(view);
  document.body.classList.add('scene-mode');

  let renderer;
  try {
    renderer = createRenderer(canvas);
  } catch {
    host.dataset['replay'] = 'no-webgl';
    return;
  }
  const winter = createWinterScene();
  const dims = GENERIC_SEDAN_DIMENSIONS;
  const world = createScenarioWorld(tinyScenario);
  winter.scene.add(world.group);
  winter.ground.position.y = world.minY - 0.5;
  const car = new SedanModel(dims);
  winter.scene.add(car.root, car.contactShadow);
  const settings = renderSettingsFor(DEFAULT_QUALITY_PRESET, window.devicePixelRatio);
  applySceneSettings(winter, settings);
  applyRendererSettings(renderer, settings);
  car.setContactShadow(settings.contactShadow);
  const rig = new CameraRig(winter.camera, dims, 'chase');

  let covered = 0;
  const resize = (): void => {
    const width = view.clientWidth || window.innerWidth;
    const height = view.clientHeight || window.innerHeight;
    renderer.setSize(width, height, false);
    frameAbovePanel(winter.camera, width, height, covered);
  };
  window.addEventListener('resize', resize);
  resize();

  const viewer = new ReplayViewer();
  view.append(viewer.root);
  viewer.open({
    title: `synthetic ${seconds} s drive`,
    parts: [
      {
        id: 'run',
        label: 'run',
        snapshots: devReplaySnapshots(seconds),
        markers: devMarkers(seconds),
        collisions: [],
      },
    ],
  });
  window.addEventListener('keydown', (event) => {
    if (viewer.handleKey(event)) event.preventDefault();
  });

  let lastS: number | undefined;
  const costs: number[] = [];
  const frame = (timeMs: number): void => {
    const began = performance.now();
    const nowS = timeMs / 1000;
    const dtS = lastS === undefined ? 0 : nowS - lastS;
    lastS = nowS;
    const f = viewer.tick(dtS, timeMs);
    if (f) {
      if (f.camera !== rig.mode) rig.setMode(f.camera);
      if (f.jumped) rig.snap();
      if (f.coveredPx !== covered) {
        covered = f.coveredPx;
        resize();
      }
      car.applyVehicleState(f.state);
      focusSunOn(winter, f.state.position);
      rig.update(f.state, dtS);
      costs.push(performance.now() - began);
      if (costs.length > FRAME_WINDOW) costs.shift();
      host.dataset['frameMs'] = (costs.reduce((a, b) => a + b, 0) / costs.length).toFixed(2);
      if (draw) renderer.render(winter.scene, winter.camera);
      host.dataset['replay'] = 'ready';
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}
