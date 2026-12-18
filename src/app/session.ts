/**
 * The driving session of the app shell: the 3D view, the physics worker, the input and the frame
 * loop, wired together (docs/spec.md, section 2). The menus (`src/ui/menus.ts`) and the screen
 * flow (`./app.ts`) drive it through a few methods; it never decides which screen shows.
 *
 * Flow: `boot()` starts the worker (`init`; Rapier compiles) and resolves on `ready`.
 * `drive(scenario)` sends `loadScenario` and `start`; every animation frame then samples the input
 * controller and posts its `input` message, and draws the newest interpolated snapshot.
 * `restart()` sends `reset` and `start` (the loaded world is kept, so a restart is instant);
 * `pause()` and `resume()` stop and restart the simulation clock. Each `loadScenario` and `reset`
 * gets a new run id, with `SnapshotBuffer.startRun()` and `CameraRig.snap()`
 * (src/render/interpolation.ts, src/render/cameras.ts).
 *
 * The view keeps drawing behind the menus, so the road shows through them. Input is sampled and
 * posted only while a run goes: the input layer never acts on the car otherwise (Product Rule 2).
 */

import { DEFAULT_BINDINGS } from '../input/bindings';
import { InputController, type InputSample } from '../input/controller';
import { browserGetGamepads } from '../input/gamepad';
import { KeyboardTracker } from '../input/keyboard';
import { INPUT_TUNING } from '../input/tuning';
import {
  CAMERA_LABELS,
  CAMERA_MODES,
  CameraRig,
  DEFAULT_FOV_DEG,
  nextCameraMode,
} from '../render/cameras';
import type { CameraMode } from '../render/cameras';
import { SnapshotBuffer } from '../render/interpolation';
import { renderSettingsFor } from '../render/quality';
import { createScenarioWorld, type ScenarioWorld } from '../render/roadMesh';
import {
  applyRendererSettings,
  applySceneSettings,
  createRenderer,
  createWinterScene,
  focusSunOn,
  type WinterScene,
} from '../render/scene';
import { GENERIC_SEDAN_DIMENSIONS, SedanModel } from '../render/sedan';
import type { Scenario } from '../scenarios/types';
import { Hud } from '../ui/hud';
import { LowFrameRateMonitor } from '../ui/hudModel';
import type { Settings } from '../ui/storage';
import { STRINGS, type ErrorReason } from '../ui/strings';
import {
  isWorkerToMainMessage,
  PROTOCOL_VERSION,
  type MainToWorkerMessage,
  type WorkerToMainMessage,
} from '../worker/protocol';
import type { WebGLRenderer } from 'three';

/** What the session tells the app shell. */
export interface SessionEvents {
  /** The run reached its end (today only the worker's recording limit, in free drive). */
  onRunEnd: () => void;
  /**
   * Something failed. The app shows the reason's text from src/ui/strings.ts; the technical detail
   * went to the console only (W10).
   */
  onError: (reason: ErrorReason) => void;
}

/** The camera a new session starts with (R19: chase, as in the preview the owner drove). */
export const START_CAMERA: CameraMode = 'chase';

/** Thrown by `createSession` when the browser cannot start WebGL. */
export class NoWebglError extends Error {}

export class DriveSession {
  readonly view: HTMLElement;
  readonly hud = new Hud();
  /** The low-frame-rate warning (spec 10), fed only while a run goes on the road. */
  private readonly frameRate = new LowFrameRateMonitor();
  /** The road shows (no menu over it). */
  private onRoad = false;
  private readonly cameraLabel: HTMLElement;
  private readonly notice: HTMLElement;
  private readonly renderer: WebGLRenderer;
  private readonly winter: WinterScene;
  private readonly car: SedanModel;
  private readonly rig: CameraRig;
  private readonly keyboard: KeyboardTracker;
  private readonly controller: InputController;
  private readonly buffer = new SnapshotBuffer();
  private worker: Worker | null = null;
  private world: ScenarioWorld | null = null;
  private worldScenarioId: string | null = null;
  private runId = 0;
  /** A run is loaded and its clock goes (not paused, not ended). */
  private running = false;
  private lastS: number | undefined;
  private lastInput: InputSample | null = null;
  private failed = false;
  /** The run reached its end: only a restart or a new scenario drives again. */
  private ended = false;

