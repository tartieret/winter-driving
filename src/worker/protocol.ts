/**
 * Contract: messages between the main thread and the physics worker (docs/workflow.md, section 6;
 * docs/spec.md, section 2).
 *
 * - Messages go through `postMessage`. Snapshot and replay buffers are transferred (pass the buffer in the
 *   transfer list), never shared: no `SharedArrayBuffer`, because the app runs without
 *   cross-origin isolation (W8).
 * - Every message has a `type` and the protocol version `v`. A receiver checks every incoming
 *   message with `isMainToWorkerMessage` or `isWorkerToMainMessage` before using it; a message
 *   with another version fails the guard (`isVersionMismatch` tells that case apart).
 * - Bump `PROTOCOL_VERSION` on any incompatible change, including a change of the snapshot layout
 *   (`STATE_LAYOUT_VERSION` in `./stateCodec`).
 *
 * Sequence: the main thread sends `init`; the worker answers `ready`. The main thread sends
 * `loadScenario`; the worker validates it, then posts one `snapshot` of the start state (or an
 * `error` with code `invalidScenario`). `start` runs the simulation; while it runs the main thread
 * sends the driver's devices as `deviceInput` messages (each key event, and the gamepad and mouse
 * every 4 ms: src/input/sampler.ts), or already smoothed `input` samples (see `InputMessage` and
 * `DeviceInputMessage` for when the worker applies them), and the worker posts a `snapshot` at 60 Hz, `runEvent`s, `runningSlow` when its state
 * changes, and `runEnd` when the run's end condition is met, then one `replay` with the run's
 * replay record. `reset` returns to the scenario's start state (or the start state it carries),
 * waiting for the next `start`, and posts one `snapshot` of it.
 *
 * Run ids: `loadScenario` and `reset` carry a `runId` chosen by the main thread (a counter it
 * increments for each of these messages); the worker takes the id of every one that passes its
 * message guard, even a `loadScenario` that then fails with `invalidScenario` (the worker is then
 * back to having no scenario, as before the first `loadScenario`). `start` carries none, so a
 * rejected `start` can never leave the two sides with different ids, and a `start` sent before the
 * start-state snapshot arrives does not make it stale. The worker echoes the latest `runId` it
 * received on every message about a run: `snapshot`, `runEvent`, `runEnd`, `replay` and
 * `runningSlow`. Messages already in flight when the main thread sends `reset` or `loadScenario`
 * still arrive after it; the main thread drops every message whose `runId` is not the last one it
 * sent, so a `runEnd` of an abandoned run never opens a debrief.
 *
 * Worker states and what each message does in them:
 *
 * - Before `init` and until `ready`, only `init` is accepted. Before the first `loadScenario`,
 *   `start` and `reset` get an `error` with code `notReady`.
 * - Waiting (after `loadScenario` or `reset`): `start` starts the run. `input` and `deviceInput`
 *   are held for the start.
 * - Running: `start` gets an `error` with code `notReady` and changes nothing (send `reset`
 *   first). `pause` stops the clock.
 * - Paused: `resume` restarts the clock; `start` gets `notReady` as while running. `input` and
 *   `deviceInput` are held and used from the next step after `resume`.
 * - Ended (after `runEnd`): the worker stops stepping and posts the `replay`; `input`, `deviceInput`,
 *   `pause` and `resume` are ignored and `start` gets `notReady`. Only `reset` or `loadScenario` leave this
 *   state.
 * - `pause` and `resume` get no reply, and are ignored outside the running and paused states. The
 *   main thread freezes its own interpolation when it sends `pause`, without waiting for the
 *   worker.
 * - `reset` and `loadScenario` are accepted in every state after `ready`, and drop the current run
 *   (no `runEnd` and no `replay` for it).
 */

import type { GamepadFrame, InputDisplay, KeyboardFrame, MouseFrame } from '../input/mapping';
import type { AidSwitches, DriverInput } from '../physics/types';
import { STATE_SNAPSHOT_BYTES } from './stateCodec';

/** Version of this protocol, carried by every message as `v`. */
export const PROTOCOL_VERSION = 1;

