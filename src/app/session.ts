/**
 * The driving session of the app shell: the 3D view, the physics worker, the input and the frame
 * loop, wired together (docs/spec.md, section 2). The menus (`src/ui/menus.ts`) and the screen
 * flow (`./app.ts`) drive it through a few methods; it never decides which screen shows.
 *
 * Flow: `boot()` starts the worker (`init`; Rapier compiles) and resolves on `ready`.
 * `drive(scenario)` sends `loadScenario` and `start` (`driveDrill` waits for the start key first). While a run goes, the input sampler
 * (src/input/sampler.ts) posts the driver's devices to the worker as they change (keys) and every
 * 4 ms (gamepad, mouse), whatever the frame rate; the worker smooths them per physics step, and
 * each animation frame draws the newest interpolated snapshot, with the HUD's input display from
 * the newest snapshot (owner review R45).
 * `restart()` sends `reset` and `start` (the loaded world is kept, so a restart is instant; a drill
 * then waits for the start key before `start`, see "The ready hold" below);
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
 * A drill shows its brief when it starts and each marker's prompt when the car crosses that marker
 * (src/ui/drillPrompts.ts), one line at a time, cleared when the run ends.
 *
 * A drill run ends on its end conditions or time limit; the view holds with a notice, and the
 * replay the worker posts then gives the run's report (result, coach events, score, feedback;
 * src/coach/drillReport.ts), scored with the drill's options, for the post-run screen (#48).
 *
 * Mouse steering (a setting, spec 7; owner review R37): while it is on and a run shows on the
 * road, a mark at the bottom of the view shows the centre (straight ahead) and where full lock is
 * reached; the pointer's horizontal position over the view is the steering request.
 *
 * The view keeps drawing behind the menus, so the road shows through them. Input is sampled and
 * posted only while a run goes: the input layer never acts on the car otherwise (Product Rule 2).
 *
 * A drill (`driveDrill`) runs its parts in order (src/scenarios/drills.ts, `DrillPart`; owner review
 * R38): when a part completes and another follows, the view holds still for `RESET_DELAY_MS` with
 * a notice naming the next part, then `reset` puts the car at that part's own start state, as a
 * free-drive reset does, where it waits for the start key (the ready hold). Each part's replay is
 * scored when it arrives (src/coach/drillResult.ts); the drill's result (`drillResult`,
 * `onDrillResult`) comes once the drill is over, for the post-run screen (#48). When a drill of several stops ends, the end notice shows their distances side by side
 * (drill 1: dry and packed snow). A restart starts the drill again from its first part.
 *
 * Stop marks (issue #167): a drill whose parts brake at stop lines of their own (drill 1) shows,
 * from its second part on, where each earlier part's car stopped, as an amber line and a sign
 * across the current part's lane, at the same distance past its line ("Your dry stop", "9 m past
 * the line"; src/render/stopMarks.ts). The replay shows each part's stop on the other parts'
 * lanes. The view's `data-stop-marks` lists the parts whose stops show. Render only: the marks
 * are not in the physics world, and nothing reads them back (Product Rule 1).
 *
 * Replay (issue #49, spec 8.3, W6): the session keeps each drill part's decoded replay record
 * (`drillReplays`). `startReplay(driver)` hands the view to a replay driver (the replay viewer,
 * src/ui/replayViewer.ts), whose frames it draws instead of the live snapshots until `stopReplay`:
 * nothing is sent to the worker, and the recorded snapshots are only read.
 *
 * Sound and rumble (src/feedback/, issue #34) follow every snapshot while a run goes on the road,
 * and fall silent in the menus, paused and after a run ends. The audio context is created by the
 * first `drive`, `restart` or `resume`, which the app calls only from a click or a key press, so
 * nothing plays before a user gesture.
 *
 * Frame cost (spec 10, issue #53): with `perf` in the page's URL (`/?perf`), a readout at the top of
 * the view shows the frame rate and the main-thread time of each frame callback while a run goes
 * on the road (src/render/frameStats.ts), and the view's (`.scene-view`) data attributes carry them.
 * It is for the reference-laptop check (docs/release-qa.md): nothing changes without the flag.
 *
 * The ready hold (issue #165, owner review R59): a drill does not start moving at once. When a
 * drill starts, restarts or moves on to its next part, the worker loads or resets the run (it
 * then waits for `start`, src/worker/protocol.ts) and the session holds there: the car shows at
 * its start pose, the brief and the start key show in the bar, and no `start` is sent until the
 * driver presses it (`startHeld`). The hold only delays the `start` message: the worker's state
 * and the run that follows are the same as without it, its clock and its replay begin with the
 * run, and nothing acts on the car meanwhile (Product Rules 1 and 2). Free drive has no hold. The
 * scene compiles during the hold, so the start is usually instant.
 *
 * Start without a frozen screen: after a new world loads or the quality changes, `start` and
 * `resume` wait until the scene's shaders are compiled and its textures uploaded (`goWarm`), so
 * the simulation clock never runs while the first frame compiles. The screen may hold still
 * before the clock starts, never after. The view's `data-start-max-gap-ms` gives the longest time
 * without a drawn frame in the first `START_WATCH_MS` after each start (the e2e tests check it).
 */

