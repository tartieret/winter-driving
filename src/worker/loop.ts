/**
 * The physics worker's loop (docs/spec.md, sections 2, 5 and 8.3; protocol in ./protocol.ts):
 * message handling, the fixed-step run, live snapshots and the replay recorder.
 *
 * Pure logic with its time source, message sink and world factory injected, so it runs in Vitest
 * with a fake clock exactly as in the worker (`./physics.worker.ts` is only the wiring). The
 * physics never reads the clock: the clock only decides how many fixed steps to run now
 * (`StepClock`), and the steps themselves are the same whatever the timing (Product Rule 4).
 *
 * Input timing (Product Rule 4, docs/decisions.md W16). While a run goes, each `input` is queued
 * for the step it is due at: its `sampledAtMs`, converted to the worker's clock with the two
 * threads' `timeOrigin`s, plus `INPUT_LATENCY_MS`, mapped onto simulation time (the wall time
 * at `start` or `resume` is the simulation's time then, and time the clock drops while catching
 * up moves the mapping on). The same input samples then give the same steps whatever the frame
 * rate that delivered them and whatever the timer's rhythm, as long as each arrives before its
 * step runs. An input is never due later than its arrival plus the latency, so a wrong time
 * origin cannot freeze the controls. One that arrives later is applied from the next step, never
 * retroactively, and counted (`lateInputCount`, and a `lateInputs` run event at the end of the
 * run). Without the main thread's `timeOriginMs` (an older main thread), the latest input applies
 * from the next step.
 *
 * Device input (owner review R45). The app posts the driver's devices raw (`deviceInput`: key
 * events, and the gamepad and mouse every 4 ms), queued the same way. Each step then runs the
 * input smoothing (`InputSmoother`, src/input/smoother.ts) for one step on simulation time, with
 * the speed of the state it steps from, on the device state due at that step: the keyboard ramps
 * and the speed-sensitive steering range no longer depend on the frame rate. The smoother
 * restarts at each run's start and at `resume`. The snapshot carries what the smoothing showed
 * (`inputDisplay`) for the HUD.
 *
 * Each step, in order:
 * 1. Take the queued inputs due at this step, and record the applied input (quantised as the
 *    replay stores it, so the recorded input is exactly the one the physics used:
 *    src/coach/replay.ts).
 * 2. `stepVehicle` with that input, `VEHICLE_STEP` and the Rapier ground, then the body's contacts
 *    with the scenario's objects (`BodyCollisions`, ./world/carCollisions.ts: impulses in the
 *    vehicle model, spec 6.3). Each object the body starts touching goes to the run monitor as a
 *    `CollisionEvent`.
 * 3. Ask the run monitor whether the run is over (the scenario's run rules, `ScenarioRunMonitor`
 *    in ./runRules.ts), and end it at `MAX_RECORDED_STEPS` (or, with `recordLimit` 'continue',
 *    stop recording there and drive on: free drive). Post and record the run events the
 *    monitor reports (marker crossings, collisions, the end condition met: src/scenarios/run.ts).
 * 4. On a snapshot step (60 Hz of simulation time, and the last step): encode the state, check
 *    every value is finite, record it and post it as a `snapshot`.
 * 5. At the end: `runEnd`, then the encoded `replay`, both transferred buffers, never shared (W8).
 *
 * `start` posts a `runStart` run event (time 0) before the first step.
 *
 * Aid switches: when the scenario does not let the driver change the aids
 * (`StartState.driverMayChangeAids` false), the applied input carries the scenario's switches
 * whatever the main thread sends. The drill sets the car's equipment; nothing else of the input is
 * touched (Product Rule 2).
 */