interface Versioned {
  /** Protocol version, `PROTOCOL_VERSION` of the sender. */
  v: typeof PROTOCOL_VERSION;
}

// ---------------------------------------------------------------------------------------------
// Main thread to worker
// ---------------------------------------------------------------------------------------------

/** Set up the worker (Rapier and the physics). The worker answers `ready`. */
export interface InitMessage extends Versioned {
  type: 'init';
  /**
   * The main thread's `performance.timeOrigin`, ms since the Unix epoch. Optional (added without a
   * version bump): with it, the worker maps each input's `sampledAtMs` onto its own clock and
   * applies the input at that time plus a fixed latency (`InputMessage`). Without it, the worker
   * applies each input from the next step after it arrives, as before.
   */
  timeOriginMs?: number;
}

/**
 * Load a scenario. `scenario` is untyped here: the scenario format and its validator are
 * `src/scenarios/types.ts` (#6), and the worker validates the payload with that validator before
 * using it. A scenario is plain data, so it survives the structured clone of `postMessage`.
 */
export interface LoadScenarioMessage extends Versioned {
  type: 'loadScenario';
  scenario: unknown;
  /** The run id the worker echoes from now on (see the header). */
  runId: number;
  /**
   * What a run of this scenario does at the recording cap (`MAX_RECORDED_STEPS`,
   * src/worker/recorder.ts). `'end'` (the default): the run ends with `runEnd` reason
   * `recordLimit`, then its `replay`. `'continue'` (free drive): the worker stops recording and the
   * run goes on; if it ends later, no `replay` follows its `runEnd`.
   */
  recordLimit?: RecordLimitMode;
}

/** What a run does at the recording cap (`LoadScenarioMessage.recordLimit`). */
export const RECORD_LIMIT_MODES = ['end', 'continue'] as const;
export type RecordLimitMode = (typeof RECORD_LIMIT_MODES)[number];

/** Start running the loaded scenario from its current state. */
export interface StartMessage extends Versioned {
  type: 'start';
}

/**
 * One driver input sample, taken on the main thread (spec 2). The main thread may post several in
 * one frame (every sample taken since the last frame), in the order they were taken.
 *
 * While a run goes, and when `init` carried `timeOriginMs`, the worker applies each input from the
 * first step whose simulation time is at or after `sampledAtMs` plus `INPUT_LATENCY_MS`
 * (`./loop.ts`, 8 ms: the app posts each sample in the frame that takes it), mapped onto
 * simulation time, but never later than its arrival plus that latency, and holds it until the
 * next one applies. An input that arrives after that step has run is applied from the next step,
 * never retroactively, and counted (`runEvent` of kind `lateInputs` at the end of the run). Before
 * `start` and while paused the worker holds the latest input and applies it from the first step
 * after `start` or `resume` (a pause collapses the queued samples to the latest one). Without
 * `timeOriginMs`, the latest input applies from the next step after it arrives.
 */
export interface InputMessage extends Versioned {
  type: 'input';
  input: DriverInput;
  /**
   * When the main thread sampled the input, ms, on the main thread's `performance.now()` clock.
   * The worker's own clock has another origin: it converts with `InitMessage.timeOriginMs`.
   */
  sampledAtMs: number;
}

/**
 * The driver's devices, raw, as the main thread sampled them at `sampledAtMs` (spec 2 and 7;
 * owner review R45): the app's input path. Added without a version bump; `input` stays valid.
 *
 * The worker runs the input smoothing (`InputSmoother`, src/input/smoother.ts) itself, once per
 * physics step on simulation time and with the simulated speed, from the latest device state due
 * at that step, so the keyboard ramps and the speed-sensitive steering range do not depend on the
 * frame rate. Each message updates the parts it carries: `keys` (sent on every key event, stamped
 * with the event's time) and `devices` (the gamepad and mouse, sampled every 4 ms whatever the
 * frame rate, stamped with the sampling time). A part a message leaves out keeps its last value,
 * so a key event and a timer sample never undo each other. Timing as for `InputMessage`: due at
 * `sampledAtMs` plus `INPUT_LATENCY_MS` on simulation time, never later than arrival plus the
 * latency, late ones applied from the next step and counted; held before `start` and over a
 * pause. The worker uses this path from the first `deviceInput` it gets until the next `input`.
 * The smoothing restarts from centre and released pedals at each run's start and at `resume`, as
 * the input layer always did.
 */