import {
  drillResult,
  nextDrillPart,
  reportDrillPart,
  stoppingDistancesLine,
  type DrillPartResult,
  type DrillResult,
} from '../coach/drillResult';
import { drillRunReport, type DrillRunReport } from '../coach/drillReport';
import {
  partStop,
  replayStopMarks,
  stopMarksOnLane,
  type PartStop,
  type StopMark,
} from '../coach/stopMarks';
import { decodeReplay, type ReplayRecord } from '../coach/replay';
import { outcomeForEnd, type ScoreOptions } from '../coach/score';
import { CarFeedback } from '../feedback/feedback';
import { bindingsEqual, type InputBindings } from '../input/bindings';
import type { InputDisplay } from '../input/mapping';
import { InputSampler } from '../input/sampler';
import { browserGetGamepads } from '../input/gamepad';
import { KeyboardTracker } from '../input/keyboard';
import { MouseTracker } from '../input/mouse';
import { INPUT_TUNING } from '../input/tuning';
import {
  CAMERA_LABELS,
  CAMERA_MODES,
  CameraRig,
  DEFAULT_FOV_DEG,
  frameAbovePanel,
  nextCameraMode,
} from '../render/cameras';
import type { CameraMode } from '../render/cameras';
import type { ReplayFrame } from '../ui/replayViewer';
import { FrameStats, formatFrameStats, writeFrameStats } from '../render/frameStats';
import { SnapshotBuffer } from '../render/interpolation';
import { ReplayFramer, type ReplayScene } from '../render/replayView';
import {
  DEFAULT_QUALITY_PRESET,
  QUALITY_PRESETS,
  renderSettingsFor,
  type RenderSettings,
} from '../render/quality';
import { createScenarioWorld, type ScenarioWorld } from '../render/roadMesh';
import {
  applyMaterialTier,
  DEFAULT_MATERIAL_TIER,
  type MaterialTier,
} from '../render/materials/tier';
import { FrameRenderer } from '../render/post';
import { createScenarioTrees, type ScenarioTrees } from '../render/trees';
import {
  applyRendererSettings,
  applySceneSettings,
  createRenderer,
  createWinterScene,
  focusSunOn,
  type WinterScene,
} from '../render/scene';
import { GENERIC_SEDAN_DIMENSIONS, SedanModel } from '../render/sedan';
import { CAR_NOSE_AHEAD, StopMarks, type StopMarkView } from '../render/stopMarks';
import type { DrillEntry, DrillPart } from '../scenarios/drills';
import { buildRoadGeometry, type RoadGeometry } from '../scenarios/geometry';
import { RUN_EVENT } from '../scenarios/run';
import { safeResetStart } from '../scenarios/safeReset';
import type { Scenario, StartState } from '../scenarios/types';
import { DrillPrompts } from '../ui/drillPrompts';
import { drillBrief, type DrillBrief } from '../ui/drillGuide';
import { DEFAULT_SPEED_UNIT, type SpeedUnit } from '../ui/units';
import { Hud } from '../ui/hud';
import { LowFrameRateMonitor } from '../ui/hudModel';
import type { Settings } from '../ui/storage';
import { STRINGS, type ErrorReason } from '../ui/strings';
import {
  isWorkerToMainMessage,
  PROTOCOL_VERSION,
  RECORD_LIMIT_REASON,
  type MainToWorkerMessage,
  type ReplayMessage,
  type RunEndMessage,
  type WorkerToMainMessage,
} from '../worker/protocol';
import { Texture, type WebGLRenderer } from 'three';

