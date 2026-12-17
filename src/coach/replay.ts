/**
 * Contract: the replay record (docs/spec.md, sections 5 and 8.3; W6; docs/workflow.md, section 6).
 *
 * The worker records one run: the driver input of every 1 ms physics step and a full
 * `VehicleState` snapshot at about 60 Hz. At the end of the run it encodes the record with
 * `encodeReplay` and posts it as the `replay` message (`src/worker/protocol.ts`). Telemetry, the
 * replay viewer, scoring and storage (IndexedDB) all read it back with `decodeReplay`.
 *
 * Replay never re-simulates (spec 8.3, W6): playback and telemetry read the snapshots, so the
 * quantised inputs only affect what the telemetry strip draws, never what the car did.
 *
 * Recorded input = applied input. The worker loop (#20) must feed `quantiseInput(input)` to the
 * physics step and record that same value with `appendInput`. The recorded input is then exactly
 * the one the physics used, so re-simulating a record from its inputs (the determinism tests, W6)
 * reproduces its f64 snapshots bit for bit. `quantiseInput` is idempotent, so recording the
 * quantised value changes nothing. The rounding (3.1e-5 of full travel) is far below the resolution
 * of a gamepad or of the keyboard ramp: a driver cannot feel it.
 *
 * ## What the telemetry strip reads (spec 8.3)
 *
 * | Channel                  | Source in the record                                          |
 * | ------------------------ | ------------------------------------------------------------- |
 * | Speed                    | `snapshots[i].speed`                                          |
 * | Steering                 | `inputs` (steer, every step); `snapshots[i].steeringWheelAngle`|
 * | Throttle, brake          | `inputs` (every step); also `snapshots[i].input`              |
 * | Front, rear slip angle   | `snapshots[i].wheels[k].slipAngle` (FL, FR front; RL, RR rear)|
 * | Yaw rate against target  | `snapshots[i].angularVelocity.z`, `snapshots[i].yawRateTarget`|
 * | Aid activity             | `snapshots[i].aids` (ABS, TCS, ESC: active, per wheel)        |
 * | Event markers (spec 8.2) | `events` (time, kind, value)                                  |
 *
 * Aid switches: `header.start.aids` holds the switches at the start of the run, and every input
 * run carries the switches in force for its steps (the driver may change them when the drill
 * allows it).
 *
 * ## Binary layout
 *
 * Every number is little-endian, written and read through `DataView`, whatever the platform's own
 * byte order. Strings are UTF-8, prefixed by their byte length as a u16.
 *
 * | Part      | Content                                                                    |
 * | --------- | -------------------------------------------------------------------------- |
 * | Header    | magic `WDRP` (4 bytes), format version u16, state layout version u16,      |
 * |           | scenario format version u16, snapshot precision u8 (4 or 8 bytes per slot),|
 * |           | reserved u8 (0), physics step f64 (s), scenario id string                  |
 * | Start     | road string, station f64, offset f64, relativeHeading f64, speed f64,      |
 * |           | gear u8, flags u8 (bit 0 ABS, 1 TCS, 2 ESC, 3 driverMayChangeAids)          |
 * | Inputs    | step count u32, run count u32, then per run: step count u32, steer i16,    |
 * |           | throttle u16, brake u16, flags u8 (bit 0 handbrake, 1 ABS, 2 TCS, 3 ESC)   |
 * | Snapshots | count u32, then per snapshot `STATE_SLOT_COUNT` slots of `encodeVehicleState`,|
 * |           | each as f32 or f64 (snapshot precision)                                    |
 * | Events    | count u32, then per event: kind string, time f64, has-value u8, value f64  |
 * | End       | reason string, time f64, step u32                                          |
 *
 * Nothing follows the end part. Inputs are run-length encoded: a run holds one input for
 * consecutive steps, and the runs cover steps 1 to the step count in order (step k is the step that
 * produces the state with `step === k`; the snapshot of step 0 is the start state).
 *
 * Input resolution: steer is stored as round(steer × 32767) (resolution 3.1e-5, -32768 is
 * invalid), throttle and brake as round(value × 65535) (resolution 1.5e-5).
 *
 * Snapshot precision: f32 by default, which halves the size; a 90 s run at 60 Hz in f64 would be
 * about 5.5 MB, over the 5 MB budget of issue #7. f32 keeps about 7 significant digits: 0.1 mm at
 * 1 km from the origin, about 8 µs of run time at 90 s. Step numbers stay exact up to 2^24 steps,
 * so a record holds at most `MAX_REPLAY_STEPS` (2^24 - 1, 4.6 h at 1 ms) at either precision. Tests
 * that need exact states (determinism) encode with `snapshotPrecision: 8`.
 *
 * Size of longer runs: a record grows by about 30 KB per second of driving at f32 (a 10 min free
 * drive is about 18 MB). Whoever stores long runs (the storage issue) sets its own cap.
 *
 * ## What the decoder checks
 *
 * Beyond lengths, versions and finite numbers, `decodeReplay` refuses a record a real run cannot
 * produce, so a reader that expands it step by step cannot be made to hang: at most
 * `MAX_REPLAY_STEPS` steps; a physics step within `MIN_PHYSICS_STEP` to `MAX_PHYSICS_STEP`; an end
 * time within one physics step of step count × physics step; event times within 0 to the end time;
 * snapshot times increasing; a non-empty scenario id, event kind and end reason (as
 * `src/worker/protocol.ts` requires). `encodeReplay` refuses the same records, so it never writes
 * one the decoder rejects.
 *
 * ## Changing the format
 *
 * Bump `REPLAY_FORMAT_VERSION`. A change of the state layout (`STATE_LAYOUT_VERSION`) or of the
 * scenario format is caught by the versions in the header: `decodeReplay` rejects a record written
 * with another one.
 */

