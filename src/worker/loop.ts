/**
 * The physics worker's loop (docs/spec.md, sections 2, 5 and 8.3; protocol in ./protocol.ts):
 * message handling, the fixed-step run, live snapshots and the replay recorder.
 *
 * Pure logic with its time source, message sink and world factory injected, so it runs in Vitest
 * with a fake clock exactly as in the worker (`./physics.worker.ts` is only the wiring). The
 * physics never reads the clock: the clock only decides how many fixed steps to run now
 * (`StepClock`), and the steps themselves are the same whatever the timing (Product Rule 4).
 *
 * Each step, in order:
 * 1. Record the applied input (the latest `input`, quantised as the replay stores it, so the
 *    recorded input is exactly the one the physics used: src/coach/replay.ts).
 * 2. `stepVehicle` with that input, `VEHICLE_STEP` and the Rapier ground, then the body's contacts
 *    with the scenario's objects (`BodyCollisions`, ./world/carCollisions.ts: impulses in the
 *    vehicle model, spec 6.3). Each object the body starts touching goes to the run monitor as a
 *    `CollisionEvent`.
 * 3. Ask the run monitor whether the run is over (time limit for now; the scenario runtime, #35,
 *    adds the other end conditions), and end it at `MAX_RECORDED_STEPS`.
 * 4. On a snapshot step (60 Hz of simulation time, and the last step): encode the state, check
 *    every value is finite, record it and post it as a `snapshot`.
 * 5. At the end: `runEnd`, then the encoded `replay`, both transferred buffers, never shared (W8).
 *
 * Aid switches: when the scenario does not let the driver change the aids
 * (`StartState.driverMayChangeAids` false), the applied input carries the scenario's switches
 * whatever the main thread sends. The drill sets the car's equipment; nothing else of the input is
 * touched (Product Rule 2).
 */

import type { DriverAids } from '../physics/aids/hook';
import type { GroundQuery } from '../physics/ground';
import type { DriverInput, VehicleState } from '../physics/types';
import { stepVehicle, VEHICLE_STEP, type Vehicle } from '../physics/vehicle';
import type { VehicleParams } from '../physics/vehicles/params';
import { createDriverAids as createAidsComposite } from '../physics/aids/driverAids';
import { SEDAN } from '../physics/vehicles/sedan';
import { quantiseInput, type SnapshotPrecision } from '../coach/replay';
import type { RoadGeometry } from '../scenarios/geometry';
import type { Scenario } from '../scenarios/types';
import { formatScenarioErrors, validateScenario } from '../scenarios/validate';
import { placeVehicle } from './placement';
import {
  isMainToWorkerMessage,
  isVersionMismatch,
  PROTOCOL_VERSION,
  type LoadScenarioMessage,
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
import { StepClock } from './stepClock';
import type { BodyCollisions, CollisionEvent } from './world/carCollisions';
import { createRapierWorld, loadRapier } from './world/rapierWorld';

/**
 * The car's driver aids: the composite of ABS, TCS and ESC (`src/physics/aids/driverAids.ts`). TCS
 * and ESC fill their slots when #16 and #17 merge.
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
   * scenario runtime (#35) ends a drill on it; `state.collision` tells the same per step.
   */
  collision?(event: CollisionEvent): void;
}

/**
 * The time limit of the scenario's run rules (spec 6.1), reason `timeLimit`. The other end
 * conditions come with the scenario runtime (#35). Counted in steps, so it does not depend on how
 * the simulation time sums.
 */
export function timeLimitMonitor(scenario: Scenario): RunMonitor {
  const limit = scenario.run.timeLimit;
  if (limit === null) return { check: () => null };
  const lastStep = Math.ceil(limit / VEHICLE_STEP - 1e-9);
  return { check: (state) => (state.step >= lastStep ? 'timeLimit' : null) };
}

/** End reason when a run reaches `MAX_RECORDED_STEPS`. */
export const RECORD_LIMIT_REASON = 'recordLimit';