import { INPUT_TUNING, type InputTuning } from '../input/tuning';
import type { InputDisplay } from '../input/mapping';
import { InputSmoother, NEUTRAL_DEVICE_FRAME, type DeviceFrame } from '../input/smoother';
import type { DriverAids } from '../physics/aids/hook';
import type { GroundQuery } from '../physics/ground';
import type { AidSwitches, DriverInput, VehicleState } from '../physics/types';
import { stepVehicle, VEHICLE_STEP, type Vehicle } from '../physics/vehicle';
import type { VehicleParams } from '../physics/vehicles/params';
import { createDriverAids as createAidsComposite } from '../physics/aids/driverAids';
import { SEDAN } from '../physics/vehicles/sedan';
import { quantiseInput, type SnapshotPrecision } from '../coach/replay';
import type { RoadGeometry } from '../scenarios/geometry';
import type { Scenario, StartState } from '../scenarios/types';
import { formatScenarioErrors, validateScenario } from '../scenarios/validate';
import { placeVehicle } from './placement';
import {
  isMainToWorkerMessage,
  isVersionMismatch,
  PROTOCOL_VERSION,
  RECORD_LIMIT_REASON,
  type DeviceInputMessage,
  type LoadScenarioMessage,
  type RecordLimitMode,
  type WorkerErrorCode,
  type WorkerToMainMessage,
} from './protocol';
import {
  encodeInto,
  isFiniteState,
  isSnapshotStep,
  MAX_RECORDED_STEPS,
  ReplayRecorder,
} from './recorder';
import { STATE_SLOT_COUNT } from './stateCodec';
import { STEP_MS, StepClock } from './stepClock';
import type { BodyCollisions, CollisionEvent } from './world/carCollisions';
import { createRapierWorld, loadRapier } from './world/rapierWorld';
import { ScenarioRunMonitor, type RunRulesContext } from './runRules';
import { RUN_EVENT } from '../scenarios/run';
import type { ReplayEvent } from '../coach/replay';

/**
 * The car's driver aids: the composite of ABS, TCS and ESC (`src/physics/aids/driverAids.ts`).
 */
export const createDriverAids = (): DriverAids => createAidsComposite(SEDAN);

/** What the loop needs of a scenario's world (`RapierWorld` in the worker). */
export interface LoopWorld {
  readonly ground: GroundQuery;
  readonly geometries: readonly RoadGeometry[];
  /** The car body's collisions with the objects (none: the body meets nothing). */
  readonly collisions?: BodyCollisions;
  free(): void;
}

/** Decides when a run is over. Called after every step with the new state. */
export interface RunMonitor {
  /** The end reason (`RunEndMessage.reason`), or null while the run goes on. */
  check(state: Readonly<VehicleState>): string | null;
  /**
   * The car's body started touching an object during the step about to be checked (spec 6.3). The
   * scenario runtime ends a drill on it; `state.collision` tells the same per step.
   */
  collision?(event: CollisionEvent): void;
  /**
   * The run events since the last call, in order; called after every `check`. The loop posts each
   * as a `runEvent` and records it in the replay.
   */
  takeEvents?(): ReplayEvent[];
}

/** The scenario runtime's run rules (./runRules.ts): the loop's default run monitor. */
export const scenarioRunMonitor = (scenario: Scenario, context: RunRulesContext): RunMonitor =>
  new ScenarioRunMonitor(scenario, context);

/**
 * The time limit of the scenario's run rules alone (spec 6.1), reason `timeLimit`, for tests that
 * need no other end condition. Counted in steps, so it does not depend on how the simulation time
 * sums.
 */
export function timeLimitMonitor(scenario: Scenario): RunMonitor {
  const limit = scenario.run.timeLimit;
  if (limit === null) return { check: () => null };
  const lastStep = Math.ceil(limit / VEHICLE_STEP - 1e-9);
  return { check: (state) => (state.step >= lastStep ? 'timeLimit' : null) };
}

/** End reason when a run reaches `MAX_RECORDED_STEPS` (defined in ./protocol.ts). */
export { RECORD_LIMIT_REASON };

/**
 * Fixed delay from an input's sampling to the simulation time it is applied at, ms (W16, owner
 * review R45). The app posts each sample as it takes it (a key event in its handler, the gamepad
 * and mouse in their 4 ms timer callback), never batched per frame, so a sample only needs to
 * cross to the worker and wait for its next timer tick: two worker timer periods (browsers clamp
 * nested timers to about 4 ms). An input that takes longer (a key event whose dispatch waited for
 * a long frame on the main thread) is applied late (see the module doc). A sampler that batches
 * the samples of a frame would need one frame more (V13 runs that case with 40 ms).
 */
export const INPUT_LATENCY_MS = 8;