import type { AidSwitches, DriverInput, VehicleState } from '../physics/types';
import type { StartState } from '../scenarios/types';
import { SCENARIO_FORMAT_VERSION } from '../scenarios/types';
import {
  STATE_LAYOUT_VERSION,
  STATE_SLOT_COUNT,
  STATE_SNAPSHOT_BYTES,
  decodeVehicleState,
  encodeVehicleState,
} from '../worker/stateCodec';

/** Version of the binary format above. */
export const REPLAY_FORMAT_VERSION = 1;

/** The four bytes every record starts with: "WDRP" (Winter Driving RePlay) in ASCII. */
export const REPLAY_MAGIC = [0x57, 0x44, 0x52, 0x50] as const;

/** Bytes per snapshot slot: 4 (f32, the default) or 8 (f64, exact). */
export type SnapshotPrecision = 4 | 8;

/** Steer is stored as round(steer × STEER_SCALE), an i16 in -32767..32767. */
export const STEER_SCALE = 32767;
/** Throttle and brake are stored as round(value × PEDAL_SCALE), a u16. */
export const PEDAL_SCALE = 65535;

/** Most steps one record holds: 2^24 - 1 (4.6 h at 1 ms), so step numbers stay exact in f32. */
export const MAX_REPLAY_STEPS = 2 ** 24 - 1;
/** Shortest physics step a record may carry, s (10 kHz). */
export const MIN_PHYSICS_STEP = 1e-4;
/** Longest physics step a record may carry, s (100 Hz). */
export const MAX_PHYSICS_STEP = 1e-2;

/** Longest string the format stores (scenario id, road id, event kind, end reason), in bytes. */
export const MAX_STRING_BYTES = 0xffff;

export interface ReplayHeader {
  /** Id of the scenario that was run (`Scenario.id`). */
  scenarioId: string;
  /** `SCENARIO_FORMAT_VERSION` of that scenario. */
  scenarioFormatVersion: number;
  /** Physics step, s (0.001 at 1000 Hz, spec 5). */
  physicsStep: number;
  /** The scenario's start state, including the aid switches at the start of the run. */
  start: StartState;
}