/** What the session tells the app shell. */
export interface SessionEvents {
  /** The run reached its end: a drill's end condition or time limit, or the recording limit. */
  onRunEnd: () => void;
  /**
   * A drill run's report (result, coach events, score, feedback), built from its replay just after
   * `onRunEnd`, for the post-run screen (#48).
   */
  onRunReport?: (report: DrillRunReport) => void;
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
  /** The ready hold began (true: the run waits for the start key) or ended (module doc). */
  onHold?: (holding: boolean) => void;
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

/** How long after the clock starts the start watch looks for frozen frames, ms (module doc). */
export const START_WATCH_MS = 1500;

/** The camera a new session starts with (R19: chase, as in the preview the owner drove). */
export const START_CAMERA: CameraMode = 'chase';

/** What draws a replay on the session's view: one frame per animation frame (src/ui/replayViewer.ts). */
export interface ReplayDriver {
  tick(dtS: number): ReplayFrame | null;
}

/** A drill part's decoded replay record, kept for the replay viewer (#49). */
export interface DrillPartReplay {
  partId: string;
  record: ReplayRecord;
}

/** Thrown by `createSession` when the browser cannot start WebGL. */
export class NoWebglError extends Error {}

export class DriveSession {
  readonly view: HTMLElement;
  readonly hud = new Hud();
  /** The drill's brief and its markers' prompts over the view (src/ui/drillPrompts.ts). */
  private readonly prompts = new DrillPrompts();
  /** The speed unit of the settings, for the instruction bar's speeds. */
  private speedUnit: SpeedUnit = DEFAULT_SPEED_UNIT;
  /** The low-frame-rate warning (spec 10), fed only while a run goes on the road. */
  private readonly frameRate = new LowFrameRateMonitor();
  /**
   * The frame-cost readout and its figures, with `perf` in the URL (module doc), or null. The
   * figures go on the view's data attributes (`data-fps`, `data-frame-ms`, ...).
   */
  private readonly perf: { stats: FrameStats; readout: HTMLElement; frames: number } | null;
  /** The road shows (no menu over it). */
  private onRoad = false;
  private readonly cameraLabel: HTMLElement;
  private readonly notice: HTMLElement;
  private readonly renderer: WebGLRenderer;
  /** Draws each frame, through the post-processing chain when the preset has one. */
  private readonly frameRenderer: FrameRenderer;
  private readonly winter: WinterScene;
  private readonly car: SedanModel;
  private readonly rig: CameraRig;
  private readonly keyboard: KeyboardTracker;
  private readonly mouse: MouseTracker;
  private readonly sampler: InputSampler;
  private bindings: InputBindings;
  /** The mouse steering mark: centre and full-lock ticks (shown on the road with mouse steering). */
  private readonly mouseMark: HTMLElement;
  private readonly feedback = new CarFeedback({ getGamepads: browserGetGamepads() });
  private readonly buffer = new SnapshotBuffer();
  private worker: Worker | null = null;
  private world: ScenarioWorld | null = null;
  /** The conifers around the loaded world (part of its group), and the materials' quality tier. */
  private trees: ScenarioTrees | null = null;
  private materialTier: MaterialTier = DEFAULT_MATERIAL_TIER;
  /** Share of the trees drawn (the quality preset's `treeDensity`). */
  private treeDensity = 1;
  private worldScenarioId: string | null = null;
  /** The quality preset's settings last applied (the world built next gets them too). */
  private renderSettings: RenderSettings | null = null;
  private runId = 0;
  /** A run is loaded and its clock goes (not paused, not ended). */
  private running = false;
  private lastS: number | undefined;
  /** What the worker's input smoothing showed in the newest snapshot of the run. */
  private inputDisplay: InputDisplay | null = null;
  private failed = false;
  /** The run reached its end: only a restart or a new scenario drives again. */
  private ended = false;
  /** The scenario loaded last, and its road geometries when free drive may reset on it. */
  private scenario: Scenario | null = null;
  /** The scoring options of the loaded drill. */
  private scoreOptions: Readonly<ScoreOptions> = {};
  /** The report of the last drill run, once its replay arrived. */
  private report: DrillRunReport | null = null;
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
  /** The decoded replay record of each part of the drill scored so far, in order. */
  private replays: DrillPartReplay[] = [];
  /** The stop marks drawn on the road (module doc, "Stop marks"). */
  private readonly stopMarks = new StopMarks();
  /** Where each part of the drill run so far stopped, against its own stop line. */
  private partStops: PartStop[] = [];
  /** The stop marks of the live run (none in free drive and in a drill's first part). */
  private liveMarks: StopMarkView[] = [];
  /** The replay shown instead of the live run, or null. */
  private replayDriver: ReplayDriver | null = null;
  /** The live camera, restored when a replay ends. */
  private liveCamera: CameraMode = START_CAMERA;
  /** Puts the replay's frames on the view (the same path as the `?replay` view). */
  private readonly replayFramer = new ReplayFramer();
  /**
   * A `start` or `resume` waiting for the scene's shaders and textures to be ready (`goWarm`):
   * its token (a newer `go`, `goWarm` or `pause` makes it stale) and which message it sends.
   */
  private warmToken = 0;
  private warming: 'start' | 'resume' | null = null;
  /** The world or the quality changed since the last warm-up: the next start or resume warms up. */
  private needsWarmUp = true;
  /** Counts the changes that call for a warm-up, so a warm-up begun before one is not trusted. */
  private sceneVersion = 0;
  /** A drill run waits at its start for the driver's start key (module doc, "The ready hold"). */
  private holding = false;
  /**
   * The start watch (module doc, "Start without a frozen screen"): when the clock last started
   * (`performance.now()`, ms), when a frame was last drawn since, and the longest gap so far.
   */
  private startWatch: { startedMs: number; lastMs: number; maxGapMs: number } | null = null;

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
    this.mouseMark = buildMouseMark();
    this.mouseMark.hidden = true;
    if (new URLSearchParams(window.location.search).has('perf')) {
      const readout = document.createElement('p');
      readout.className = 'perf-readout';
      readout.textContent = STRINGS.drive.perfWaiting;
      this.view.append(readout);
      this.perf = { stats: new FrameStats(), readout, frames: 0 };
    } else {
      this.perf = null;
    }
    this.view.append(
      this.hud.root,
      this.cameraLabel,
      this.prompts.root,
      this.notice,
      this.mouseMark,
    );

    try {
      this.renderer = createRenderer(canvas);
    } catch {
      throw new NoWebglError('WebGL unavailable');
    }
    this.winter = createWinterScene();
    this.frameRenderer = new FrameRenderer(this.renderer, this.winter);
    const dims = GENERIC_SEDAN_DIMENSIONS;
    this.car = new SedanModel(dims);
    this.winter.scene.add(
      this.car.root,
      this.car.contactShadow,
      this.car.effects.group,
      this.stopMarks.group,
    );
    this.rig = new CameraRig(this.winter.camera, dims, START_CAMERA);