export interface DeviceInputMessage extends Versioned {
  type: 'deviceInput';
  /** When the main thread sampled it, ms, on the main thread's `performance.now()` clock. */
  sampledAtMs: number;
  /** The bound driving actions held from `sampledAtMs` on. */
  keys?: KeyboardFrame;
  /** The gamepad and the mouse, and whether the page is visible and focused. */
  devices?: DeviceSample;
  /** The aid switches the driver selected (the scenario's when the drill fixes them). */
  aids: AidSwitches;
}

/** The pointing devices in a `DeviceInputMessage`. */
export interface DeviceSample {
  /** The gamepad's bound axes, raw, null without a supported pad. */
  gamepad: GamepadFrame | null;
  /** The mouse pointer, null while mouse steering is off or no pointer was seen. */
  mouse: MouseFrame | null;
  /** Whether the page is visible and focused (`browserPageActive`, src/input/sampler.ts). */
  pageActive: boolean;
}

/**
 * Return to the loaded scenario's start state, waiting for the next `start`. With `start`, the new
 * run starts from that start state instead (a safe reset point in free drive: src/scenarios/
 * safeReset.ts). It is untyped here, like `LoadScenarioMessage.scenario`: the worker validates it
 * as the loaded scenario's start (`validateScenario`); one that fails gets an `error` with code
 * `invalidScenario`, and the car stays where it is, as after the last run.
 */
export interface ResetMessage extends Versioned {
  type: 'reset';
  /** The run id the worker echoes from now on (see the header). */
  runId: number;
  /** A `StartState` (src/scenarios/types.ts) for this run instead of the scenario's own. */
  start?: unknown;
}

/** Stop the simulation clock (menu open, tab hidden). */
export interface PauseMessage extends Versioned {
  type: 'pause';
}

/** Restart the simulation clock after `pause`. */
export interface ResumeMessage extends Versioned {
  type: 'resume';
}

export type MainToWorkerMessage =
  | InitMessage
  | LoadScenarioMessage
  | StartMessage
  | InputMessage
  | DeviceInputMessage
  | ResetMessage
  | PauseMessage
  | ResumeMessage;

// ---------------------------------------------------------------------------------------------
// Worker to main thread
// ---------------------------------------------------------------------------------------------

/**
 * A message about a run, carrying the `runId` of the last `loadScenario` or `reset` the
 * worker received (see the header).
 */
interface RunScoped extends Versioned {
  runId: number;
}

/** The worker is set up and accepts `loadScenario`. */
export interface ReadyMessage extends Versioned {
  type: 'ready';
}

/**
 * One vehicle state, encoded by `encodeVehicleState` (`./stateCodec`) into a buffer of exactly
 * `STATE_SNAPSHOT_BYTES` bytes, transferred. `time` and `step` repeat the encoded state's own, so
 * the renderer can order snapshots and pick the two to interpolate between without decoding.
 */
export interface SnapshotMessage extends RunScoped {
  type: 'snapshot';
  /** Simulation time of the state, s. */
  time: number;
  /** Physics step of the state. */
  step: number;
  /** The encoded `VehicleState`. */
  state: ArrayBuffer;
  /**
   * What the input smoothing showed at this step (the driver's request before smoothing, the
   * device that drives, the keyboard range), while the worker smooths the input itself
   * (`DeviceInputMessage`). Optional, added without a version bump. The smoothed input itself is
   * the encoded state's `input`.
   */
  inputDisplay?: InputDisplay;
}

/**
 * Something that happened during the run, for the HUD, telemetry markers and the coach. Loosely
 * typed: the scenario runtime's kinds (`runStart`, `markerCrossed`, `collision`, `endCondition`)
 * and their values are `RUN_EVENT` in src/scenarios/run.ts; the loop adds `lateInputs`.
 */