/** One driver input held for `stepCount` consecutive steps. */
export interface InputRun {
  /** Number of steps, >= 1. */
  stepCount: number;
  input: DriverInput;
}

/** A run event, as the worker posted it (`RunEventMessage`). */
export interface ReplayEvent {
  /** What happened, a short identifier such as `skidOnset`. */
  kind: string;
  /** Simulation time of the event, s. */
  time: number;
  /** An optional value, in the unit its kind documents. */
  value?: number;
}

/** How the run ended, as the worker posted it (`RunEndMessage`). */
export interface ReplayEnd {
  /** The end condition met, such as `stopped` or `timeLimit`. */
  reason: string;
  /** Simulation time at the end, s. */
  time: number;
  /** Physics step at the end; the inputs cover steps 1 to this one. */
  step: number;
}

export interface ReplayRecord {
  header: ReplayHeader;
  /**
   * Driver input of every step, run-length encoded, in step order from step 1. The step counts sum
   * to `end.step`. Build it with `appendInput`.
   */
  inputs: InputRun[];
  /** Full states at about 60 Hz, in increasing `step` order, the first one usually step 0. */
  snapshots: VehicleState[];
  events: ReplayEvent[];
  end: ReplayEnd;
}

export interface EncodeOptions {
  /** Bytes per snapshot slot, 4 (default) or 8. */
  snapshotPrecision?: SnapshotPrecision;
}

// ---------------------------------------------------------------------------------------------
// Input quantisation
// ---------------------------------------------------------------------------------------------

interface InputCodes {
  steer: number;
  throttle: number;
  brake: number;
  flags: number;
}

function clamp(x: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, x));
}

function inputCodes(input: DriverInput): InputCodes {
  for (const v of [input.steer, input.throttle, input.brake]) {
    if (!Number.isFinite(v)) throw new RangeError(`Non-finite driver input: ${v}`);
  }
  return {
    steer: Math.round(clamp(input.steer, -1, 1) * STEER_SCALE),
    throttle: Math.round(clamp(input.throttle, 0, 1) * PEDAL_SCALE),
    brake: Math.round(clamp(input.brake, 0, 1) * PEDAL_SCALE),
    flags:
      (input.handbrake ? 1 : 0) |
      (input.aids.abs ? 2 : 0) |
      (input.aids.tcs ? 4 : 0) |
      (input.aids.esc ? 8 : 0),
  };
}

function inputFromCodes(c: InputCodes): DriverInput {
  return {
    steer: c.steer / STEER_SCALE,
    throttle: c.throttle / PEDAL_SCALE,
    brake: c.brake / PEDAL_SCALE,
    handbrake: (c.flags & 1) !== 0,
    aids: { abs: (c.flags & 2) !== 0, tcs: (c.flags & 4) !== 0, esc: (c.flags & 8) !== 0 },
  };
}

/**
 * The input as the record stores it: values clamped and rounded to the stored resolution.
 * Idempotent. The worker (#20) feeds this value to the physics and records the same value, so the
 * recorded input is exactly the applied one.
 */
export function quantiseInput(input: DriverInput): DriverInput {
  return inputFromCodes(inputCodes(input));
}

function sameCodes(a: InputCodes, b: InputCodes): boolean {
  return (
    a.steer === b.steer && a.throttle === b.throttle && a.brake === b.brake && a.flags === b.flags
  );
}

/**
 * Adds the input of the next step to `runs`: extends the last run when the input is the same at
 * the stored resolution, otherwise starts a new run (with the quantised input). For the worker's
 * recorder (#20), once per step.
 */
export function appendInput(runs: InputRun[], input: DriverInput): void {
  const codes = inputCodes(input);
  const last = runs[runs.length - 1];
  if (last !== undefined && sameCodes(inputCodes(last.input), codes)) {
    last.stepCount += 1;
  } else {
    runs.push({ stepCount: 1, input: inputFromCodes(codes) });
  }
}

