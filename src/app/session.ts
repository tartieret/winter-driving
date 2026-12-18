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
 * Free drive (a scenario of kind `freeDrive`) never ends for the driver. It loads with
 * `recordLimit: 'continue'`, so the worker stops recording at its 10 minute cap and drives on
 * (owner review R32). When one of the scenario's end conditions ends a run (the mountain highway:
 * leaving the road, a collision, the end line), the view holds still for `RESET_DELAY_MS` with a
 * notice saying why, then `reset` starts a new run: after leaving the road or a collision at the
 * nearest safe point behind the car (src/scenarios/safeReset.ts), otherwise at the scenario's
 * start, at rest, keeping the driver's aid switches. A reset is a new start, as R is: nothing
 * acts on a moving car (Product Rule 1).
 *
 * The view keeps drawing behind the menus, so the road shows through them. Input is sampled and
 * posted only while a run goes: the input layer never acts on the car otherwise (Product Rule 2).
 *
 * A drill (`driveDrill`) runs its parts in order (src/scenarios/drills.ts, `DrillPart`; owner review
 * R38): when a part completes and another follows, the view holds still for `RESET_DELAY_MS` with
 * a notice naming the next part, then `reset` starts it from its own start state, as a free-drive
 * reset does. Each part's replay is scored when it arrives (src/coach/drillResult.ts); the drill's
 * result (`drillResult`, `onDrillResult`) comes once the drill is over, for the post-run screen
 * (#48). A restart starts the drill again from its first part.
 *
 * Sound and rumble (src/feedback/, issue #34) follow every snapshot while a run goes on the road,
 * and fall silent in the menus, paused and after a run ends. The audio context is created by the
 * first `drive`, `restart` or `resume`, which the app calls only from a click or a key press, so
 * nothing plays before a user gesture.
 */

import {
  drillResult,
  nextDrillPart,
  scoreDrillPart,
  type DrillPartResult,
  type DrillResult,
} from '../coach/drillResult';
import { decodeReplay } from '../coach/replay';
import { outcomeForEnd } from '../coach/score';
import { CarFeedback } from '../feedback/feedback';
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
import type { DrillEntry, DrillPart } from '../scenarios/drills';
import { buildRoadGeometry, type RoadGeometry } from '../scenarios/geometry';
import { RUN_EVENT } from '../scenarios/run';
import { safeResetStart } from '../scenarios/safeReset';
import type { Scenario, StartState } from '../scenarios/types';
import { Hud } from '../ui/hud';
import { LowFrameRateMonitor } from '../ui/hudModel';
import type { Settings } from '../ui/storage';
import { STRINGS, type ErrorReason } from '../ui/strings';
import {
  isWorkerToMainMessage,
  PROTOCOL_VERSION,
  type MainToWorkerMessage,
  type ReplayMessage,
  type RunEndMessage,
  type WorkerToMainMessage,
} from '../worker/protocol';
import type { WebGLRenderer } from 'three';

/** What the session tells the app shell. */
export interface SessionEvents {
  /** The run reached its end (today only the worker's recording limit, in free drive). */
  onRunEnd: () => void;
  /** Free drive put the car back on the road (a new run starts after `RESET_DELAY_MS`). */
  onReset: (reason: ResetReason) => void;
  /**
   * Something failed. The app shows the reason's text from src/ui/strings.ts; the technical detail
   * went to the console only (W10).
   */
  onError: (reason: ErrorReason) => void;
  /** A drill's part started (its `DrillPart.id`): the first on `driveDrill` and `restart`. */
  onDrillPart?: (partId: string) => void;
  /** A drill is over and scored (every part run, or a part failed). */
  onDrillResult?: (result: DrillResult) => void;
}

/**
 * Why free drive puts the car back: it left the road or hit something (back at the nearest safe
 * point behind it), or the run ended otherwise, at the road's end line (back at the start).
 */
export type ResetReason = 'leftRoad' | 'collision' | 'endOfRoad';

/**
 * How long the view holds still, with the notice, before a free-drive reset, ms (owner review
 * R32): long enough to see where the car ended up and read why.
 */
export const RESET_DELAY_MS = 1500;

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
  private readonly feedback = new CarFeedback({ getGamepads: browserGetGamepads() });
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
  /** The scenario loaded last, and its road geometries when free drive may reset on it. */
  private scenario: Scenario | null = null;
  private geometries: RoadGeometry[] = [];
  /** A free-drive reset waiting for its delay: the start state it goes to, and its timer. */
  private pendingReset: StartState | null = null;
  private resetTimer: ReturnType<typeof setTimeout> | null = null;
  /** A free-drive reset happened while paused: `resume` sends `start`, not `resume`. */
  private awaitingStart = false;
  /** The drill being driven (`driveDrill`), or null (free drive, `drive`). */
  private drill: DrillEntry | null = null;
  /** Index of the drill's part that runs (or ran last). */
  private drillPart = 0;
  /** The drill's parts scored so far, in order. */
  private drillParts: DrillPartResult[] = [];
  /** Run id of each part run whose replay is still to come, to its part's index. */
  private readonly partOfRun = new Map<number, number>();
  /** The drill part the waiting reset starts, or null (a free-drive reset). */
  private pendingPart: number | null = null;
  private result: DrillResult | null = null;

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
    // A resume by Esc is no user gesture for some browsers (Safari), which then keep the audio
    // suspended: the next key or pointer press while driving (a gesture) wakes it.
    const wake = (): void => this.feedback.wake();
    window.addEventListener('keydown', wake, true);
    window.addEventListener('pointerdown', wake, true);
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
    this.feedback.applySettings(settings);
    this.resize();
  }

  /** Loads `scenario` and starts driving it. Call from a click or key press (audio starts). */
  drive(scenario: Scenario): void {
    this.drill = null;
    this.load(scenario);
  }

  /** Loads a drill and starts its first part. Call from a click or key press (audio starts). */
  driveDrill(drill: DrillEntry): void {
    this.drill = drill;
    this.load(drill.scenario);
    this.startDrill();
  }

  /** The result of the last drill once it is over, or null (still running, or free drive). */
  get drillResult(): DrillResult | null {
    return this.result;
  }

  private load(scenario: Scenario): void {
    this.feedback.unlock();
    this.cancelReset();
    this.showWorld(scenario);
    this.scenario = scenario;
    const freeDrive = scenario.kind === 'freeDrive';
    this.geometries =
      freeDrive && scenario.run.endConditions.length > 0
        ? scenario.roads.map(buildRoadGeometry)
        : [];
    this.controller.setSettings({ aids: scenario.start.aids });
    this.send({
      type: 'loadScenario',
      v: PROTOCOL_VERSION,
      scenario,
      runId: this.newRun(),
      // Free drive never ends at the recording cap (R32).
      ...(freeDrive ? { recordLimit: 'continue' as const } : {}),
    });
    // Accepted before the start-state snapshot arrives (src/worker/protocol.ts, header).
    this.send({ type: 'start', v: PROTOCOL_VERSION });
    this.setRunning(true);
  }

  /** Back to the start of the loaded scenario, and drives again at once. */
  restart(): void {
    this.feedback.unlock();
    this.cancelReset();
    this.send({ type: 'reset', v: PROTOCOL_VERSION, runId: this.newRun() });
    this.send({ type: 'start', v: PROTOCOL_VERSION });
    this.setRunning(true);
    // The loaded scenario's start is the drill's first part's (src/scenarios/drills.ts).
    if (this.drill) this.startDrill();
  }

  /** The drill starts over at its first part, on the run just started. */
  private startDrill(): void {
    const drill = this.drill as DrillEntry;
    this.drillPart = 0;
    this.drillParts = [];
    this.partOfRun.clear();
    this.partOfRun.set(this.runId, 0);
    this.result = null;
    this.events.onDrillPart?.((drill.parts[0] as DrillPart).id);
  }

  /** Stops the simulation clock (pause menu, menus, hidden tab). */
  pause(): void {
    // A reset waiting for its delay goes ahead now; the new run starts on `resume`.
    if (this.resetTimer !== null) this.applyReset(false);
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
    this.feedback.unlock();
    this.controller.reset();
    if (this.awaitingStart) {
      this.awaitingStart = false;
      this.send({ type: 'start', v: PROTOCOL_VERSION });
      this.setRunning(true);
      return;
    }
    this.send({ type: 'resume', v: PROTOCOL_VERSION });
    this.setRunning(true);
  }

  /** Shows or hides the HUD and camera hint (on the road or in a menu). */
  setOnRoad(onRoad: boolean): void {
    this.onRoad = onRoad;
    this.hud.root.hidden = !onRoad;
    this.cameraLabel.hidden = !onRoad;
    this.notice.hidden = !(onRoad && (this.ended || this.resetTimer !== null));
    this.syncFeedback();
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
    this.syncFeedback();
  }

  /**
   * Sound and rumble on while a run goes on the road, off otherwise. The audio context is
   * suspended only behind a menu (paused included), where a click or key press brings it back; on
   * the road (reset hold, end of a run) it stays awake, since the next run may start from a timer.
   */
  private syncFeedback(): void {
    this.feedback.setActive(this.running && this.onRoad && !this.failed, !this.onRoad);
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
    this.feedback.newRun();
    this.hud.setRunningSlow(false);
    this.hud.reset();
    // Knocked-away cones come back with a new run (owner-review R22).
    this.world?.objects.restore();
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
    this.syncFeedback();
    console.error(`Winter Driving: ${detail}`);
    this.events.onError(reason);
  }

  private onMessage(message: WorkerToMainMessage): void {
    switch (message.type) {
      case 'snapshot': {
        // Every snapshot of the run feeds the aid lights, not only those a frame displays.
        if (!this.buffer.pushMessage(message, performance.now() / 1000)) return;
        const newest = this.buffer.newest;
        if (newest) {
          this.hud.recordSnapshot(newest);
          this.feedback.recordSnapshot(newest, performance.now());
        }
        return;
      }
      case 'runningSlow':
        if (message.runId === this.runId) this.hud.setRunningSlow(message.slow);
        return;
      case 'runEnd':
        if (message.runId !== this.runId) return;
        if (this.scenario?.kind === 'freeDrive') {
          this.beginReset(message.reason);
          return;
        }
        if (this.beginNextPart(message)) return;
        this.running = false;
        this.syncFeedback();
        this.ended = true;
        this.notice.textContent =
          this.drill && message.reason !== 'recordLimit'
            ? STRINGS.drillRun.ended
            : STRINGS.drive.recordingLimit;
        this.notice.hidden = false;
        this.events.onRunEnd();
        return;
      case 'replay':
        this.scorePart(message);
        return;
      case 'runEvent':
        // A cone the car hit leaves the world until the run is reset (owner-review R22).
        if (message.runId === this.runId && message.kind === RUN_EVENT.collision)
          this.world?.objects.knockAway(message.value ?? -1);
        return;
      case 'error':
        this.fail('workerError', `${message.code}: ${message.message}`);
        return;
      default:
        // ready: handled by `boot`.
        return;
    }
  }

  /**
   * A drill's part ended: when it completed and another part follows, holds the view with the
   * notice naming the next part, then resets to that part's start (see the file header). Returns
   * whether it did.
   */
  private beginNextPart(message: RunEndMessage): boolean {
    const drill = this.drill;
    if (drill === null) return false;
    const next = drill.parts[this.drillPart + 1];
    if (next === undefined || outcomeForEnd(drill.scenario.run, message.reason) !== 'completed') {
      return false;
    }
    this.running = false;
    this.syncFeedback();
    this.pendingReset = { ...next.start, aids: { ...next.start.aids } };
    this.pendingPart = this.drillPart + 1;
    this.notice.textContent = STRINGS.drillRun.nextPart[next.id] ?? STRINGS.drillRun.nextPartOther;
    this.notice.hidden = !this.onRoad;
    this.resetTimer = setTimeout(() => this.applyReset(true), RESET_DELAY_MS);
    return true;
  }

  /**
   * Scores a drill part's replay (it follows the part's `runEnd`), and the drill once it is over.
   * A replay that cannot be read or scored leaves the drill without a result: the detail goes to
   * the console, and the drive goes on (W10).
   */
  private scorePart(message: ReplayMessage): void {
    const drill = this.drill;
    const index = this.partOfRun.get(message.runId);
    if (drill === null || index === undefined) return;
    this.partOfRun.delete(message.runId);
    // Parts are scored in order: a replay out of order belongs to an abandoned run.
    if (index !== this.drillParts.length) return;
    const decoded = decodeReplay(message.record);
    if (!decoded.ok) {
      console.error(`Winter Driving: unreadable replay (${decoded.error.message})`);
      return;
    }
    const built = scoreDrillPart(drill, index, decoded.record);
    if (!built.ok) {
      console.error(`Winter Driving: drill part not scored (${built.message})`);
      return;
    }
    this.drillParts.push(built.part);
    if (nextDrillPart(drill, this.drillParts) !== null) return;
    this.result = drillResult(drill, this.drillParts);
    this.events.onDrillResult?.(this.result);
  }

  /**
   * A free-drive run ended (see the file header): hold the view with the notice, then reset to
   * the safe point (or the start).
   */
  private beginReset(endReason: string): void {
    const scenario = this.scenario as Scenario;
    this.running = false;
    this.syncFeedback();
    const reason: ResetReason =
      endReason === 'leftRoad' || endReason === 'collision' ? endReason : 'endOfRoad';
    const aids = this.lastInput?.message.input.aids ?? scenario.start.aids;
    // The last snapshot of a run is its end state (src/worker/loop.ts).
    const car = this.buffer.newest;
    const safe =
      reason !== 'endOfRoad' && car ? safeResetStart(scenario, this.geometries, car, aids) : null;
    this.pendingReset = safe ?? { ...scenario.start, aids: { ...aids } };
    this.notice.textContent = STRINGS.drive.reset[reason];
    this.notice.hidden = !this.onRoad;
    this.resetTimer = setTimeout(() => this.applyReset(true), RESET_DELAY_MS);
    this.events.onReset(reason);
  }

  /** Sends the waiting reset; starts the new run at once when `drive`, else on `resume`. */
  private applyReset(drive: boolean): void {
    const start = this.pendingReset;
    const part = this.pendingPart;
    this.cancelReset();
    if (start === null) return;
    // `newRun` resets the input controller's ramps, as `resume` does: steering or throttle held
    // from the slide starts again from centre and released, so the reset run begins like a
    // fresh start.
    this.send({ type: 'reset', v: PROTOCOL_VERSION, runId: this.newRun(), start });
    if (part !== null && this.drill) {
      this.drillPart = part;
      this.partOfRun.set(this.runId, part);
      this.events.onDrillPart?.((this.drill.parts[part] as DrillPart).id);
    }
    if (drive) {
      this.send({ type: 'start', v: PROTOCOL_VERSION });
      this.setRunning(true);
    } else {
      this.awaitingStart = true;
    }
    this.notice.hidden = true;
  }

  private cancelReset(): void {
    if (this.resetTimer !== null) clearTimeout(this.resetTimer);
    this.resetTimer = null;
    this.pendingReset = null;
    this.pendingPart = null;
    this.awaitingStart = false;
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
