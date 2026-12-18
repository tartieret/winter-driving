/**
 * PREVIEW SHELL. The drivable preview on the default page (`/`): a start overlay, the physics
 * worker, the keyboard and gamepad input, the 3D view and a minimal HUD, wired together so the
 * product owner can drive what exists as a progress check. The app shell (#31) grows or replaces
 * this file; nothing else depends on it.
 *
 * Flow: the worker starts (`init`, Rapier compiles) while the overlay shows. Start sends
 * `loadScenario` with the chosen surface and `start`; every animation frame then samples the input
 * controller and posts its `input` message, and draws the newest interpolated snapshot. R sends
 * `reset` and `start`; Esc pauses and shows the overlay again (Start then loads a fresh run). Each
 * `loadScenario` and `reset` gets a new run id, with `SnapshotBuffer.startRun()` and
 * `CameraRig.snap()` (src/render/interpolation.ts, src/render/cameras.ts).
 *
 * The page state goes on `#app` as `data-preview` (`menu`, `driving`, `ended`, `error`,
 * `no-webgl`) for the Playwright test (tests/e2e/preview.spec.ts).
 */

import { DEFAULT_BINDINGS } from '../input/bindings';
import { InputController, type InputSample } from '../input/controller';
import { browserGetGamepads } from '../input/gamepad';
import { KeyboardTracker } from '../input/keyboard';
import { INPUT_TUNING } from '../input/tuning';
import { CAMERA_LABELS, CameraRig, nextCameraMode } from '../render/cameras';
import { SnapshotBuffer } from '../render/interpolation';
import { DEFAULT_QUALITY_PRESET, renderSettingsFor } from '../render/quality';
import { createScenarioWorld, type ScenarioWorld } from '../render/roadMesh';
import {
  applyRendererSettings,
  applySceneSettings,
  createRenderer,
  createWinterScene,
  focusSunOn,
} from '../render/scene';
import { GENERIC_SEDAN_DIMENSIONS, SedanModel } from '../render/sedan';
import {
  isWorkerToMainMessage,
  PROTOCOL_VERSION,
  type MainToWorkerMessage,
  type WorkerToMainMessage,
} from '../worker/protocol';
import { RUN_EVENT } from '../scenarios/run';
import { trainingAreaScenario } from '../scenarios/trainingArea';
import type { Scenario } from '../scenarios/types';
import { PreviewHud } from './previewHud';
import {
  PREVIEW_SURFACE_LABELS,
  PREVIEW_SURFACES,
  previewScenario,
  type PreviewSurface,
} from './previewScenario';

type PreviewPhase = 'menu' | 'driving' | 'ended' | 'error' | 'no-webgl';

/** Where the preview drives: the test loop, or the training area of the drills (#36). */
const PREVIEW_PLACES = ['loop', 'trainingArea'] as const;
type PreviewPlace = (typeof PREVIEW_PLACES)[number];
const PREVIEW_PLACE_LABELS: Readonly<Record<PreviewPlace, string>> = {
  loop: 'Test loop',
  trainingArea: 'Training area (packed snow, a dry strip on the pad)',
};

/** The scenario of a place and surface (the training area has its own surfaces). */
function scenarioFor(place: PreviewPlace, surface: PreviewSurface): Scenario {
  return place === 'trainingArea' ? trainingAreaScenario() : previewScenario(surface);
}

const KEY_LIST: readonly [string, string][] = [
  ['Up arrow or W', 'accelerate'],
  ['Down arrow or S', 'brake'],
  ['Left and right arrows, or A and D', 'steer'],
  ['Shift (held)', 'half throttle or half brake'],
  ['R', 'back to the start'],
  ['C', 'change camera (chase, top-down, driver)'],
  ['Esc', 'back to this screen'],
];

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** The start overlay: title, honest framing, surface choice, Start button, key list. */
function buildOverlay(): {
  root: HTMLElement;
  start: HTMLButtonElement;
  status: HTMLElement;
  surface: () => PreviewSurface;
  place: () => PreviewPlace;
} {
  const root = el('section', 'preview-overlay');
  root.setAttribute('aria-labelledby', 'preview-title');
  const title = el('h1', undefined, 'Winter Driving');
  title.id = 'preview-title';
  const preview = el(
    'p',
    'preview-warning',
    'Unvalidated preview. The handling is not calibrated yet; this is a progress check, not practice.',
  );
  const disclaimer = el(
    'p',
    undefined,
    'This is a practice aid, not driving instruction or certification. A screen cannot reproduce the feel of a real slide: take a skid-control course.',
  );

  const places = el('fieldset', 'preview-surfaces');
  places.append(el('legend', undefined, 'Where'));
  const placeRadios = PREVIEW_PLACES.map((place, i) => {
    const label = el('label');
    const radio = el('input');
    radio.type = 'radio';
    radio.name = 'place';
    radio.value = place;
    radio.checked = i === 0;
    label.append(radio, ` ${PREVIEW_PLACE_LABELS[place]}`);
    places.append(label);
    return radio;
  });

  const fieldset = el('fieldset', 'preview-surfaces');
  fieldset.append(el('legend', undefined, 'Road surface (test loop)'));
  const radios = PREVIEW_SURFACES.map((surface, i) => {
    const label = el('label');
    const radio = el('input');
    radio.type = 'radio';
    radio.name = 'surface';
    radio.value = surface;
    radio.checked = i === 0;
    label.append(radio, ` ${PREVIEW_SURFACE_LABELS[surface]}`);
    fieldset.append(label);
    return radio;
  });

  const start = el('button', 'preview-start', 'Loading...');
  start.type = 'button';
  start.disabled = true;
  const status = el('p', 'preview-status');
  status.setAttribute('role', 'status');

  const keys = el('dl', 'preview-keys');
  for (const [key, action] of KEY_LIST)
    keys.append(el('dt', undefined, key), el('dd', undefined, action));
  const notes = el(
    'p',
    'preview-notes',
    'ABS, traction control and stability control are on (lights on the HUD). Not in yet: drills, coaching, sound and reverse. A gamepad works if one is connected (left stick, triggers).',
  );

  root.append(title, preview, disclaimer, places, fieldset, start, status, keys, notes);
  const surface = (): PreviewSurface =>
    (radios.find((r) => r.checked)?.value as PreviewSurface | undefined) ?? 'packedSnow';
  const place = (): PreviewPlace =>
    (placeRadios.find((r) => r.checked)?.value as PreviewPlace | undefined) ?? 'loop';
  return { root, start, status, surface, place };
}