/** The input used at `step` (1-based), or undefined outside the recorded steps. */
export function inputAtStep(runs: readonly InputRun[], step: number): DriverInput | undefined {
  if (!Number.isInteger(step) || step < 1) return undefined;
  let last = 0;
  for (const run of runs) {
    last += run.stepCount;
    if (step <= last) return run.input;
  }
  return undefined;
}

// ---------------------------------------------------------------------------------------------
// Writer and reader
// ---------------------------------------------------------------------------------------------

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder('utf-8', { fatal: true });

function stringBytes(s: string): Uint8Array {
  const bytes = utf8Encoder.encode(s);
  if (bytes.length > MAX_STRING_BYTES) {
    throw new RangeError(`String longer than ${MAX_STRING_BYTES} bytes`);
  }
  return bytes;
}

class Writer {
  readonly view: DataView;
  readonly bytes: Uint8Array;
  offset = 0;

  constructor(size: number) {
    const buffer = new ArrayBuffer(size);
    this.view = new DataView(buffer);
    this.bytes = new Uint8Array(buffer);
  }

  u8(v: number): void {
    this.view.setUint8(this.offset, v);
    this.offset += 1;
  }
  u16(v: number): void {
    this.view.setUint16(this.offset, v, true);
    this.offset += 2;
  }
  i16(v: number): void {
    this.view.setInt16(this.offset, v, true);
    this.offset += 2;
  }
  u32(v: number): void {
    this.view.setUint32(this.offset, v, true);
    this.offset += 4;
  }
  f32(v: number): void {
    this.view.setFloat32(this.offset, v, true);
    this.offset += 4;
  }
  f64(v: number): void {
    this.view.setFloat64(this.offset, v, true);
    this.offset += 8;
  }
  str(bytes: Uint8Array): void {
    this.u16(bytes.length);
    this.bytes.set(bytes, this.offset);
    this.offset += bytes.length;
  }
}

function requireFinite(value: number, what: string): void {
  if (!Number.isFinite(value)) throw new RangeError(`${what} is not finite: ${value}`);
}

/** End time within one physics step of step count × physics step (time accumulates per step). */
function endTimeMatches(time: number, steps: number, physicsStep: number): boolean {
  return Math.abs(time - steps * physicsStep) <= physicsStep;
}

function requireU32(value: number, what: string): void {
  if (!Number.isInteger(value) || value < 0 || value > 0xffffffff) {
    throw new RangeError(`${what} is not a u32: ${value}`);
  }
}

/**
 * Encodes `record` into one `ArrayBuffer`, ready to transfer to the main thread or store.
 *
 * Throws a `RangeError` when the record breaks the format: a non-finite number, input step counts
 * that do not sum to `end.step`, snapshots out of step order or past the end, a string over
 * `MAX_STRING_BYTES`, a state the state codec refuses. Driver inputs are clamped to their ranges
 * and quantised (see the header).
 */
