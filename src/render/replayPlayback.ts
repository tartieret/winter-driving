/**
 * Replay playback (docs/spec.md, section 8.3; W6; issue #49): the recorded 60 Hz snapshots of a
 * run, played back on a clock that can pause, run slower than real time and jump (scrub).
 *
 * Nothing is re-simulated. The frame at replay time t is the recorded snapshot at t when one was
 * recorded there, otherwise the blend of the two snapshots around t, made the same way as the live
 * view blends them (`interpolateVehicleState`), so a replay shows exactly what the driver saw,
 * slowed down. Before the first snapshot it shows the first, after the last one the last.
 *
 * Read-only: it never changes the record. No DOM or Three.js, so it runs in Vitest.
 */

import type { VehicleState } from '../physics/types';
import { cloneVehicleState, interpolateVehicleState } from './interpolation';

/** Playback speeds the viewer offers, as a fraction of real time (issue #49). */
export const REPLAY_SPEEDS = [0.25, 0.5, 1] as const;
export type ReplaySpeed = (typeof REPLAY_SPEEDS)[number];

/** A run event that hides a cone in the replay (`RUN_EVENT.collision`: value = object index). */
export interface ReplayCollision {
  time: number;
  objectIndex: number;
}

/**
 * Index of the last snapshot at or before `t`, or -1 when `t` is before the first one. Binary
 * search on the snapshots' times (increasing, as the replay decoder checks).
 */
export function snapshotIndexAt(snapshots: readonly VehicleState[], t: number): number {
  let lo = 0;
  let hi = snapshots.length - 1;
  if (hi < 0 || t < (snapshots[0] as VehicleState).time) return -1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if ((snapshots[mid] as VehicleState).time <= t) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/**
 * Writes the replay frame at time `t`, s, into `out` and returns it: the snapshot recorded at `t`
 * (an exact copy), or the blend of the snapshots around it. Clamped to the first and last
 * snapshots. `snapshots` must not be empty.
 */
export function replayFrameAt(
  snapshots: readonly VehicleState[],
  t: number,
  out: VehicleState,
): VehicleState {
  const i = snapshotIndexAt(snapshots, t);
  const a = snapshots[Math.max(i, 0)] as VehicleState;
  const b = snapshots[i + 1];
  if (i < 0 || b === undefined || a.time === t) return copyInto(a, out);
  const span = b.time - a.time;
  return interpolateVehicleState(a, b, span > 0 ? (t - a.time) / span : 0, out);
}

/** Copies `source` into `out` (both own all their nested objects). */
function copyInto(source: VehicleState, out: VehicleState): VehicleState {
  // Interpolating at t = 0 is not bit-exact for the orientation (slerp), so copy instead: the
  // frame at a snapshot's time is that snapshot.
  const copy = cloneVehicleState(source);
  Object.assign(out, copy);
  return out;
}

/**
 * The cones hidden at replay time `t`: the objects the car had hit by then, in hit order. A cone
 * the car hit leaves the world until the run is reset (owner-review R22), so the replay hides it
 * from its hit on.
 */
export function objectsHitBy(collisions: readonly ReplayCollision[], t: number): number[] {
  const hit: number[] = [];
  for (const c of collisions)
    if (c.time <= t && !hit.includes(c.objectIndex)) hit.push(c.objectIndex);
  return hit;
}

/**
 * The playback clock and the frame it shows. `advance(dtS)` moves the clock by the wall time
 * since the last frame times the speed while playing; `seek(t)` jumps. Playing stops at the end;
 * `play()` at the end starts again from the beginning.
 */
export class ReplayPlayback {
  readonly startTime: number;
  readonly endTime: number;
  private timeValue: number;
  private playingValue = false;
  private speedValue: ReplaySpeed = 1;
  /** Bumped by every jump (`seek`), so a camera with lag knows to snap. */
  private jumpsValue = 0;
  private readonly frameValue: VehicleState;

  constructor(readonly snapshots: readonly VehicleState[]) {
    const first = snapshots[0];
    const last = snapshots[snapshots.length - 1];
    if (first === undefined || last === undefined) throw new RangeError('A replay needs snapshots');
    this.startTime = first.time;
    this.endTime = last.time;
    this.timeValue = first.time;
    this.frameValue = cloneVehicleState(first);
  }

  /** Replay time, s (the run's simulation time). */
  get time(): number {
    return this.timeValue;
  }

  get duration(): number {
    return this.endTime - this.startTime;
  }

  get playing(): boolean {
    return this.playingValue;
  }

  get speed(): ReplaySpeed {
    return this.speedValue;
  }

  get jumps(): number {
    return this.jumpsValue;
  }

  get atEnd(): boolean {
    return this.timeValue >= this.endTime;
  }

  play(): void {
    if (this.atEnd) this.seek(this.startTime);
    this.playingValue = true;
  }

  pause(): void {
    this.playingValue = false;
  }

  /** Plays when paused, pauses when playing. */
  toggle(): void {
    if (this.playingValue) this.pause();
    else this.play();
  }

  setSpeed(speed: ReplaySpeed): void {
    this.speedValue = speed;
  }

  /** Jumps to replay time `t`, s, clamped to the recording. */
  seek(t: number): void {
    const clamped = Math.min(this.endTime, Math.max(this.startTime, Number.isFinite(t) ? t : 0));
    if (clamped !== this.timeValue) this.jumpsValue += 1;
    this.timeValue = clamped;
  }

  /** Moves the clock by `dtS` of wall time (s) while playing; stops at the end. */
  advance(dtS: number): void {
    if (!this.playingValue || !(dtS > 0)) return;
    this.timeValue = Math.min(this.endTime, this.timeValue + dtS * this.speedValue);
    if (this.timeValue >= this.endTime) this.playingValue = false;
  }

  /** The frame at the current time (one object, rewritten by each call). */
  frame(): VehicleState {
    return replayFrameAt(this.snapshots, this.timeValue, this.frameValue);
  }
}