    // Input: the merged keyboard, gamepad and mouse layer, with the driver's bindings. The aids
    // follow the scenario (the worker applies the scenario's switches anyway, since the driver may
    // not change them).
    this.bindings = settings.bindings;
    this.keyboard = new KeyboardTracker(window, this.bindings, document);
    this.mouse = new MouseTracker(window, () => {
      const r = this.view.getBoundingClientRect();
      return { left: r.left, width: r.width };
    });
    this.sampler = new InputSampler({
      keyboard: this.keyboard,
      getGamepads: browserGetGamepads(),
      mouse: () => this.mouse.frame(),
      bindings: this.bindings,
      aids: { abs: true, tcs: true, esc: true },
      post: (message) => this.send(message),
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
    // Warms the car's materials on the home screen, so the first drive has less to compile.
    void this.warmUp().catch(() => undefined);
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

  /**
   * Applies the driver's settings: quality preset, field of view per camera, speed unit, key
   * bindings and mouse steering.
   */
  applySettings(settings: Settings): void {
    if (!bindingsEqual(settings.bindings, this.bindings)) {
      this.bindings = settings.bindings;
      this.keyboard.setBindings(this.bindings);
      this.sampler.setBindings(this.bindings);
    }
    this.mouse.setEnabled(settings.mouseSteering);
    this.showMouseMark();
    const render = renderSettingsFor(settings.quality, window.devicePixelRatio);
    this.renderSettings = render;
    applySceneSettings(this.winter, render, this.renderer);
    applyRendererSettings(this.renderer, render);
    this.frameRenderer.apply(render);
    this.world?.applySettings(render);
    this.car.setContactShadow(render.contactShadow);
    this.car.applyQuality(render);
    this.materialTier = render.materialTier;
    if (this.world) applyMaterialTier(this.world.group, this.materialTier);
    this.treeDensity = render.treeDensity;
    this.trees?.setDensity(this.treeDensity);
    this.trees?.setDetailDistance(render.treeDetailDistance);
    // Settings open only from home or the pause menu: the next start or resume compiles first.
    this.invalidateWarm();
    for (const mode of CAMERA_MODES)
      this.rig.setFovFor(mode, settings.fieldOfViewDeg[mode] ?? DEFAULT_FOV_DEG[mode]);
    this.hud.setSpeedUnit(settings.speedUnit);
    this.speedUnit = settings.speedUnit;
    this.feedback.applySettings(settings);
    this.resize();
  }

  /**
   * Loads `scenario` and starts driving it; a drill's runs are scored with `scoreOptions` (the
   * drill registry's). Call from a click or key press (audio starts).
   */
  drive(scenario: Scenario, scoreOptions: Readonly<ScoreOptions> = {}): void {
    this.drill = null;
    this.load(scenario, scoreOptions);
  }

  /**
   * Loads a drill and starts its first part, its runs scored with the drill's options. Call from a
   * click or key press (audio starts).
   */
  driveDrill(drill: DrillEntry): void {
    this.drill = drill;
    this.load(drill.scenario, drill.scoreOptions);
    this.startDrill();
  }

  /** The decoded replays of the drill's parts scored so far (empty in free drive). */
  get drillReplays(): readonly DrillPartReplay[] {
    return this.replays;
  }

  /**
   * Shows `driver`'s frames on the view instead of the live run, with its camera, until
   * `stopReplay`. Only for a run that has ended: nothing is sent to the worker.
   */
  startReplay(driver: ReplayDriver): void {
    if (this.replayDriver === null) this.liveCamera = this.rig.mode;
    this.replayDriver = driver;
    this.showStopMarks(this.replayMarks());
    this.replayFramer.reset();
    this.rig.snap();
  }

  /** Back to the live view after `startReplay`, with the driver's camera. */
  stopReplay(): void {
    if (this.replayDriver === null) return;
    this.replayDriver = null;
    this.showStopMarks(this.liveMarks);
    this.rig.setMode(this.liveCamera);
    this.rig.snap();
    this.world?.objects.restore();
    this.replayFramer.reset();
    this.resize();
  }

  /** The result of the last drill once it is over, or null (still running, or free drive). */
  get drillResult(): DrillResult | null {
    return this.result;
  }

  private load(scenario: Scenario, scoreOptions: Readonly<ScoreOptions>): void {
    this.feedback.unlock();
    this.cancelReset();
    this.endHold();
    this.showWorld(scenario);
    this.scenario = scenario;
    this.scoreOptions = scoreOptions;
    this.clearStopMarks();
    const freeDrive = scenario.kind === 'freeDrive';
    this.geometries =
      freeDrive && scenario.run.endConditions.length > 0
        ? scenario.roads.map(buildRoadGeometry)
        : [];
    this.sampler.setAids(scenario.start.aids);
    this.send({
      type: 'loadScenario',
      v: PROTOCOL_VERSION,
      scenario,
      runId: this.newRun(),
      // Free drive never ends at the recording cap (R32).
      ...(freeDrive ? { recordLimit: 'continue' as const } : {}),
    });
    this.prompts.startRun(scenario, this.partBrief(0));
    // A drill waits for the start key (the ready hold). Free drive starts at once: `start` is
    // accepted before the start-state snapshot arrives (src/worker/protocol.ts, header), and the
    // clock starts once a new world's shaders are compiled (`goWarm`).
    if (this.drill) this.holdForStart();
    else this.goWarm('start');
  }

  /**
   * Back to the start of the loaded scenario: free drive drives again at once, a drill waits at its
   * first part's start for the start key (the ready hold).
   */
  restart(): void {
    this.feedback.unlock();
    this.cancelReset();
    this.cancelWarm();
    this.endHold();
    this.send({ type: 'reset', v: PROTOCOL_VERSION, runId: this.newRun() });
    this.clearStopMarks();
    if (this.scenario) this.prompts.startRun(this.scenario, this.partBrief(0));
    // The loaded scenario's start is the drill's first part's (src/scenarios/drills.ts).
    if (this.drill) {
      this.holdForStart();
      this.startDrill();
    } else {
      this.goWarm('start');
    }
  }

  /** Whether the run waits at its start for the start key (the ready hold). */
  get waitingForStart(): boolean {
    return this.holding;
  }

  /**
   * Ends the ready hold and starts the run (the start key: Space, or A on a gamepad). Returns
   * whether a run was waiting. Call from a key or button press (audio starts).
   */
  startHeld(): boolean {
    if (!this.holding || this.failed || this.replayDriver !== null) return false;
    this.endHold();
    this.feedback.unlock();
    this.goWarm('start');
    return true;
  }

  /**
   * The ready hold: the run is loaded or reset (the worker waits for `start`), and it stays so
   * until `startHeld`. The scene compiles meanwhile, so the start that follows is quick.
   */
  private holdForStart(): void {
    this.cancelWarm();
    this.awaitingStart = false;
    this.setRunning(false);
    this.ended = false;
    this.notice.hidden = true;
    this.holding = true;
    this.prompts.setReady(true);
    this.events.onHold?.(true);
    if (this.needsWarmUp) {
      const version = this.sceneVersion;
      const done = (): void => {
        if (version === this.sceneVersion) this.needsWarmUp = false;
      };
      this.warmUp().then(done, () => undefined);
    }
  }

  /** Leaves the ready hold, if the run was in it, without starting anything. */
  private endHold(): void {
    if (!this.holding) return;
    this.holding = false;
    this.prompts.setReady(false);
    this.events.onHold?.(false);
  }

  /** The world or the quality changed: the next start or resume compiles first (`goWarm`). */
  private invalidateWarm(): void {
    this.needsWarmUp = true;
    this.sceneVersion += 1;
  }

  /** The instruction bar's brief of the drill's part `index` (none in free drive). */
  private partBrief(index: number): DrillBrief | null {
    return this.drill ? drillBrief(this.drill, index, this.speedUnit) : null;
  }

  /** The drill starts over at its first part, on the run just started. */
  private startDrill(): void {
    const drill = this.drill as DrillEntry;
    this.drillPart = 0;
    this.drillParts = [];
    this.replays = [];
    this.partOfRun.clear();
    this.partOfRun.set(this.runId, 0);
    this.result = null;
    this.events.onDrillPart?.((drill.parts[0] as DrillPart).id);
  }

  /** Stops the simulation clock (pause menu, menus, hidden tab). */
  pause(): void {
    // A reset waiting for its delay goes ahead now; the new run starts on `resume`.
    if (this.resetTimer !== null) this.applyReset(false);
    // A start waiting for its warm-up goes on `resume`; a waiting resume is simply dropped.
    if (this.warming === 'start') this.awaitingStart = true;
    this.cancelWarm();
    if (this.running) this.send({ type: 'pause', v: PROTOCOL_VERSION });
    this.setRunning(false);
    this.keyboard.releaseAll();
  }

  /** The report of the last drill run, or null (none yet, a new run started, free drive). */
  get lastRunReport(): DrillRunReport | null {
    return this.report;
  }

  /** Whether the last run reached its end (`onRunEnd`). */
  get runEnded(): boolean {
    return this.ended;
  }

  /**
   * Restarts the simulation clock after `pause`; does nothing once the run has ended. A run in its
   * ready hold stays there: only the start key starts it.
   */
  resume(): void {
    if (this.ended || this.holding) return;
    this.feedback.unlock();
    // The worker restarts the input smoothing at `start` and `resume`.
    if (this.awaitingStart) {
      this.awaitingStart = false;
      this.goWarm('start');
      return;
    }
    this.goWarm('resume');
  }

  /**
   * `go(type)` once the scene can be drawn without compiling (`warmUp`), or at once when nothing
   * changed since the last warm-up. The screen may freeze before the clock starts, never after.
   */
  private goWarm(type: 'start' | 'resume'): void {
    this.cancelWarm();
    if (!this.needsWarmUp) {
      this.go(type);
      return;
    }
    const token = this.warmToken;
    this.warming = type;
    const go = (): void => {
      if (token !== this.warmToken || this.failed) return;
      this.needsWarmUp = false;
      this.go(type);
    };
    this.warmUp().then(go, go);
  }

  /** Drops a waiting `goWarm`. */
  private cancelWarm(): void {
    this.warmToken += 1;
    this.warming = null;
  }

  /**
   * Compiles every material of the scene (the world, the trees, the car) without blocking where
   * the browser can (KHR_parallel_shader_compile), uploads their textures, then draws one frame,
   * which also builds the shadow programs, and waits until the GPU has shown it. Nothing here
   * reads or writes the physics.
   */
  private async warmUp(): Promise<void> {
    const { scene, camera } = this.winter;
    await this.renderer.compileAsync(scene, camera);
    scene.traverse((object) => {
      const material = (object as { material?: unknown }).material;
      for (const m of Array.isArray(material) ? material : [material]) {
        if (m === null || typeof m !== 'object') continue;
        for (const value of Object.values(m as Record<string, unknown>))
          if (value instanceof Texture) this.renderer.initTexture(value);
      }
    });
    // Through the post-processing chain, when there is one, so its programs compile here too.
    this.frameRenderer.render();
    // The GPU may still be compiling and drawing that frame: two animation frames later it is done.
    await nextFrame();
    await nextFrame();
  }

  /**
   * Posts the devices as they are now, then `start` or `resume`, and samples them from now on
   * until the run stops.
   */
  private go(type: 'start' | 'resume'): void {
    this.cancelWarm();
    const nowMs = performance.now();
    this.startWatch = { startedMs: nowMs, lastMs: nowMs, maxGapMs: 0 };
    delete this.view.dataset['startMaxGapMs'];
    this.sampler.stop();
    this.sampler.start();
    this.send({ type, v: PROTOCOL_VERSION });
    this.setRunning(true);
  }

  /** Shows or hides the HUD and camera hint (on the road or in a menu). */
  setOnRoad(onRoad: boolean): void {
    this.onRoad = onRoad;
    this.hud.root.hidden = !onRoad;
    this.prompts.setOnRoad(onRoad);
    this.cameraLabel.hidden = !onRoad;
    this.notice.hidden = !(onRoad && (this.ended || this.resetTimer !== null));
    this.showMouseMark();
    this.syncFeedback();
  }

  private showMouseMark(): void {
    this.mouseMark.hidden = !(this.onRoad && this.mouse.isEnabled);
    this.view.classList.toggle('mouse-steering', this.onRoad && this.mouse.isEnabled);
  }

  cycleCamera(): void {
    this.rig.setMode(nextCameraMode(this.rig.mode));
    this.showCamera();
  }

  private setRunning(running: boolean): void {
    this.running = running;
    if (!running) this.sampler.stop();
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
    this.report = null;
    this.buffer.startRun(this.runId);
    this.rig.snap();
    this.inputDisplay = null;
    this.feedback.newRun();
    this.hud.setRunningSlow(false);
    this.hud.reset();
    // Knocked-away cones come back with a new run (owner-review R22), and the tracks go.
    this.world?.objects.restore();
    this.car.effects.clear();
    return this.runId;
  }

  private showWorld(scenario: Scenario): void {
    if (this.worldScenarioId === scenario.id) return;
    if (this.world) {
      this.winter.scene.remove(this.world.group);
      this.world.dispose();
      this.trees?.dispose();
    }
    this.world = createScenarioWorld(scenario, {}, this.renderSettings ?? undefined);
    const trees = createScenarioTrees(scenario, this.world.terrain);
    this.world.group.add(trees.group);
    this.trees = trees;
    trees.setDensity(this.treeDensity);
    trees.setDetailDistance(
      this.renderSettings?.treeDetailDistance ??
        QUALITY_PRESETS[DEFAULT_QUALITY_PRESET].treeDetailDistance,
    );
    applyMaterialTier(this.world.group, this.materialTier);
    this.winter.scene.add(this.world.group);
    this.invalidateWarm();
    // The placeholder ground stays as a far snowfield, just under the lowest terrain.
    this.winter.ground.position.y = this.world.minY - 0.5;
    this.worldScenarioId = scenario.id;
  }

  /** Stops the session; `detail` is developer-facing and goes to the console only. */
  private fail(reason: ErrorReason, detail: string): void {
    if (this.failed) return;
    this.failed = true;
    this.running = false;
    this.sampler.stop();
    this.syncFeedback();
    console.error(`Winter Driving: ${detail}`);
    this.events.onError(reason);
  }

  private onMessage(message: WorkerToMainMessage): void {
    switch (message.type) {
      case 'snapshot': {
        // Every snapshot of the run feeds the aid lights, not only those a frame displays.
        if (!this.buffer.pushMessage(message, performance.now() / 1000)) return;
        if (message.inputDisplay) this.inputDisplay = message.inputDisplay;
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
        this.prompts.clear();
        if (this.scenario?.kind === 'freeDrive') {
          this.beginReset(message.reason);
          return;
        }
        if (this.beginNextPart(message)) return;
        this.running = false;
        this.sampler.stop();
        this.syncFeedback();
        this.ended = true;
        this.notice.textContent =
          message.reason === RECORD_LIMIT_REASON
            ? STRINGS.drive.recordingLimit
            : STRINGS.drive.drillEnded;
        this.notice.hidden = false;
        this.events.onRunEnd();
        return;
      case 'replay':
        // A drill's part runs are matched by run id (`scorePart`); any other drill run by the
        // current one.
        if (this.drill) this.scorePart(message);
        else if (message.runId === this.runId) this.onReplay(message.record);
        return;
      case 'runEvent':
        if (message.runId !== this.runId) return;
        // A cone the car hit leaves the world until the run is reset (owner-review R22).
        if (message.kind === RUN_EVENT.collision)
          this.world?.objects.knockAway(message.value ?? -1);
        this.prompts.runEvent(message.kind, message.time, message.value);
        return;
      case 'error':
        this.fail('workerError', `${message.code}: ${message.message}`);
        return;
      default:
        // ready: handled by `boot`.
        return;
    }
  }

  /** A drill run's replay: its report, for the post-run screen (#48). */
  private onReplay(record: ArrayBuffer): void {
    const scenario = this.scenario;
    if (scenario?.kind !== 'drill') return;
    const built = drillRunReport({ scenario, scoreOptions: this.scoreOptions }, record);
    if (!built.ok) {
      // A report is coaching, not driving: the run already ended, so the session goes on.
      console.error(`Winter Driving: no report for the run: ${built.message}`);
      return;
    }
    this.report = built.report;
    this.events.onRunReport?.(built.report);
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
    this.sampler.stop();
    this.syncFeedback();
    // Where this part's car stopped (the run's last snapshot is its end state), for the marks of
    // the parts that follow.
    const end = this.buffer.newest;
    const stop =
      end === undefined
        ? null
        : partStop(drill, this.drillPart, this.world?.geometries ?? [], end, CAR_NOSE_AHEAD);
    if (stop !== null) this.partStops.push(stop);
    this.pendingReset = { ...next.start, aids: { ...next.start.aids } };
    this.pendingPart = this.drillPart + 1;
    this.notice.textContent = STRINGS.drillRun.nextPart[next.id] ?? STRINGS.drillRun.nextPartOther;
    this.notice.hidden = !this.onRoad;
    this.resetTimer = setTimeout(() => this.applyReset(true), RESET_DELAY_MS);
    return true;
  }

  /**
   * Reports a drill part's replay (it follows the part's `runEnd`) with the shared run report
   * (src/coach/drillResult.ts, `reportDrillPart`), and scores the drill once it is over. The part's
   * report is the run's report (`lastRunReport`, `onRunReport`), as for any drill run. A replay
   * that cannot be read or scored leaves the drill without a result: the detail goes to the
   * console, and the drive goes on (W10).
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
      console.error(`Winter Driving: no report for the drill part: ${decoded.error.message}`);
      return;
    }
    const built = reportDrillPart(drill, index, decoded.record);
    if (!built.ok) {
      console.error(`Winter Driving: no report for the drill part: ${built.message}`);
      return;
    }
    if (message.runId === this.runId) {
      this.report = built.part.report;
      this.events.onRunReport?.(built.part.report);
    }
    this.drillParts.push(built.part);
    this.replays.push({ partId: built.part.partId, record: decoded.record });
    if (nextDrillPart(drill, this.drillParts) !== null) return;
    this.result = drillResult(drill, this.drillParts);
    // A drill of several stops shows their distances side by side in the end notice (R38).
    const distances = stoppingDistancesLine(this.result);
    if (distances !== null && this.ended && message.runId === this.runId) {
      this.notice.textContent = `${distances} ${STRINGS.drive.drillEnded}`;
    }
    this.events.onDrillResult?.(this.result);
  }

  /**
   * A free-drive run ended (see the file header): hold the view with the notice, then reset to
   * the safe point (or the start).
   */
  private beginReset(endReason: string): void {
    const scenario = this.scenario as Scenario;
    this.running = false;
    this.sampler.stop();
    this.syncFeedback();
    const reason: ResetReason =
      endReason === 'leftRoad' || endReason === 'collision' ? endReason : 'endOfRoad';
    const aids = this.sampler.aids;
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
    // The worker restarts the input smoothing with the new run, as at `resume`: steering or
    // throttle held from the slide starts again from centre and released, so the reset run
    // begins like a fresh start.
    this.send({ type: 'reset', v: PROTOCOL_VERSION, runId: this.newRun(), start });
    // A later part of a drill shows its own brief ("Part 2 of 2: ..."); a free-drive reset none.
    if (this.scenario)
      this.prompts.startRun(this.scenario, part === null ? null : this.partBrief(part));
    if (part !== null && this.drill) {
      this.drillPart = part;
      // The earlier parts' stops across this part's lane (module doc, "Stop marks").
      this.liveMarks = this.markViews(stopMarksOnLane(this.drill, part, this.partStops));
      this.showStopMarks(this.liveMarks);
      this.partOfRun.set(this.runId, part);
      this.events.onDrillPart?.((this.drill.parts[part] as DrillPart).id);
      // A drill's next part waits for the start key, as its first part did (the ready hold).
      this.holdForStart();
    } else if (drive) {
      this.go('start');
    } else {
      this.awaitingStart = true;
    }
    this.notice.hidden = true;
  }

  /** No stop marks, and no stops remembered (a new scenario, a restart). */
  private clearStopMarks(): void {
    this.partStops = [];
    this.liveMarks = [];
    this.showStopMarks([]);
  }

  /** Draws `marks` on the road, and lists their parts on the view (`data-stop-marks`). */
  private showStopMarks(marks: readonly StopMarkView[]): void {
    this.stopMarks.set(marks, this.world?.geometries ?? []);
    const parts = this.stopMarks.partIds;
    if (parts.length > 0) this.view.dataset['stopMarks'] = parts.join(' ');
    else delete this.view.dataset['stopMarks'];
  }

  /** The marks with their signs' texts. */
  private markViews(marks: readonly StopMark[]): StopMarkView[] {
    const S = STRINGS.drillRun;
    return marks.map((m) => ({
      ...m,
      label: S.stopMark.label(S.partName[m.partId] ?? m.partId),
      detail: S.stopMark.detail(m.pastLine),
    }));
  }

  /** The marks of the replay: each part's stop, from its record's last state, on the other lanes. */
  private replayMarks(): StopMarkView[] {
    const drill = this.drill;
    if (drill === null) return [];
    const stops: PartStop[] = [];
    for (const replay of this.replays) {
      const index = drill.parts.findIndex((p) => p.id === replay.partId);
      const end = replay.record.snapshots[replay.record.snapshots.length - 1];
      if (index < 0 || end === undefined) continue;
      const stop = partStop(drill, index, this.world?.geometries ?? [], end, CAR_NOSE_AHEAD);
      if (stop !== null) stops.push(stop);
    }
    return this.markViews(replayStopMarks(drill, stops));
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
    this.frameRenderer.setSize(width, height);
    // A replay frames the road above its panel (`frameAbovePanel`); the live view uses it all.
    frameAbovePanel(this.winter.camera, width, height, this.replayFramer.coveredPx);
  };

  /** The frame loop: interpolated state in, draw (the input goes out on its own timer). */
  private readonly frame = (timeMs: number): void => {
    const began = this.perf ? performance.now() : 0;
    const nowS = timeMs / 1000;
    const dtS = this.lastS === undefined ? 0 : nowS - this.lastS;
    this.lastS = nowS;
    if (this.replayDriver !== null) {
      this.drawReplay(this.replayDriver, dtS);
      requestAnimationFrame(this.frame);
      return;
    }
    const state = this.buffer.sample(nowS);
    // Time in a menu, paused or after the run's end never counts toward the warning.
    if (this.running && this.onRoad) this.hud.setLowFrameRate(this.frameRate.frame(dtS));
    else {
      this.frameRate.reset();
      this.hud.setLowFrameRate(false);
    }
    if (state && this.world) {
      this.car.applyVehicleState(state);
      this.car.effects.update(state);
      focusSunOn(this.winter, state.position);
      this.rig.update(state, dtS);
      this.car.setDriverView(this.rig.mode === 'driver');
      this.trees?.update(this.winter.camera);
      this.hud.update(state, this.inputDisplay);
      this.prompts.update(state.time);
      const renderBegan = this.perf ? performance.now() : 0;
      this.frameRenderer.render();
      if (this.perf) this.recordFrameCost(this.perf, dtS, began, renderBegan);
      this.watchStart();
    }
    requestAnimationFrame(this.frame);
  };

  /**
   * The start watch (module doc): the longest time without a drawn frame in the first
   * `START_WATCH_MS` after the clock started, on the view's `data-start-max-gap-ms`.
   */
  private watchStart(): void {
    const watch = this.startWatch;
    if (watch === null) return;
    const nowMs = performance.now();
    if (!this.running) {
      this.startWatch = null;
      return;
    }
    watch.maxGapMs = Math.max(watch.maxGapMs, nowMs - watch.lastMs);
    watch.lastMs = nowMs;
    this.view.dataset['startMaxGapMs'] = watch.maxGapMs.toFixed(0);
    if (nowMs - watch.startedMs >= START_WATCH_MS) this.startWatch = null;
  }

  /**
   * Records one drawn frame's cost (`?perf`, module doc): only while a run goes on the road, so the
   * figures are those of driving, not of a menu or a pause.
   */
  private recordFrameCost(
    perf: NonNullable<DriveSession['perf']>,
    dtS: number,
    began: number,
    renderBegan: number,
  ): void {
    if (!this.running || !this.onRoad) {
      perf.stats.reset();
      return;
    }
    const ended = performance.now();
    perf.stats.record(dtS > 0 ? dtS : undefined, ended - began, ended - renderBegan);
    const summary = perf.stats.summary();
    // Refreshed twice a second at 60 fps, so the readout stays legible.
    if (summary && perf.frames++ % 30 === 0) {
      const { calls, triangles } = this.renderer.info.render;
      writeFrameStats(this.view, summary, { calls, triangles });
      perf.readout.textContent = formatFrameStats(summary, { calls, triangles });
    }
  }

  /** What the replay's frames are put on: this view, its car, camera and current objects. */
  private get replayScene(): ReplayScene {
    return {
      rig: this.rig,
      car: this.car,
      winter: this.winter,
      objects: this.world?.objects ?? null,
      reframe: () => this.resize(),
    };
  }

  /** Draws the replay's frame: the recorded state, its camera, the cones hit by then. */
  private drawReplay(driver: ReplayDriver, dtS: number): void {
    this.frameRate.reset();
    const frame = driver.tick(dtS);
    if (frame === null || !this.world) return;
    this.replayFramer.apply(this.replayScene, frame, dtS);
    this.trees?.update(this.winter.camera);
    this.frameRenderer.render();
  }
}

/** Resolves on the next animation frame. */
function nextFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

/**
 * The mouse steering mark: a strip along the bottom of the view with a tick at the centre (straight
 * ahead) and one at each full-lock position (`INPUT_TUNING.mouse.fullLockShareOfHalfWidth`).
 */
function buildMouseMark(): HTMLElement {
  const mark = document.createElement('div');
  mark.className = 'mouse-mark';
  mark.dataset['testid'] = 'mouse-centre';
  mark.title = STRINGS.drive.mouseCentre;
  mark.setAttribute('role', 'img');
  mark.setAttribute('aria-label', STRINGS.drive.mouseCentre);
  const share = INPUT_TUNING.mouse.fullLockShareOfHalfWidth;
  for (const [cls, leftPct] of [
    ['mouse-mark-lock', 50 - 50 * share],
    ['mouse-mark-centre', 50],
    ['mouse-mark-lock', 50 + 50 * share],
  ] as const) {
    const tick = document.createElement('span');
    tick.className = cls;
    tick.style.left = `${leftPct}%`;
    mark.append(tick);
  }
  return mark;
}