export function encodeReplay(record: ReplayRecord, options: EncodeOptions = {}): ArrayBuffer {
  const precision: SnapshotPrecision = options.snapshotPrecision ?? 4;
  // Untyped callers can pass anything: never write a precision byte the decoder refuses.
  if ((precision as number) !== 4 && (precision as number) !== 8) {
    throw new RangeError(`snapshotPrecision must be 4 or 8: ${String(precision)}`);
  }
  const { header, inputs, snapshots, events, end } = record;
  const { start } = header;

  requireFinite(header.physicsStep, 'physicsStep');
  if (header.physicsStep < MIN_PHYSICS_STEP || header.physicsStep > MAX_PHYSICS_STEP) {
    throw new RangeError(
      `physicsStep ${header.physicsStep} s outside ${MIN_PHYSICS_STEP} to ${MAX_PHYSICS_STEP} s`,
    );
  }
  if (header.scenarioId === '') throw new RangeError('scenarioId is empty');
  if (end.reason === '') throw new RangeError('end.reason is empty');
  for (const [name, v] of [
    ['start.station', start.station],
    ['start.offset', start.offset],
    ['start.relativeHeading', start.relativeHeading],
    ['start.speed', start.speed],
  ] as const) {
    requireFinite(v, name);
  }
  if (!Number.isInteger(start.gear) || start.gear < 0 || start.gear > 255) {
    throw new RangeError(`start.gear out of range: ${start.gear}`);
  }
  if (
    !Number.isInteger(header.scenarioFormatVersion) ||
    header.scenarioFormatVersion < 0 ||
    header.scenarioFormatVersion > 0xffff
  ) {
    throw new RangeError(`scenarioFormatVersion out of range: ${header.scenarioFormatVersion}`);
  }

  requireU32(end.step, 'end.step');
  if (end.step > MAX_REPLAY_STEPS) {
    throw new RangeError(`Run of ${end.step} steps, over MAX_REPLAY_STEPS`);
  }
  requireFinite(end.time, 'end.time');
  if (!endTimeMatches(end.time, end.step, header.physicsStep)) {
    throw new RangeError(`end.time ${end.time} s does not match ${end.step} steps`);
  }
  let steps = 0;
  for (const run of inputs) {
    if (!Number.isInteger(run.stepCount) || run.stepCount < 1) {
      throw new RangeError(`Input run step count must be a positive integer: ${run.stepCount}`);
    }
    steps += run.stepCount;
  }
  if (steps !== end.step) {
    throw new RangeError(`Input runs cover ${steps} steps, the run ended at step ${end.step}`);
  }

  let previousStep = -1;
  let previousTime = -Infinity;
  for (const s of snapshots) {
    if (!Number.isInteger(s.step) || s.step <= previousStep || s.step > end.step) {
      throw new RangeError(`Snapshot step ${s.step} out of order or past the end`);
    }
    const time = precision === 4 ? Math.fround(s.time) : s.time;
    if (!(time > previousTime)) {
      throw new RangeError(`Snapshot at step ${s.step}: time not increasing as stored`);
    }
    previousStep = s.step;
    previousTime = time;
  }
  for (const e of events) {
    if (e.kind === '') throw new RangeError('Event kind is empty');
    requireFinite(e.time, `event ${e.kind} time`);
    if (e.time < 0 || e.time > end.time) {
      throw new RangeError(`Event ${e.kind} at ${e.time} s, outside the run`);
    }
    if (e.value !== undefined) requireFinite(e.value, `event ${e.kind} value`);
  }

  const scenarioId = stringBytes(header.scenarioId);
  const road = stringBytes(start.road);
  const kinds = events.map((e) => stringBytes(e.kind));
  const reason = stringBytes(end.reason);

  const size =
    4 +
    2 +
    2 +
    2 +
    1 +
    1 +
    8 +
    (2 + scenarioId.length) +
    (2 + road.length) +
    4 * 8 +
    1 +
    1 +
    4 +
    4 +
    inputs.length * 11 +
    4 +
    snapshots.length * STATE_SLOT_COUNT * precision +
    4 +
    kinds.reduce((n, k) => n + 2 + k.length + 8 + 1 + 8, 0) +
    (2 + reason.length) +
    8 +
    4;

  const w = new Writer(size);
  for (const b of REPLAY_MAGIC) w.u8(b);
  w.u16(REPLAY_FORMAT_VERSION);
  w.u16(STATE_LAYOUT_VERSION);
  w.u16(header.scenarioFormatVersion);
  w.u8(precision);
  w.u8(0);
  w.f64(header.physicsStep);
  w.str(scenarioId);

  w.str(road);
  w.f64(start.station);
  w.f64(start.offset);
  w.f64(start.relativeHeading);
  w.f64(start.speed);
  w.u8(start.gear);
  w.u8(
    (start.aids.abs ? 1 : 0) |
      (start.aids.tcs ? 2 : 0) |
      (start.aids.esc ? 4 : 0) |
      (start.driverMayChangeAids ? 8 : 0),
  );

  w.u32(end.step);
  w.u32(inputs.length);
  for (const run of inputs) {
    const c = inputCodes(run.input);
    w.u32(run.stepCount);
    w.i16(c.steer);
    w.u16(c.throttle);
    w.u16(c.brake);
    w.u8(c.flags);
  }

  // Each snapshot goes through the state codec (the one layout), then out slot by slot in
  // little-endian order at the chosen precision.
  const scratch = new ArrayBuffer(STATE_SNAPSHOT_BYTES);
  const slots = new Float64Array(scratch);
  w.u32(snapshots.length);
  for (const state of snapshots) {
    encodeVehicleState(state, scratch);
    for (let i = 0; i < STATE_SLOT_COUNT; i++) {
      const v = slots[i] as number;
      const stored = precision === 4 ? Math.fround(v) : v;
      if (!Number.isFinite(stored)) {
        throw new RangeError(`Snapshot at step ${state.step}: slot ${i} not finite as stored`);
      }
      if (precision === 4) w.f32(v);
      else w.f64(v);
    }
  }

  w.u32(events.length);
  events.forEach((e, i) => {
    w.str(kinds[i] as Uint8Array);
    w.f64(e.time);
    w.u8(e.value === undefined ? 0 : 1);
    w.f64(e.value ?? 0);
  });

  w.str(reason);
  w.f64(end.time);
  w.u32(end.step);

  if (w.offset !== size) throw new Error(`Replay size mismatch: ${w.offset} != ${size}`);
  return w.view.buffer as ArrayBuffer;
}