export interface PhysicsLoopOptions {
  /** Wall-clock time, ms (`performance.now` in the worker). */
  now: () => number;
  /**
   * The origin of `now`, ms since the Unix epoch (`performance.timeOrigin` in the worker; default
   * 0). With the main thread's `timeOriginMs` it converts `sampledAtMs` to `now`'s clock.
   */
  timeOrigin?: number;
  /** Input latency, ms (default `INPUT_LATENCY_MS`). */
  inputLatencyMs?: number;
  /** The input smoothing's calibration for `deviceInput` (default `INPUT_TUNING`). */
  inputTuning?: InputTuning;
  /** Sends a message to the main thread, with the buffers to transfer. */
  post: (message: WorkerToMainMessage, transfer: Transferable[]) => void;
  /** Sets up the engine before `ready` (default: compile Rapier). */
  init?: () => Promise<void>;
  /** Builds the world of a validated scenario (default: `createRapierWorld`). */
  createWorld?: (scenario: Scenario) => Promise<LoopWorld>;
  /** The car's aids (default: `createDriverAids`). */
  createAids?: () => DriverAids;
  /** The end conditions of a run, built for each run (default: `scenarioRunMonitor`). */
  createRunMonitor?: (scenario: Scenario, context: RunRulesContext) => RunMonitor;
  /** The car (default: the sedan). */
  vehicle?: Readonly<VehicleParams>;
  /** Most steps a run records before it ends with `recordLimit` (default `MAX_RECORDED_STEPS`). */
  maxRecordedSteps?: number;
  /** Snapshot precision of the replay record (default 4; 8 for exact determinism tests). */
  replayPrecision?: SnapshotPrecision;
}

/** Where the loop is in the protocol's sequence (./protocol.ts, header). */
export type LoopPhase =
  'uninitialised' | 'idle' | 'loading' | 'waiting' | 'running' | 'paused' | 'ended';

const NEUTRAL: Omit<DriverInput, 'aids'> = { steer: 0, throttle: 0, brake: 0, handbrake: false };

/** An input waiting for its step. */
interface QueuedInput {
  /**
   * When it is due, ms on the worker's clock (`sampledAtMs` converted, plus the latency), or null
   * to apply it from the next step (no main thread time origin). Mapped onto a step only when the
   * steps reach it, so time dropped by the catch-up cap moves every queued input alike.
   */
  dueWallMs: number | null;
  /** An `input` message: the input as applied (quantised, aid switches per the scenario). */
  input?: DriverInput;
  /** A `deviceInput` message: the parts it updates. */
  device?: DeviceUpdate;
}

/** What a `deviceInput` message changes of the device state. */
type DeviceUpdate = Pick<DeviceInputMessage, 'keys' | 'devices' | 'aids'>;

/** Slack when rounding a due time up to a step, ms: absorbs float error at a step boundary. */
const DUE_EPSILON_MS = 1e-6;

export class PhysicsLoop {
  private readonly options: PhysicsLoopOptions;
  private readonly clock = new StepClock();
  private queue: Promise<void> = Promise.resolve();
  private phaseValue: LoopPhase = 'uninitialised';
  private runId = 0;
  private scenario: Scenario | null = null;
  private world: LoopWorld | null = null;
  private vehicle: Vehicle | null = null;
  private monitor: RunMonitor | null = null;
  private recorder: ReplayRecorder | null = null;
  /** The start state of the current run: the scenario's, or the one its `reset` carried. */
  private runStart: StartState | null = null;
  /** What the loaded scenario's runs do at the recording cap (`LoadScenarioMessage.recordLimit`). */
  private recordLimit: RecordLimitMode = 'end';
  /** The latest input from the main thread, as sent, or null before the first one. */
  private latest: DriverInput | null = null;
  /** The input the next steps apply (quantised, aid switches per the scenario). */
  private applied: DriverInput = quantiseInput({
    ...NEUTRAL,
    aids: { abs: true, tcs: true, esc: true },
  });
  /** Inputs waiting for their step while running, in step order. */
  private pending: QueuedInput[] = [];
  /** Whether the input comes as `deviceInput` (smoothed here) rather than `input`. */
  private deviceMode = false;
  /** The device state the steps smooth (`deviceInput`), the latest one due. */
  private devices: DeviceFrame = NEUTRAL_DEVICE_FRAME;
  /** The aid switches of the latest `deviceInput` due. */
  private deviceAids: AidSwitches = { abs: true, tcs: true, esc: true };
  private readonly smoother: InputSmoother;
  /** What the smoothing showed at the last step (`deviceInput`), for the snapshots. */
  private display: InputDisplay | null = null;
  /**
   * What to add to a main-thread `performance.now()` time to get the worker's `now()` time of the
   * same instant, ms, or null without the main thread's `timeOriginMs` (inputs then apply from the
   * next step).
   */
  private mainToWorkerMs: number | null = null;
  /** Worker wall time, ms, at which the simulation's time was 0 (see the module doc). */
  private wallAtSimZero = 0;
  private droppedSeen = 0;
  private late = 0;
  private reportedSlow = false;
  private readonly slots = new Float64Array(STATE_SLOT_COUNT);
  private readonly onCollision = (event: CollisionEvent): void => {
    this.monitor?.collision?.(event);
  };