export interface PhysicsLoopOptions {
  /** Wall-clock time, ms (`performance.now` in the worker). */
  now: () => number;
  /** Sends a message to the main thread, with the buffers to transfer. */
  post: (message: WorkerToMainMessage, transfer: Transferable[]) => void;
  /** Sets up the engine before `ready` (default: compile Rapier). */
  init?: () => Promise<void>;
  /** Builds the world of a validated scenario (default: `createRapierWorld`). */
  createWorld?: (scenario: Scenario) => Promise<LoopWorld>;
  /** The car's aids (default: `createDriverAids`). */
  createAids?: () => DriverAids;
  /** The end conditions of a run (default: `timeLimitMonitor`). */
  createRunMonitor?: (scenario: Scenario) => RunMonitor;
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
  /** The latest input from the main thread, as sent, or null before the first one. */
  private latest: DriverInput | null = null;
  /** The input the next steps apply (quantised, aid switches per the scenario). */
  private applied: DriverInput = quantiseInput({
    ...NEUTRAL,
    aids: { abs: true, tcs: true, esc: true },
  });
  private reportedSlow = false;
  private readonly slots = new Float64Array(STATE_SLOT_COUNT);
  private readonly onCollision = (event: CollisionEvent): void => {
    this.monitor?.collision?.(event);
  };

  constructor(options: PhysicsLoopOptions) {
    this.options = options;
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
        if (data.type === 'input') this.latest = data.input;
        else if (data.type !== 'pause' && data.type !== 'resume') {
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
          this.prepareRun();
          return;
        case 'start':
          this.start();
          return;
        case 'input':
          this.latest = data.input;
          this.updateApplied();
          return;
        case 'pause':
          if (this.phaseValue === 'running') {
            this.phaseValue = 'paused';
            this.clock.stop();
          }
          return;
        case 'resume':
          if (this.phaseValue === 'paused') {
            this.phaseValue = 'running';
            this.clock.start(this.options.now());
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
      this.updateApplied();
      this.prepareRun();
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

  /** Places the car at the start state and waits for `start` (after `loadScenario` or `reset`). */
  private prepareRun(): void {
    const scenario = this.scenario as Scenario;
    const world = this.world as LoopWorld;
    this.phaseValue = 'loading';
    this.recorder = null;
    this.clock.reset();
    // The runId just changed: tell the new run the warning is down.
    if (this.reportedSlow) this.reportSlow();
    this.vehicle = placeVehicle(
      this.options.vehicle ?? SEDAN,
      scenario.start,
      world.geometries,
      world.ground,
      (this.options.createAids ?? createDriverAids)(),
    );
    world.collisions?.reset(this.vehicle);
    this.monitor = (this.options.createRunMonitor ?? timeLimitMonitor)(scenario);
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
        start: scenario.start,
      },
      this.options.replayPrecision ?? 4,
    );
    this.recorder.recordSnapshot(this.encodeState(vehicle.state));
    this.phaseValue = 'running';
    this.clock.start(this.options.now());
  }

  private updateApplied(): void {
    const start = this.scenario?.start;
    const raw: DriverInput = this.latest ?? { ...NEUTRAL, aids: start?.aids ?? this.applied.aids };
    const fixedAids = start !== undefined && !start.driverMayChangeAids;
    this.applied = quantiseInput(fixedAids ? { ...raw, aids: { ...start.aids } } : raw);
  }

  // -------------------------------------------------------------------------------------------
  // Steps
  // -------------------------------------------------------------------------------------------

  private step(): void {
    const vehicle = this.vehicle as Vehicle;
    const recorder = this.recorder as ReplayRecorder;
    const input = this.applied;
    recorder.recordInput(input);
    const world = this.world as LoopWorld;
    const state = stepVehicle(vehicle, input, VEHICLE_STEP, world.ground);
    world.collisions?.resolve(vehicle, this.onCollision);
    const reason =
      (this.monitor as RunMonitor).check(state) ??
      (state.step >= (this.options.maxRecordedSteps ?? MAX_RECORDED_STEPS)
        ? RECORD_LIMIT_REASON
        : null);
    if (reason !== null || isSnapshotStep(state.step)) {
      const slots = this.encodeState(state);
      recorder.recordSnapshot(slots);
      this.postSnapshot(slots);
    }
    if (reason !== null) this.end(reason, state);
  }

  private end(reason: string, state: Readonly<VehicleState>): void {
    const recorder = this.recorder as ReplayRecorder;
    this.phaseValue = 'ended';
    this.clock.stop();
    this.recorder = null;
    this.post({
      type: 'runEnd',
      v: PROTOCOL_VERSION,
      runId: this.runId,
      reason,
      time: state.time,
      step: state.step,
    });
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