/** Why a buffer is not a valid replay record. */
export const REPLAY_DECODE_ERROR_CODES = [
  /** Not an ArrayBuffer, or the first four bytes are not the magic. */
  'notAReplay',
  /** A format, state layout or scenario format version this build does not read. */
  'unsupportedVersion',
  /** The buffer ends before the record does, or bytes follow its end. */
  'badLength',
  /** A value out of its range, a non-finite number, invalid UTF-8, or inconsistent counts. */
  'badValue',
] as const;
export type ReplayDecodeErrorCode = (typeof REPLAY_DECODE_ERROR_CODES)[number];

export interface ReplayDecodeError {
  code: ReplayDecodeErrorCode;
  /** A developer-facing description, not shown to the driver as is. */
  message: string;
}

export type ReplayDecodeResult =
  { ok: true; record: ReplayRecord } | { ok: false; error: ReplayDecodeError };

/** Thrown inside the reader, caught by `decodeReplay`: never escapes this module. */
class DecodeFailure extends Error {
  constructor(
    readonly code: ReplayDecodeErrorCode,
    message: string,
  ) {
    super(message);
  }
}

class Reader {
  readonly view: DataView;
  offset = 0;

  constructor(buffer: ArrayBuffer) {
    this.view = new DataView(buffer);
  }

  get remaining(): number {
    return this.view.byteLength - this.offset;
  }

  need(bytes: number, what: string): void {
    if (bytes > this.remaining) {
      throw new DecodeFailure(
        'badLength',
        `Buffer ends inside ${what} (needs ${bytes} bytes at ${this.offset}, has ${this.remaining})`,
      );
    }
  }

  u8(what: string): number {
    this.need(1, what);
    const v = this.view.getUint8(this.offset);
    this.offset += 1;
    return v;
  }
  u16(what: string): number {
    this.need(2, what);
    const v = this.view.getUint16(this.offset, true);
    this.offset += 2;
    return v;
  }
  i16(what: string): number {
    this.need(2, what);
    const v = this.view.getInt16(this.offset, true);
    this.offset += 2;
    return v;
  }
  u32(what: string): number {
    this.need(4, what);
    const v = this.view.getUint32(this.offset, true);
    this.offset += 4;
    return v;
  }
  f32(what: string): number {
    this.need(4, what);
    const v = this.view.getFloat32(this.offset, true);
    this.offset += 4;
    return v;
  }
  /** A finite f64. */
  f64(what: string): number {
    this.need(8, what);
    const v = this.view.getFloat64(this.offset, true);
    this.offset += 8;
    if (!Number.isFinite(v)) throw new DecodeFailure('badValue', `${what} is not finite`);
    return v;
  }
  str(what: string): string {
    const length = this.u16(`${what} length`);
    this.need(length, what);
    const bytes = new Uint8Array(this.view.buffer, this.view.byteOffset + this.offset, length);
    this.offset += length;
    try {
      return utf8Decoder.decode(bytes);
    } catch {
      throw new DecodeFailure('badValue', `${what} is not valid UTF-8`);
    }
  }
}