export function startPreview(host: HTMLElement): void {
  document.body.classList.add('scene-mode');
  const view = el('div', 'scene-view');
  const canvas = el('canvas');
  canvas.setAttribute('aria-label', 'The car on the preview road');
  view.append(canvas);
  const overlay = buildOverlay();
  const hud = new PreviewHud();
  hud.root.hidden = true;
  const cameraLabel = el('p', 'scene-label');
  cameraLabel.hidden = true;
  const notice = el('p', 'preview-notice');
  notice.hidden = true;
  view.append(hud.root, cameraLabel, notice, overlay.root);
  host.replaceChildren(view);

  let phase: PreviewPhase = 'menu';
  const setPhase = (next: PreviewPhase): void => {
    phase = next;
    host.dataset['preview'] = next;
    const onRoad = next === 'driving' || next === 'ended';
    overlay.root.hidden = onRoad;
    hud.root.hidden = !onRoad;
    cameraLabel.hidden = !onRoad;
    notice.hidden = next !== 'ended';
  };
  setPhase('menu');

  let renderer;
  try {
    renderer = createRenderer(canvas);
  } catch {
    overlay.status.textContent =
      'This browser could not start WebGL, which the simulator needs. Try another browser, or turn on hardware acceleration.';
    setPhase('no-webgl');
    return;
  }

  // Scene, car and cameras (the same parts as the ?scene development view).
  const winter = createWinterScene();
  const dims = GENERIC_SEDAN_DIMENSIONS;
  const car = new SedanModel(dims);
  winter.scene.add(car.root, car.contactShadow);
  const settings = renderSettingsFor(DEFAULT_QUALITY_PRESET, window.devicePixelRatio);
  applySceneSettings(winter, settings);
  applyRendererSettings(renderer, settings);
  car.setContactShadow(settings.contactShadow);
  const rig = new CameraRig(winter.camera, dims, 'chase');
  const showCamera = (): void => {
    host.dataset['camera'] = rig.mode;
    cameraLabel.textContent = `${CAMERA_LABELS[rig.mode]} camera. C: change camera.`;
  };
  showCamera();

  let world: ScenarioWorld | null = null;
  let worldScenarioId: string | null = null;
  const showWorld = (scenario: Scenario): void => {
    if (worldScenarioId === scenario.id) return;
    if (world) {
      winter.scene.remove(world.group);
      world.dispose();
    }
    world = createScenarioWorld(scenario);
    winter.scene.add(world.group);
    // The placeholder ground stays as a far snowfield, just under the lowest terrain.
    winter.ground.position.y = world.minY - 0.5;
    worldScenarioId = scenario.id;
  };

  const resize = (): void => {
    const width = view.clientWidth || window.innerWidth;
    const height = view.clientHeight || window.innerHeight;
    renderer.setSize(width, height, false);
    winter.camera.aspect = width / height;
    winter.camera.updateProjectionMatrix();
  };
  window.addEventListener('resize', resize);
  resize();

  // Input: the merged keyboard and gamepad layer; the aids follow the scenario (the worker applies
  // the scenario's switches anyway, since the driver may not change them).
  const keyboard = new KeyboardTracker(window, DEFAULT_BINDINGS, document);
  const controller = new InputController({
    keyboard: () => keyboard.frame(),
    getGamepads: browserGetGamepads(),
    bindings: DEFAULT_BINDINGS,
    tuning: INPUT_TUNING,
    settings: { aids: previewScenario('packedSnow').start.aids },
  });

  // The physics worker.
  const worker = new Worker(new URL('../worker/physics.worker.ts', import.meta.url), {
    type: 'module',
  });
  const send = (message: MainToWorkerMessage): void => worker.postMessage(message);
  const buffer = new SnapshotBuffer();
  let runId = 0;
  let paused = false;

  const fail = (text: string): void => {
    console.error(`Preview: ${text}`);
    overlay.status.textContent = `Something went wrong: ${text}. Reload the page to try again.`;
    overlay.start.disabled = true;
    setPhase('error');
  };

  const newRun = (): number => {
    runId += 1;
    buffer.startRun(runId);
    rig.snap();
    controller.reset();
    hud.setRunningSlow(false);
    // Knocked-away cones come back with a new run (owner-review R22).
    world?.objects.restore();
    return runId;
  };

  const startDriving = (): void => {
    const scenario = scenarioFor(overlay.place(), overlay.surface());
    showWorld(scenario);
    send({ type: 'loadScenario', v: PROTOCOL_VERSION, scenario, runId: newRun() });
    // Accepted before the start-state snapshot arrives (src/worker/protocol.ts, header).
    send({ type: 'start', v: PROTOCOL_VERSION });
    paused = false;
    setPhase('driving');
    // Leave the focus on the page, not on the hidden button.
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  };

  const resetRun = (): void => {
    send({ type: 'reset', v: PROTOCOL_VERSION, runId: newRun() });
    send({ type: 'start', v: PROTOCOL_VERSION });
    paused = false;
    setPhase('driving');
  };

  const backToMenu = (): void => {
    if (phase === 'driving') send({ type: 'pause', v: PROTOCOL_VERSION });
    paused = true;
    keyboard.releaseAll();
    setPhase('menu');
    overlay.start.focus();
  };

  overlay.start.addEventListener('click', startDriving);

  window.addEventListener('keydown', (event) => {
    if (event.repeat || event.ctrlKey || event.metaKey || event.altKey) return;
    if (phase !== 'driving' && phase !== 'ended') return;
    if (event.code === 'KeyR') resetRun();
    else if (event.code === 'KeyC') {
      rig.setMode(nextCameraMode(rig.mode));
      showCamera();
    } else if (event.code === 'Escape') backToMenu();
    else return;
    event.preventDefault();
  });

  // A hidden tab stops the simulation clock (the keyboard adapter already releases the keys).
  document.addEventListener('visibilitychange', () => {
    if (phase !== 'driving') return;
    if (document.visibilityState === 'hidden' && !paused) {
      send({ type: 'pause', v: PROTOCOL_VERSION });
      paused = true;
    } else if (document.visibilityState === 'visible' && paused) {
      send({ type: 'resume', v: PROTOCOL_VERSION });
      paused = false;
    }
  });

  const onMessage = (message: WorkerToMainMessage): void => {
    switch (message.type) {
      case 'ready':
        overlay.start.disabled = false;
        overlay.start.textContent = 'Start';
        return;
      case 'snapshot':
        buffer.pushMessage(message, performance.now() / 1000);
        return;
      case 'runningSlow':
        if (message.runId === runId) hud.setRunningSlow(message.slow);
        return;
      case 'runEnd':
        if (message.runId !== runId) return;
        notice.textContent =
          'This drive reached the 10 minute recording limit. Press R to drive again.';
        setPhase('ended');
        return;
      case 'runEvent':
        // A cone the car hit leaves the world until the run is reset (owner-review R22).
        if (message.runId === runId && message.kind === RUN_EVENT.collision) {
          world?.objects.knockAway(message.value ?? -1);
        }
        return;
      case 'error':
        fail(`${message.code}: ${message.message}`);
        return;
      default:
        // replay: not used by the preview.
        return;
    }
  };
  worker.onmessage = (event: MessageEvent<unknown>) => {
    if (!isWorkerToMainMessage(event.data)) {
      fail('unexpected message from the physics worker');
      return;
    }
    onMessage(event.data);
  };
  worker.onerror = (event) => fail(event.message || 'the physics worker failed to start');
  send({ type: 'init', v: PROTOCOL_VERSION, timeOriginMs: performance.timeOrigin });

  // The frame loop: input out, interpolated state in, draw.
  let lastS: number | undefined;
  let lastInput: InputSample | null = null;
  const frame = (timeMs: number): void => {
    const nowS = timeMs / 1000;
    const dtS = lastS === undefined ? 0 : nowS - lastS;
    lastS = nowS;
    const state = buffer.sample(nowS);
    if (phase === 'driving' && !paused) {
      lastInput = controller.sample(timeMs, state?.speed ?? 0);
      send(lastInput.message);
    }
    if (state && world) {
      car.applyVehicleState(state);
      focusSunOn(winter, state.position);
      rig.update(state, dtS);
      hud.update(state, lastInput?.display ?? null);
      renderer.render(winter.scene, winter.camera);
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}