  /**
   * Builds the 3D view inside `host`'s new `view` element. Throws `NoWebglError` when WebGL is
   * unavailable.
   */
  constructor(
    private readonly events: SessionEvents,
    settings: Settings,
  ) {
    this.view = document.createElement('div');
    this.view.className = 'scene-view';
    const canvas = document.createElement('canvas');
    canvas.setAttribute('aria-label', STRINGS.drive.canvasLabel);
    this.view.append(canvas);
    this.hud.root.hidden = true;
    this.cameraLabel = document.createElement('p');
    this.cameraLabel.className = 'scene-label';
    this.cameraLabel.hidden = true;
    this.notice = document.createElement('p');
    this.notice.className = 'drive-notice';
    this.notice.hidden = true;
    this.view.append(this.hud.root, this.cameraLabel, this.notice);

    try {
      this.renderer = createRenderer(canvas);
    } catch {
      throw new NoWebglError('WebGL unavailable');
    }
    this.winter = createWinterScene();
    const dims = GENERIC_SEDAN_DIMENSIONS;
    this.car = new SedanModel(dims);
    this.winter.scene.add(this.car.root, this.car.contactShadow);
    this.rig = new CameraRig(this.winter.camera, dims, START_CAMERA);

    // Input: the merged keyboard and gamepad layer. The aids follow the scenario (the worker
    // applies the scenario's switches anyway, since the driver may not change them).
    this.keyboard = new KeyboardTracker(window, DEFAULT_BINDINGS, document);
    this.controller = new InputController({
      keyboard: () => this.keyboard.frame(),
      getGamepads: browserGetGamepads(),
      bindings: DEFAULT_BINDINGS,
      tuning: INPUT_TUNING,
      settings: { aids: { abs: true, tcs: true, esc: true } },
    });

    this.applySettings(settings);
    window.addEventListener('resize', this.resize);
    this.showCamera();
  }

  /** The current camera mode. */
  get cameraMode(): CameraMode {
    return this.rig.mode;
  }

  /** Called once the view is in the page: sizes the canvas and starts the frame loop. */
  attach(): void {
    this.resize();
    requestAnimationFrame(this.frame);
  }

  /** Starts the physics worker; resolves when it is ready to load a scenario. */
  boot(): Promise<void> {
    return new Promise((resolve) => {
      const worker = new Worker(new URL('../worker/physics.worker.ts', import.meta.url), {
        type: 'module',
      });
      this.worker = worker;
      worker.onmessage = (event: MessageEvent<unknown>) => {
        if (!isWorkerToMainMessage(event.data)) {
          this.fail('workerMessage', 'unexpected message from the physics worker');
          return;
        }
        if (event.data.type === 'ready') resolve();
        else this.onMessage(event.data);
      };
      worker.onerror = (event) =>
        this.fail('workerCrashed', event.message || 'the physics worker failed');
      this.send({ type: 'init', v: PROTOCOL_VERSION, timeOriginMs: performance.timeOrigin });
    });
  }

  /** Applies the driver's settings: quality preset, field of view per camera, speed unit. */
  applySettings(settings: Settings): void {
    const render = renderSettingsFor(settings.quality, window.devicePixelRatio);
    applySceneSettings(this.winter, render);
    applyRendererSettings(this.renderer, render);
    this.car.setContactShadow(render.contactShadow);
    for (const mode of CAMERA_MODES)
      this.rig.setFovFor(mode, settings.fieldOfViewDeg[mode] ?? DEFAULT_FOV_DEG[mode]);
    this.hud.setSpeedUnit(settings.speedUnit);
    this.resize();
  }

  /** Loads `scenario` and starts driving it. */
  drive(scenario: Scenario): void {
    this.showWorld(scenario);
    this.controller.setSettings({ aids: scenario.start.aids });
    this.send({ type: 'loadScenario', v: PROTOCOL_VERSION, scenario, runId: this.newRun() });
    // Accepted before the start-state snapshot arrives (src/worker/protocol.ts, header).
    this.send({ type: 'start', v: PROTOCOL_VERSION });
    this.setRunning(true);
  }

  /** Back to the start of the loaded scenario, and drives again at once. */
  restart(): void {
    this.send({ type: 'reset', v: PROTOCOL_VERSION, runId: this.newRun() });
    this.send({ type: 'start', v: PROTOCOL_VERSION });
    this.setRunning(true);
  }

  /** Stops the simulation clock (pause menu, menus, hidden tab). */
  pause(): void {
    if (this.running) this.send({ type: 'pause', v: PROTOCOL_VERSION });
    this.setRunning(false);
    this.keyboard.releaseAll();
  }