export interface RunEventMessage extends RunScoped {
  type: 'runEvent';
  /** What happened, a short identifier such as `skidOnset`. */
  kind: string;
  /** Simulation time of the event, s. */
  time: number;
  /** An optional value that goes with the event, in the unit its kind documents. */
  value?: number;
}

/**
 * `RunEndMessage.reason` when a run reaches the recorder's cap (`MAX_RECORDED_STEPS`) with
 * `recordLimit: 'end'`. Here, not in ./loop.ts, so the main thread can compare with it without
 * importing the loop.
 */
export const RECORD_LIMIT_REASON = 'recordLimit';

/**
 * The run reached one of its end conditions (spec 6.1). The result of the run (outcome, end
 * condition, markers crossed, objects hit) is built from the `replay` that follows, with
 * `runResult` (src/scenarios/run.ts).
 */
export interface RunEndMessage extends RunScoped {
  type: 'runEnd';
  /** Why the run ended, one of `RUN_END_REASONS` (src/scenarios/run.ts), such as `stopped`. */
  reason: string;
  /** Simulation time at the end, s. */
  time: number;
  /** Physics step at the end. */
  step: number;
}

/**
 * The worker cannot keep up with real time and the simulation runs slower than the clock
 * (spec 2), or has caught up again. Sent when the flag changes. The HUD shows a warning while it
 * is set; handling never changes (Product Rule 4).
 */
export interface RunningSlowMessage extends RunScoped {
  type: 'runningSlow';
  slow: boolean;
}

/**
 * The replay record of the run that just ended, posted once after `runEnd`, transferred. Its
 * encoding (driver input of every step and the 60 Hz snapshots, spec 8.3 and W6) is the replay
 * format of #7 and opaque here: this protocol only checks that it is a non-empty `ArrayBuffer`.
 */
export interface ReplayMessage extends RunScoped {
  type: 'replay';
  /** The encoded replay record. */
  record: ArrayBuffer;
}

/** Why the worker reports an error. */
export const WORKER_ERROR_CODES = [
  /** An incoming message failed its type guard. */
  'badMessage',
  /** An incoming message carried another protocol version. */
  'versionMismatch',
  /** The scenario failed validation. */
  'invalidScenario',
  /** A message came out of sequence (for example `start` before `loadScenario`). */
  'notReady',
  /** An unexpected failure inside the worker. */
  'internal',
] as const;
export type WorkerErrorCode = (typeof WORKER_ERROR_CODES)[number];

export interface ErrorMessage extends Versioned {
  type: 'error';
  code: WorkerErrorCode;
  /** A developer-facing description, not shown to the driver as is. */
  message: string;
}

export type WorkerToMainMessage =
  | ReadyMessage
  | SnapshotMessage
  | RunEventMessage
  | RunEndMessage
  | RunningSlowMessage
  | ReplayMessage
  | ErrorMessage;

// ---------------------------------------------------------------------------------------------
// Type guards
// ---------------------------------------------------------------------------------------------

type Fields = Record<string, unknown>;

function isRecord(x: unknown): x is Fields {
  return typeof x === 'object' && x !== null && !Array.isArray(x);
}

/** A record with the given `type` and the current protocol version. */
function isHeader(x: unknown, type: string): x is Fields {
  return isRecord(x) && x['type'] === type && x['v'] === PROTOCOL_VERSION;
}

const isFiniteNumber = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const isBoolean = (x: unknown): x is boolean => typeof x === 'boolean';
const inRange = (x: unknown, min: number, max: number): boolean =>
  isFiniteNumber(x) && x >= min && x <= max;
const isStepCount = (x: unknown): boolean => Number.isSafeInteger(x) && (x as number) >= 0;
/** A run id: a non-negative safe integer. */
const isRunId = (x: unknown): boolean => Number.isSafeInteger(x) && (x as number) >= 0;
const isNonEmptyString = (x: unknown): x is string => typeof x === 'string' && x.length > 0;

/**
 * A `DriverInput` within its documented ranges (steer -1..1, throttle and brake 0..1). Out-of-range
 * input is rejected, not clamped: the input layer owns the mapping (src/input/).
 */