  constructor(options: PhysicsLoopOptions) {
    this.options = options;
    this.smoother = new InputSmoother(options.inputTuning ?? INPUT_TUNING);
  }

  /** Inputs of the current run applied later than due (see the module doc). */
  get lateInputCount(): number {
    return this.late;
  }

  /** The current phase (for tests and diagnostics). */
  get phase(): LoopPhase {
    return this.phaseValue;
  }

  /**
   * Handles one message from the main thread. Messages are processed one at a time, in order (a
   * scenario load waits for its world); the promise settles when this one is done.
   */
  handle(data: unknown): Promise<void> {
    const done = this.queue.then(() => this.process(data));
    // A failure never blocks the messages after it.
    this.queue = done.catch(() => undefined);
    return done;
  }

  /**
   * Runs the steps the wall clock asks for. Call it often (every few ms) from a timer; it does
   * nothing unless a run is going.
   */
  tick(): void {
    if (this.phaseValue !== 'running') return;
    try {
      const steps = this.clock.advance(this.options.now());
      // Time dropped by the catch-up cap is time the simulation never runs: move the mapping on.
      const dropped = this.clock.droppedMs;
      this.wallAtSimZero += dropped - this.droppedSeen;
      this.droppedSeen = dropped;
      this.reportSlow();
      for (let i = 0; i < steps && this.phaseValue === 'running'; i++) this.step();
    } catch (error) {
      this.fail(error);
    }
  }

  // -------------------------------------------------------------------------------------------
  // Messages
  // -------------------------------------------------------------------------------------------