function bad(message: string): never {
  throw new DecodeFailure('badValue', message);
}

function readRecord(buffer: ArrayBuffer): ReplayRecord {
  const r = new Reader(buffer);
  if (buffer.byteLength < REPLAY_MAGIC.length) {
    throw new DecodeFailure('notAReplay', 'Buffer shorter than the magic number');
  }
  for (const b of REPLAY_MAGIC) {
    if (r.u8('magic') !== b) throw new DecodeFailure('notAReplay', 'Wrong magic number');
  }
  const formatVersion = r.u16('format version');
  if (formatVersion !== REPLAY_FORMAT_VERSION) {
    throw new DecodeFailure('unsupportedVersion', `Replay format version ${formatVersion}`);
  }
  const layoutVersion = r.u16('state layout version');
  if (layoutVersion !== STATE_LAYOUT_VERSION) {
    throw new DecodeFailure('unsupportedVersion', `State layout version ${layoutVersion}`);
  }
  const scenarioFormatVersion = r.u16('scenario format version');
  if (scenarioFormatVersion !== SCENARIO_FORMAT_VERSION) {
    throw new DecodeFailure(
      'unsupportedVersion',
      `Scenario format version ${scenarioFormatVersion}`,
    );
  }
  const precision = r.u8('snapshot precision');
  if (precision !== 4 && precision !== 8) bad(`Snapshot precision ${precision}`);
  if (r.u8('reserved') !== 0) bad('Reserved byte is not 0');
  const physicsStep = r.f64('physics step');
  if (physicsStep < MIN_PHYSICS_STEP || physicsStep > MAX_PHYSICS_STEP) {
    bad(`Physics step ${physicsStep} s outside ${MIN_PHYSICS_STEP} to ${MAX_PHYSICS_STEP} s`);
  }
  const scenarioId = r.str('scenario id');
  if (scenarioId === '') bad('Empty scenario id');

  const road = r.str('start road');
  const station = r.f64('start station');
  const offset = r.f64('start offset');
  const relativeHeading = r.f64('start relative heading');
  const speed = r.f64('start speed');
  const gear = r.u8('start gear');
  const startFlags = r.u8('start flags');
  if (startFlags > 0x0f) bad('Unknown start flags');
  const aids: AidSwitches = {
    abs: (startFlags & 1) !== 0,
    tcs: (startFlags & 2) !== 0,
    esc: (startFlags & 4) !== 0,
  };
  const start: StartState = {
    road,
    station,
    offset,
    relativeHeading,
    speed,
    gear,
    aids,
    driverMayChangeAids: (startFlags & 8) !== 0,
  };

  const stepCount = r.u32('step count');
  if (stepCount > MAX_REPLAY_STEPS) bad(`Step count ${stepCount} over MAX_REPLAY_STEPS`);
  const runCount = r.u32('input run count');
  r.need(runCount * 11, 'input runs');
  const inputs: InputRun[] = [];
  let steps = 0;
  for (let i = 0; i < runCount; i++) {
    const runSteps = r.u32('input run steps');
    if (runSteps < 1) bad(`Input run ${i} is empty`);
    const steer = r.i16('steer');
    if (steer < -STEER_SCALE) bad(`Input run ${i}: steer code ${steer}`);
    const throttle = r.u16('throttle');
    const brake = r.u16('brake');
    const flags = r.u8('input flags');
    if (flags > 0x0f) bad(`Input run ${i}: unknown flags`);
    steps += runSteps;
    inputs.push({ stepCount: runSteps, input: inputFromCodes({ steer, throttle, brake, flags }) });
  }
  if (steps !== stepCount) bad(`Input runs cover ${steps} steps, header says ${stepCount}`);

  const snapshotCount = r.u32('snapshot count');
  r.need(snapshotCount * STATE_SLOT_COUNT * precision, 'snapshots');
  const scratch = new ArrayBuffer(STATE_SNAPSHOT_BYTES);
  const slots = new Float64Array(scratch);
  const snapshots: VehicleState[] = [];
  let previousStep = -1;
  let previousTime = -Infinity;
  for (let i = 0; i < snapshotCount; i++) {
    for (let k = 0; k < STATE_SLOT_COUNT; k++) {
      const v = precision === 4 ? r.f32('snapshot slot') : r.f64('snapshot slot');
      if (!Number.isFinite(v)) bad(`Snapshot ${i}: slot ${k} is not finite`);
      slots[k] = v;
    }
    let state: VehicleState;
    try {
      state = decodeVehicleState(scratch);
    } catch (e) {
      bad(`Snapshot ${i}: ${e instanceof Error ? e.message : String(e)}`);
    }
    if (!Number.isInteger(state.step) || state.step <= previousStep || state.step > stepCount) {
      bad(`Snapshot ${i}: step ${state.step} out of order or past the end`);
    }
    if (!(state.time > previousTime)) bad(`Snapshot ${i}: time not increasing`);
    previousStep = state.step;
    previousTime = state.time;
    snapshots.push(state);
  }

  const eventCount = r.u32('event count');
  // Each event takes at least 19 bytes: reject an absurd count before looping.
  r.need(eventCount * 19, 'events');
  const events: ReplayEvent[] = [];
  for (let i = 0; i < eventCount; i++) {
    const kind = r.str('event kind');
    if (kind === '') bad(`Event ${i}: empty kind`);
    const time = r.f64('event time');
    const hasValue = r.u8('event has-value');
    if (hasValue > 1) bad(`Event ${i}: has-value byte ${hasValue}`);
    const value = r.f64('event value');
    events.push(hasValue === 1 ? { kind, time, value } : { kind, time });
  }

  const reason = r.str('end reason');
  if (reason === '') bad('Empty end reason');
  const endTime = r.f64('end time');
  const endStep = r.u32('end step');
  if (endStep !== stepCount) bad(`End step ${endStep}, inputs cover ${stepCount} steps`);
  if (!endTimeMatches(endTime, stepCount, physicsStep)) {
    bad(`End time ${endTime} s does not match ${stepCount} steps of ${physicsStep} s`);
  }
  for (const e of events) {
    if (e.time < 0 || e.time > endTime) bad(`Event ${e.kind} at ${e.time} s, outside the run`);
  }

  if (r.remaining !== 0) {
    throw new DecodeFailure('badLength', `${r.remaining} bytes after the end of the record`);
  }

  return {
    header: { scenarioId, scenarioFormatVersion, physicsStep, start },
    inputs,
    snapshots,
    events,
    end: { reason, time: endTime, step: endStep },
  };
}

/**
 * Decodes and validates a record from `encodeReplay`. Stored replays come back from IndexedDB and
 * are untrusted: this never throws on bad data. It returns `{ ok: false, error }` with a code for
 * a buffer that is not a replay, a version this build does not read, a wrong length, or a bad
 * value (non-finite number, unknown code, counts that disagree). Every number in the record it
 * returns is finite.
 */
export function decodeReplay(buffer: unknown): ReplayDecodeResult {
  if (!(buffer instanceof ArrayBuffer)) {
    return { ok: false, error: { code: 'notAReplay', message: 'Not an ArrayBuffer' } };
  }
  try {
    return { ok: true, record: readRecord(buffer) };
  } catch (e) {
    if (e instanceof DecodeFailure)
      return { ok: false, error: { code: e.code, message: e.message } };
    // A DataView or decoder error the checks above missed: still bad data, never a crash.
    return { ok: false, error: { code: 'badValue', message: String(e) } };
  }
}