export function isDriverInput(x: unknown): x is DriverInput {
  if (!isRecord(x) || !isRecord(x['aids'])) return false;
  const aids = x['aids'];
  return (
    inRange(x['steer'], -1, 1) &&
    inRange(x['throttle'], 0, 1) &&
    inRange(x['brake'], 0, 1) &&
    isBoolean(x['handbrake']) &&
    isBoolean(aids['abs']) &&
    isBoolean(aids['tcs']) &&
    isBoolean(aids['esc'])
  );
}

export const isInitMessage = (x: unknown): x is InitMessage =>
  isHeader(x, 'init') &&
  (!('timeOriginMs' in x) ||
    x['timeOriginMs'] === undefined ||
    inRange(x['timeOriginMs'], 0, Infinity));

/** Checks the envelope only; #6's validator checks `scenario` in the worker. */
export const isLoadScenarioMessage = (x: unknown): x is LoadScenarioMessage =>
  isHeader(x, 'loadScenario') &&
  'scenario' in x &&
  x['scenario'] !== undefined &&
  isRunId(x['runId']) &&
  (x['recordLimit'] === undefined ||
    (RECORD_LIMIT_MODES as readonly unknown[]).includes(x['recordLimit']));

export const isStartMessage = (x: unknown): x is StartMessage => isHeader(x, 'start');

export const isInputMessage = (x: unknown): x is InputMessage =>
  isHeader(x, 'input') && isDriverInput(x['input']) && inRange(x['sampledAtMs'], 0, Infinity);

const isKeyboardFrame = (x: unknown): x is KeyboardFrame =>
  isRecord(x) &&
  isBoolean(x['steerLeft']) &&
  isBoolean(x['steerRight']) &&
  isBoolean(x['throttle']) &&
  isBoolean(x['brake']) &&
  isBoolean(x['halfPedal']);

const isAidSwitches = (x: unknown): x is AidSwitches =>
  isRecord(x) && isBoolean(x['abs']) && isBoolean(x['tcs']) && isBoolean(x['esc']);

/** Raw device values: finite numbers (the input layer clamps them to their ranges). */
const isDeviceSample = (x: unknown): x is DeviceSample => {
  if (!isRecord(x) || !isBoolean(x['pageActive'])) return false;
  const pad = x['gamepad'];
  const mouse = x['mouse'];
  return (
    (pad === null ||
      (isRecord(pad) &&
        isFiniteNumber(pad['steerAxis']) &&
        isFiniteNumber(pad['throttle']) &&
        isFiniteNumber(pad['brake']))) &&
    (mouse === null || (isRecord(mouse) && isFiniteNumber(mouse['x'])))
  );
};

export const isDeviceInputMessage = (x: unknown): x is DeviceInputMessage =>
  isHeader(x, 'deviceInput') &&
  inRange(x['sampledAtMs'], 0, Infinity) &&
  isAidSwitches(x['aids']) &&
  (x['keys'] !== undefined || x['devices'] !== undefined) &&
  (x['keys'] === undefined || isKeyboardFrame(x['keys'])) &&
  (x['devices'] === undefined || isDeviceSample(x['devices']));

const INPUT_SOURCES: readonly unknown[] = ['keyboard', 'gamepad', 'mouse'];

const isPedalsAndSteer = (x: unknown): boolean =>
  isRecord(x) &&
  isFiniteNumber(x['steer']) &&
  isFiniteNumber(x['throttle']) &&
  isFiniteNumber(x['brake']);

const isInputDisplay = (x: unknown): x is InputDisplay =>
  isRecord(x) &&
  INPUT_SOURCES.includes(x['source']) &&
  isPedalsAndSteer(x['raw']) &&
  isPedalsAndSteer(x['smoothed']) &&
  isFiniteNumber(x['keyboardSteerRange']) &&
  isBoolean(x['halfPedal']);

export const isResetMessage = (x: unknown): x is ResetMessage =>
  isHeader(x, 'reset') && isRunId(x['runId']) && (x['start'] === undefined || isRecord(x['start']));
export const isPauseMessage = (x: unknown): x is PauseMessage => isHeader(x, 'pause');
export const isResumeMessage = (x: unknown): x is ResumeMessage => isHeader(x, 'resume');