  private async process(data: unknown): Promise<void> {
    if (!isMainToWorkerMessage(data)) {
      if (isVersionMismatch(data)) {
        this.postError('versionMismatch', `expected protocol version ${PROTOCOL_VERSION}`);
      } else {
        this.postError('badMessage', 'message failed its type guard');
      }
      return;
    }
    try {
      if (data.type === 'init') {
        this.mainToWorkerMs =
          data.timeOriginMs === undefined
            ? null
            : data.timeOriginMs - (this.options.timeOrigin ?? 0);
        if (this.phaseValue === 'uninitialised') {
          await (this.options.init ?? loadRapier)();
          this.phaseValue = 'idle';
        }
        this.post({ type: 'ready', v: PROTOCOL_VERSION });
        return;
      }
      if (this.phaseValue === 'uninitialised') {
        // Inputs are held and `pause` and `resume` get no reply (./protocol.ts); the rest is
        // refused until `ready`.
        if (data.type === 'input') {
          this.latest = data.input;
          this.deviceMode = false;
        } else if (data.type === 'deviceInput') {
          this.deviceMode = true;
          this.applyDevice(data);
        } else if (data.type !== 'pause' && data.type !== 'resume') {
          this.postError('notReady', `"${data.type}" before init`);
        }
        return;
      }
      switch (data.type) {
        case 'loadScenario':
          await this.load(data);
          return;
        case 'reset':
          this.runId = data.runId;
          if (this.scenario === null) {
            this.postError('notReady', 'reset before a scenario is loaded');
            return;
          }
          if (data.start !== undefined) {
            const checked = validateScenario({ ...this.scenario, start: data.start });
            if (!checked.ok) {
              this.postError('invalidScenario', formatScenarioErrors(checked.errors));
              return;
            }
            this.prepareRun(checked.scenario.start);
          } else {
            this.prepareRun(this.scenario.start);
          }
          return;
        case 'start':
          this.start();
          return;
        case 'input':
          this.latest = data.input;
          this.deviceMode = false;
          if (this.phaseValue === 'running') {
            this.enqueue(data.sampledAtMs, { input: this.prepare(data.input) });
          } else this.updateApplied();
          return;
        case 'deviceInput': {
          this.deviceMode = true;
          const device: DeviceUpdate = { aids: data.aids };
          if (data.keys !== undefined) device.keys = data.keys;
          if (data.devices !== undefined) device.devices = data.devices;
          if (this.phaseValue === 'running') this.enqueue(data.sampledAtMs, { device });
          else this.applyDevice(device);
          return;
        }
        case 'pause':
          if (this.phaseValue === 'running') {
            this.phaseValue = 'paused';
            this.clock.stop();
            // Held inputs apply from the first step after `resume` (./protocol.ts): the device
            // updates in order, so the latest of each part holds.
            for (const queued of this.pending) if (queued.device) this.applyDevice(queued.device);
            this.pending = [];
            this.updateApplied();
          }
          return;
        case 'resume':
          if (this.phaseValue === 'paused') {
            this.phaseValue = 'running';
            // The smoothing starts again from centre and released pedals, as at a run's start.
            this.smoother.reset();
            this.startClock();
          }
          return;
      }
    } catch (error) {
      this.fail(error);
    }
  }

  private async load(message: LoadScenarioMessage): Promise<void> {
    this.runId = message.runId;
    this.phaseValue = 'loading';
    this.dropScenario();
    const validation = validateScenario(message.scenario);
    if (!validation.ok) {
      this.phaseValue = 'idle';
      this.postError('invalidScenario', formatScenarioErrors(validation.errors));
      return;
    }
    const scenario = validation.scenario;
    try {
      this.world = await (this.options.createWorld ?? createRapierWorld)(scenario);
      this.scenario = scenario;
      this.recordLimit = message.recordLimit ?? 'end';
      this.updateApplied();
      this.prepareRun(scenario.start);
    } catch (error) {
      this.dropScenario();
      this.phaseValue = 'idle';
      throw error;
    }
  }

  private dropScenario(): void {
    this.clock.stop();
    this.recorder = null;
    this.vehicle = null;
    this.monitor = null;
    this.scenario = null;
    this.world?.free();
    this.world = null;
  }

  /** Places the car at `start` and waits for `start` (after `loadScenario` or `reset`). */
  private prepareRun(start: StartState): void {
    const scenario = this.scenario as Scenario;
    const world = this.world as LoopWorld;
    this.phaseValue = 'loading';
    this.recorder = null;
    this.pending = [];
    this.smoother.reset();
    this.display = null;
    this.clock.reset();
    // The runId just changed: tell the new run the warning is down.
    if (this.reportedSlow) this.reportSlow();
    this.vehicle = placeVehicle(
      this.options.vehicle ?? SEDAN,
      start,
      world.geometries,
      world.ground,
      (this.options.createAids ?? createDriverAids)(),
    );
    this.runStart = start;
    world.collisions?.reset(this.vehicle);
    this.monitor = (this.options.createRunMonitor ?? scenarioRunMonitor)(scenario, {
      geometries: world.geometries,
      vehicle: this.options.vehicle ?? SEDAN,
      start: this.vehicle.state,
    });
    this.phaseValue = 'waiting';
    this.postSnapshot(this.encodeState(this.vehicle.state));
  }