  /** Whether the last run reached its end (`onRunEnd`). */
  get runEnded(): boolean {
    return this.ended;
  }

  /** Restarts the simulation clock after `pause`; does nothing once the run has ended. */
  resume(): void {
    if (this.ended) return;
    this.controller.reset();
    this.send({ type: 'resume', v: PROTOCOL_VERSION });
    this.setRunning(true);
  }

  /** Shows or hides the HUD and camera hint (on the road or in a menu). */
  setOnRoad(onRoad: boolean): void {
    this.onRoad = onRoad;
    this.hud.root.hidden = !onRoad;
    this.cameraLabel.hidden = !onRoad;
    this.notice.hidden = !(onRoad && this.ended);
  }

  cycleCamera(): void {
    this.rig.setMode(nextCameraMode(this.rig.mode));
    this.showCamera();
  }

  private setRunning(running: boolean): void {
    this.running = running;
    if (running) {
      this.ended = false;
      this.notice.hidden = true;
    }
  }

  private showCamera(): void {
    this.cameraLabel.textContent = STRINGS.drive.camera(CAMERA_LABELS[this.rig.mode]);
  }

  private send(message: MainToWorkerMessage): void {
    this.worker?.postMessage(message);
  }

  private newRun(): number {
    this.runId += 1;
    this.buffer.startRun(this.runId);
    this.rig.snap();
    this.controller.reset();
    this.hud.setRunningSlow(false);
    this.hud.reset();
    return this.runId;
  }

  private showWorld(scenario: Scenario): void {
    if (this.worldScenarioId === scenario.id) return;
    if (this.world) {
      this.winter.scene.remove(this.world.group);
      this.world.dispose();
    }
    this.world = createScenarioWorld(scenario);
    this.winter.scene.add(this.world.group);
    // The placeholder ground stays as a far snowfield, just under the lowest terrain.
    this.winter.ground.position.y = this.world.minY - 0.5;
    this.worldScenarioId = scenario.id;
  }

  /** Stops the session; `detail` is developer-facing and goes to the console only. */
  private fail(reason: ErrorReason, detail: string): void {
    if (this.failed) return;
    this.failed = true;
    this.running = false;
    console.error(`Winter Driving: ${detail}`);
    this.events.onError(reason);
  }

  private onMessage(message: WorkerToMainMessage): void {
    switch (message.type) {
      case 'snapshot':
        this.buffer.pushMessage(message, performance.now() / 1000);
        return;
      case 'runningSlow':
        if (message.runId === this.runId) this.hud.setRunningSlow(message.slow);
        return;
      case 'runEnd':
        if (message.runId !== this.runId) return;
        this.running = false;
        this.ended = true;
        this.notice.textContent = STRINGS.drive.recordingLimit;
        this.notice.hidden = false;
        this.events.onRunEnd();
        return;
      case 'error':
        this.fail('workerError', `${message.code}: ${message.message}`);
        return;
      default:
        // ready, runEvent and replay: not used by the shell yet (coach, #45 and #46).
        return;
    }
  }

  private readonly resize = (): void => {
    const width = this.view.clientWidth || window.innerWidth;
    const height = this.view.clientHeight || window.innerHeight;
    this.renderer.setSize(width, height, false);
    this.winter.camera.aspect = width / height;
    this.winter.camera.updateProjectionMatrix();
  };

  /** The frame loop: input out, interpolated state in, draw. */
  private readonly frame = (timeMs: number): void => {
    const nowS = timeMs / 1000;
    const dtS = this.lastS === undefined ? 0 : nowS - this.lastS;
    this.lastS = nowS;
    const state = this.buffer.sample(nowS);
    if (this.running) {
      this.lastInput = this.controller.sample(timeMs, state?.speed ?? 0);
      this.send(this.lastInput.message);
    }
    // Time in a menu, paused or after the run's end never counts toward the warning.
    if (this.running && this.onRoad) this.hud.setLowFrameRate(this.frameRate.frame(dtS));
    else {
      this.frameRate.reset();
      this.hud.setLowFrameRate(false);
    }
    if (state && this.world) {
      this.car.applyVehicleState(state);
      focusSunOn(this.winter, state.position);
      this.rig.update(state, dtS);
      this.hud.update(state, this.lastInput?.display ?? null);
      this.renderer.render(this.winter.scene, this.winter.camera);
    }
    requestAnimationFrame(this.frame);
  };
}
