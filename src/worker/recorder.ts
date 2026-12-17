/**
 * The worker's replay recorder (docs/spec.md, section 8.3; W6): the applied driver input of every
 * step and a full state snapshot at 60 Hz of simulation time, encoded at the end of the run with
 * `encodeReplay` (src/coach/replay.ts).
 *
 * Snapshot steps. A state is a snapshot when it is step 0 (the start state), when its step is the
 * first of a new 1/60 s interval of simulation time (`isSnapshotStep`: steps 17, 34, 50, 67, ...,
 * exactly 60 per 1000 steps), or when it is the last state of the run. A run of N steps then holds
 * `snapshotCount(N)` snapshots. The worker posts the same states as live `snapshot` messages, so
 * the replay shows exactly what the driver saw.
 *
 * Storage. Snapshots are kept encoded (`encodeVehicleState` slots) in typed-array chunks at the
 * record's precision, about 30 KB per second at f32, and decoded only once, when the record is
 * encoded at the end of the run. A run records at most `MAX_RECORDED_STEPS` steps (owner-review
 * R16): the worker ends the run there, so a free drive left running cannot fill the memory.
 */

import { VEHICLE_STEP } from '../physics/vehicle';
import type { DriverInput, VehicleState } from '../physics/types';
import {
  appendInput,
  encodeReplay,
  type InputRun,
  type ReplayEvent,
  type ReplayHeader,
  type SnapshotPrecision,
} from '../coach/replay';
import { decodeVehicleState, encodeVehicleState, STATE_SLOT_COUNT } from './stateCodec';

/** Snapshot rate, Hz of simulation time (spec 2 and 8.3). */
export const SNAPSHOT_RATE_HZ = 60;

/** Physics steps per second of simulation time. */
const STEPS_PER_SECOND = Math.round(1 / VEHICLE_STEP);

/** Most steps one run records: 10 minutes at 1 ms (owner-review R16). */
export const MAX_RECORDED_STEPS = 10 * 60 * STEPS_PER_SECOND;

/** Snapshots per storage chunk (about 17 s at 60 Hz). */
const CHUNK_SNAPSHOTS = 1024;

/** Index of the 1/60 s interval that holds `step`. */
const interval = (step: number): number => Math.floor((step * SNAPSHOT_RATE_HZ) / STEPS_PER_SECOND);

/** Whether the state of `step` is on the 60 Hz snapshot grid (step 0 included). */
export function isSnapshotStep(step: number): boolean {
  return step === 0 || interval(step) !== interval(step - 1);
}

/** Snapshots in the record of a run of `steps` steps: step 0, the 60 Hz grid, and the last step. */
export function snapshotCount(steps: number): number {
  return 1 + interval(steps) + (steps > 0 && !isSnapshotStep(steps) ? 1 : 0);
}

/** True when every slot of an encoded state is a finite number. */
export function isFiniteState(slots: Float64Array): boolean {
  for (let i = 0; i < slots.length; i++) {
    if (!Number.isFinite(slots[i] as number)) return false;
  }
  return true;
}

export class ReplayRecorder {
  private readonly inputs: InputRun[] = [];
  private readonly events: ReplayEvent[] = [];
  private readonly chunks: (Float32Array | Float64Array)[] = [];
  private count = 0;
  private steps = 0;
  private lastSnapshotStep = -1;
  private readonly scratch = new ArrayBuffer(STATE_SLOT_COUNT * 8);
  private readonly scratchSlots = new Float64Array(this.scratch);

  /**
   * @param header scenario id, format version, physics step and start state of the run
   * @param precision bytes per snapshot slot in the record: 4 (default, as `encodeReplay`) or 8
   *   (exact, for determinism tests)
   */
  constructor(
    private readonly header: ReplayHeader,
    readonly precision: SnapshotPrecision = 4,
  ) {}

  /** Steps recorded so far. */
  get stepCount(): number {
    return this.steps;
  }

  /** Snapshots recorded so far. */
  get snapshotCount(): number {
    return this.count;
  }

  /** Records the input applied at the next step (the value fed to the physics). */
  recordInput(input: DriverInput): void {
    appendInput(this.inputs, input);
    this.steps += 1;
  }

  /** Records a run event (`RunEventMessage`). */
  recordEvent(event: ReplayEvent): void {
    this.events.push(event);
  }

  /**
   * Records an encoded state (`encodeVehicleState` slots). States must come in increasing step
   * order; the step's input must already be recorded.
   */
  recordSnapshot(slots: Float64Array): void {
    const step = slots[1] as number;
    if (step <= this.lastSnapshotStep) {
      throw new RangeError(`Snapshot step ${step} after step ${this.lastSnapshotStep}`);
    }
    if (step !== this.steps) {
      throw new RangeError(`Snapshot of step ${step} with ${this.steps} inputs recorded`);
    }
    this.lastSnapshotStep = step;
    const index = this.count % CHUNK_SNAPSHOTS;
    if (index === 0) {
      const size = CHUNK_SNAPSHOTS * STATE_SLOT_COUNT;
      this.chunks.push(this.precision === 8 ? new Float64Array(size) : new Float32Array(size));
    }
    (this.chunks[this.chunks.length - 1] as Float32Array | Float64Array).set(
      slots,
      index * STATE_SLOT_COUNT,
    );
    this.count += 1;
  }

  /**
   * Encodes the record of the run ended at the last recorded step. Throws a `RangeError` when the
   * record breaks the replay format (`encodeReplay`).
   */
  finish(reason: string, time: number): ArrayBuffer {
    const snapshots: VehicleState[] = [];
    for (let i = 0; i < this.count; i++) {
      const chunk = this.chunks[Math.floor(i / CHUNK_SNAPSHOTS)] as Float32Array | Float64Array;
      const start = (i % CHUNK_SNAPSHOTS) * STATE_SLOT_COUNT;
      this.scratchSlots.set(chunk.subarray(start, start + STATE_SLOT_COUNT));
      snapshots.push(decodeVehicleState(this.scratch));
    }
    return encodeReplay(
      {
        header: this.header,
        inputs: this.inputs,
        snapshots,
        events: this.events,
        end: { reason, time, step: this.steps },
      },
      { snapshotPrecision: this.precision },
    );
  }
}

/** Encodes `state` into `target`'s buffer and returns its slots (a view of `target`). */
export function encodeInto(state: VehicleState, target: Float64Array): Float64Array {
  encodeVehicleState(state, target.buffer as ArrayBuffer, target.byteOffset);
  return target;
}