  private start(): void {
    if (this.phaseValue !== 'waiting') {
      this.postError('notReady', `"start" while ${this.phaseValue}`);
      return;
    }
    const scenario = this.scenario as Scenario;
    const vehicle = this.vehicle as Vehicle;
    this.recorder = new ReplayRecorder(
      {
        scenarioId: scenario.id,
        scenarioFormatVersion: scenario.formatVersion,
        physicsStep: VEHICLE_STEP,
        start: this.runStart ?? scenario.start,
      },
      this.options.replayPrecision ?? 4,
    );
    this.recorder.recordSnapshot(this.encodeState(vehicle.state));
    this.late = 0;
    this.post({
      type: 'runEvent',
      v: PROTOCOL_VERSION,
      runId: this.runId,
      kind: RUN_EVENT.runStart,
      time: vehicle.state.time,
    });
    this.phaseValue = 'running';
    this.startClock();
  }

  /** Starts the clock and anchors simulation time to the wall clock (`start`, `resume`). */
  private startClock(): void {
    const now = this.options.now();
    this.clock.start(now);
    this.droppedSeen = this.clock.droppedMs;
    this.wallAtSimZero = now - (this.vehicle as Vehicle).state.step * STEP_MS;
  }

  /** Queues an input or a device update until it is due (see the module doc). */
  private enqueue(sampledAtMs: number, entry: Omit<QueuedInput, 'dueWallMs'>): void {
    if (this.mainToWorkerMs === null) {
      this.pending.push({ dueWallMs: null, ...entry });
      return;
    }
    const latency = this.options.inputLatencyMs ?? INPUT_LATENCY_MS;
    // A genuine input is never due later than its arrival plus the latency: the bound keeps a wrong
    // time origin (or a coarse, fingerprint-resistant clock) from holding the driver's inputs back.
    const dueWallMs = Math.min(
      sampledAtMs + this.mainToWorkerMs + latency,
      this.options.now() + latency,
    );
    // Keep the order of the due times; one due with a queued one comes after it and wins.
    let i = this.pending.length;
    while (i > 0 && ((this.pending[i - 1] as QueuedInput).dueWallMs ?? -Infinity) > dueWallMs) i--;
    this.pending.splice(i, 0, { dueWallMs, ...entry });
  }

  /** Updates the device state with the parts a `deviceInput` carries. */
  private applyDevice(update: DeviceUpdate): void {
    this.deviceAids = update.aids;
    if (update.keys === undefined && update.devices === undefined) return;
    this.devices = {
      keyboard: update.keys ?? this.devices.keyboard,
      gamepad: update.devices ? update.devices.gamepad : this.devices.gamepad,
      mouse: update.devices ? update.devices.mouse : this.devices.mouse,
      pageActive: update.devices ? update.devices.pageActive : this.devices.pageActive,
    };
  }

  /**
   * Takes the queued inputs due at or before `step` (`state.step` before stepping): the last one
   * becomes the applied input. One due at an earlier step arrived after its step ran (or the
   * catch-up cap dropped its time): it applies now, and counts as late.
   */
  private takeDueInputs(step: number): void {
    const pending = this.pending;
    while (pending.length > 0) {
      const head = pending[0] as QueuedInput;
      if (head.dueWallMs !== null) {
        const simMs = head.dueWallMs - this.wallAtSimZero;
        const dueStep = Math.ceil(simMs / STEP_MS - DUE_EPSILON_MS);
        if (dueStep > step) return;
        if (dueStep < step) this.late += 1;
      }
      if (head.input) this.applied = head.input;
      if (head.device) this.applyDevice(head.device);
      pending.shift();
    }
  }

  private updateApplied(): void {
    const start = this.scenario?.start;
    const raw: DriverInput = this.latest ?? { ...NEUTRAL, aids: start?.aids ?? this.applied.aids };
    this.applied = this.prepare(raw);
  }

  /** The input as the steps apply it: aid switches per the scenario, quantised. */
  private prepare(raw: DriverInput): DriverInput {
    const start = this.scenario?.start;
    const fixedAids = start !== undefined && !start.driverMayChangeAids;
    return quantiseInput(fixedAids ? { ...raw, aids: { ...start.aids } } : raw);
  }

  // -------------------------------------------------------------------------------------------
  // Steps
  // -------------------------------------------------------------------------------------------