export const isReadyMessage = (x: unknown): x is ReadyMessage => isHeader(x, 'ready');

export const isSnapshotMessage = (x: unknown): x is SnapshotMessage =>
  isHeader(x, 'snapshot') &&
  isRunId(x['runId']) &&
  isFiniteNumber(x['time']) &&
  x['time'] >= 0 &&
  isStepCount(x['step']) &&
  x['state'] instanceof ArrayBuffer &&
  x['state'].byteLength === STATE_SNAPSHOT_BYTES &&
  (x['inputDisplay'] === undefined || isInputDisplay(x['inputDisplay']));

export const isRunEventMessage = (x: unknown): x is RunEventMessage =>
  isHeader(x, 'runEvent') &&
  isRunId(x['runId']) &&
  isNonEmptyString(x['kind']) &&
  isFiniteNumber(x['time']) &&
  x['time'] >= 0 &&
  (!('value' in x) || isFiniteNumber(x['value']));

export const isRunEndMessage = (x: unknown): x is RunEndMessage =>
  isHeader(x, 'runEnd') &&
  isRunId(x['runId']) &&
  isNonEmptyString(x['reason']) &&
  isFiniteNumber(x['time']) &&
  x['time'] >= 0 &&
  isStepCount(x['step']);

export const isRunningSlowMessage = (x: unknown): x is RunningSlowMessage =>
  isHeader(x, 'runningSlow') && isRunId(x['runId']) && isBoolean(x['slow']);

export const isReplayMessage = (x: unknown): x is ReplayMessage =>
  isHeader(x, 'replay') &&
  isRunId(x['runId']) &&
  x['record'] instanceof ArrayBuffer &&
  x['record'].byteLength > 0;

export const isErrorMessage = (x: unknown): x is ErrorMessage =>
  isHeader(x, 'error') &&
  (WORKER_ERROR_CODES as readonly unknown[]).includes(x['code']) &&
  typeof x['message'] === 'string';

const MAIN_TO_WORKER_GUARDS: {
  [K in MainToWorkerMessage['type']]: (x: unknown) => boolean;
} = {
  init: isInitMessage,
  loadScenario: isLoadScenarioMessage,
  start: isStartMessage,
  input: isInputMessage,
  deviceInput: isDeviceInputMessage,
  reset: isResetMessage,
  pause: isPauseMessage,
  resume: isResumeMessage,
};

const WORKER_TO_MAIN_GUARDS: {
  [K in WorkerToMainMessage['type']]: (x: unknown) => boolean;
} = {
  ready: isReadyMessage,
  snapshot: isSnapshotMessage,
  runEvent: isRunEventMessage,
  runEnd: isRunEndMessage,
  runningSlow: isRunningSlowMessage,
  replay: isReplayMessage,
  error: isErrorMessage,
};

function guardFor(
  guards: Record<string, (x: unknown) => boolean>,
  x: unknown,
): ((x: unknown) => boolean) | undefined {
  if (!isRecord(x) || typeof x['type'] !== 'string') return undefined;
  return Object.hasOwn(guards, x['type']) ? guards[x['type']] : undefined;
}

/** Guard for anything the worker receives. */
export function isMainToWorkerMessage(x: unknown): x is MainToWorkerMessage {
  return guardFor(MAIN_TO_WORKER_GUARDS, x)?.(x) ?? false;
}

/** Guard for anything the main thread receives from the worker. */
export function isWorkerToMainMessage(x: unknown): x is WorkerToMainMessage {
  return guardFor(WORKER_TO_MAIN_GUARDS, x)?.(x) ?? false;
}

/**
 * Whether `x` looks like a message of this protocol (a record with a string `type` and a numeric
 * `v`) but carries another version: the receiver reports `versionMismatch` instead of
 * `badMessage`.
 */
export function isVersionMismatch(x: unknown): boolean {
  return (
    isRecord(x) &&
    typeof x['type'] === 'string' &&
    typeof x['v'] === 'number' &&
    x['v'] !== PROTOCOL_VERSION
  );
}