  private step(): void {
    const vehicle = this.vehicle as Vehicle;
    this.takeDueInputs(vehicle.state.step);
    if (this.deviceMode) {
      // One step of the input smoothing, on simulation time, with the speed it steps from.
      const out = this.smoother.step(this.devices, vehicle.state.speed, VEHICLE_STEP);
      this.display = out.display;
      this.applied = this.prepare({
        ...out.smoothed,
        handbrake: false,
        aids: { ...this.deviceAids },
      });
    }
    const input = this.applied;
    this.recorder?.recordInput(input);
    const world = this.world as LoopWorld;
    const state = stepVehicle(vehicle, input, VEHICLE_STEP, world.ground);
    world.collisions?.resolve(vehicle, this.onCollision);
    const monitor = this.monitor as RunMonitor;
    let reason = monitor.check(state);
    if (reason === null && state.step >= (this.options.maxRecordedSteps ?? MAX_RECORDED_STEPS)) {
      // At the cap: end the run, or (free drive) stop recording and drive on.
      if (this.recordLimit === 'end') reason = RECORD_LIMIT_REASON;
      else this.recorder = null;
    }
    for (const event of monitor.takeEvents?.() ?? []) {
      this.recorder?.recordEvent(event);
      this.post({ type: 'runEvent', v: PROTOCOL_VERSION, runId: this.runId, ...event });
    }
    if (reason !== null || isSnapshotStep(state.step)) {
      const slots = this.encodeState(state);
      this.recorder?.recordSnapshot(slots);
      this.postSnapshot(slots);
    }
    if (reason !== null) this.end(reason, state);
  }

  private end(reason: string, state: Readonly<VehicleState>): void {
    // Null once a run past the cap stopped recording (`recordLimit` 'continue'): no replay then.
    const recorder = this.recorder;
    this.phaseValue = 'ended';
    this.clock.stop();
    this.recorder = null;
    this.pending = [];
    if (this.late > 0) {
      const event = { kind: 'lateInputs', time: state.time, value: this.late };
      recorder?.recordEvent(event);
      this.post({ type: 'runEvent', v: PROTOCOL_VERSION, runId: this.runId, ...event });
    }
    this.post({
      type: 'runEnd',
      v: PROTOCOL_VERSION,
      runId: this.runId,
      reason,
      time: state.time,
      step: state.step,
    });
    if (recorder === null) return;
    const record = recorder.finish(reason, state.time);
    this.post({ type: 'replay', v: PROTOCOL_VERSION, runId: this.runId, record }, [record]);
  }

  /** Encodes `state` into the loop's scratch slots; throws if a value is not finite. */
  private encodeState(state: VehicleState): Float64Array {
    const slots = encodeInto(state, this.slots);
    if (!isFiniteState(slots)) {
      throw new Error(`non-finite vehicle state at step ${state.step}`);
    }
    return slots;
  }

  // -------------------------------------------------------------------------------------------
  // Output
  // -------------------------------------------------------------------------------------------

  private post(message: WorkerToMainMessage, transfer: Transferable[] = []): void {
    this.options.post(message, transfer);
  }

  private postSnapshot(slots: Float64Array): void {
    const state = slots.slice().buffer;
    this.post(
      {
        type: 'snapshot',
        v: PROTOCOL_VERSION,
        runId: this.runId,
        time: slots[0] as number,
        step: slots[1] as number,
        state,
        ...(this.deviceMode && this.display !== null ? { inputDisplay: this.display } : {}),
      },
      [state],
    );
  }

  private reportSlow(): void {
    const slow = this.clock.slow;
    if (slow === this.reportedSlow) return;
    this.reportedSlow = slow;
    this.post({ type: 'runningSlow', v: PROTOCOL_VERSION, runId: this.runId, slow });
  }

  private postError(code: WorkerErrorCode, message: string): void {
    this.post({ type: 'error', v: PROTOCOL_VERSION, code, message });
  }

  /**
   * An unexpected failure (a model error such as a non-finite state, or a bug): report it and stop
   * the run. Only `reset` or `loadScenario` go on from here, as after `runEnd`.
   */
  private fail(error: unknown): void {
    this.clock.stop();
    this.recorder = null;
    if (this.phaseValue !== 'uninitialised' && this.phaseValue !== 'idle') {
      this.phaseValue = this.scenario === null ? 'idle' : 'ended';
    }
    this.postError('internal', error instanceof Error ? error.message : String(error));
  }
}
