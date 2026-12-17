/**
 * Interpolation between physics snapshots for rendering (docs/spec.md, section 2: "Rendering
 * interpolates between the two latest snapshots, one snapshot behind real time").
 *
 * The worker posts a decoded-on-arrival `VehicleState` about every 1/60 s. The renderer draws at
 * whatever rate the display runs, so each frame shows a state blended between the two snapshots
 * around a render time that trails the newest snapshot by one snapshot interval. That delay (about
 * 17 ms) means there is almost always a newer snapshot to blend toward, so the car never
 * extrapolates and never jumps when a snapshot arrives a little late.
 *
 * Read-only: the buffer copies nothing back to the physics and the interpolated state it returns
 * is its own object (CLAUDE.md: rendering never writes physics state). The module has no DOM or
 * Three.js dependency, so it runs in Vitest.
 */
import { wrapAngle } from '../physics/frames';
import type { AidActivity, PerWheel, Quat, Vec3, VehicleState, WheelState } from '../physics/types';
import { decodeVehicleState } from '../worker/stateCodec';
import type { SnapshotMessage } from '../worker/protocol';

/** Nominal interval between worker snapshots, s (60 Hz, docs/spec.md, section 2). */
export const SNAPSHOT_INTERVAL_S = 1 / 60;

const TWO_PI = 2 * Math.PI;

/** Linear interpolation, `a` at `t = 0`, `b` at `t = 1`. */
export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/**
 * Interpolates an angle along the shorter arc, rad, result wrapped to (-π, π]. For angles that
 * wrap at ±π, such as the heading.
 */
export function lerpAngle(a: number, b: number, t: number): number {
  return wrapAngle(a + wrapAngle(b - a) * t);
}

/**
 * Interpolates a wheel's spin angle, rad, both ends and the result in [0, 2π).
 *
 * The angle wraps every turn, so the two snapshots alone cannot tell a quarter turn forward from
 * three quarters back, or from a quarter plus a full turn at high speed. The mean spin rate over
 * the interval (rad/s, from the two snapshots) gives the expected turn; the angles then fix the
 * exact value within half a turn of it.
 *
 * @param intervalS time between the two snapshots, s
 */
export function lerpSpinAngle(
  a: number,
  b: number,
  rateA: number,
  rateB: number,
  intervalS: number,
  t: number,
): number {
  const expected = 0.5 * (rateA + rateB) * intervalS;
  const delta = expected + wrapAngle(b - a - expected);
  const angle = (a + delta * t) % TWO_PI;
  return angle < 0 ? angle + TWO_PI : angle;
}

/**
 * Spherical linear interpolation between unit quaternions along the shortest path: `q` and `-q`
 * are the same orientation, so when the two are more than a half turn apart in quaternion space,
 * one is negated first. Writes into `out` (which may be `a` or `b`) and returns it.
 */
export function slerpQuat(a: Quat, b: Quat, t: number, out: Quat): Quat {
  const ax = a.x;
  const ay = a.y;
  const az = a.z;
  const aw = a.w;
  let bx = b.x;
  let by = b.y;
  let bz = b.z;
  let bw = b.w;
  let cos = ax * bx + ay * by + az * bz + aw * bw;
  if (cos < 0) {
    cos = -cos;
    bx = -bx;
    by = -by;
    bz = -bz;
    bw = -bw;
  }
  let wa: number;
  let wb: number;
  if (cos > 0.9995) {
    // Nearly the same orientation: a normalised linear blend is exact enough and avoids 0 / 0.
    wa = 1 - t;
    wb = t;
  } else {
    const angle = Math.acos(cos);
    const sin = Math.sin(angle);
    wa = Math.sin((1 - t) * angle) / sin;
    wb = Math.sin(t * angle) / sin;
  }
  let x = wa * ax + wb * bx;
  let y = wa * ay + wb * by;
  let z = wa * az + wb * bz;
  let w = wa * aw + wb * bw;
  const length = Math.hypot(x, y, z, w);
  x /= length;
  y /= length;
  z /= length;
  w /= length;
  out.x = x;
  out.y = y;
  out.z = z;
  out.w = w;
  return out;
}

function lerpVec3(a: Vec3, b: Vec3, t: number, out: Vec3): void {
  out.x = lerp(a.x, b.x, t);
  out.y = lerp(a.y, b.y, t);
  out.z = lerp(a.z, b.z, t);
}

function copyFour<T>(source: PerWheel<T>): PerWheel<T> {
  return [source[0], source[1], source[2], source[3]];
}

function copyWheel(w: WheelState): WheelState {
  return { ...w };
}

/** A deep copy of a vehicle state, sharing nothing with `state`. */
export function cloneVehicleState(state: VehicleState): VehicleState {
  const activity = (a: AidActivity): AidActivity => ({ ...a, wheels: copyFour(a.wheels) });
  return {
    ...state,
    position: { ...state.position },
    orientation: { ...state.orientation },
    velocityWorld: { ...state.velocityWorld },
    angularVelocityWorld: { ...state.angularVelocityWorld },
    velocity: { ...state.velocity },
    angularVelocity: { ...state.angularVelocity },
    acceleration: { ...state.acceleration },
    wheels: [
      copyWheel(state.wheels[0]),
      copyWheel(state.wheels[1]),
      copyWheel(state.wheels[2]),
      copyWheel(state.wheels[3]),
    ],
    powertrain: { ...state.powertrain },
    aids: {
      abs: { ...activity(state.aids.abs), phase: copyFour(state.aids.abs.phase) },
      tcs: { ...activity(state.aids.tcs), torqueCut: state.aids.tcs.torqueCut },
      esc: {
        ...activity(state.aids.esc),
        torqueCut: state.aids.esc.torqueCut,
        frictionEstimate: state.aids.esc.frictionEstimate,
      },
    },
    input: { ...state.input, aids: { ...state.input.aids } },
  };
}

function interpolateWheel(
  a: WheelState,
  b: WheelState,
  near: WheelState,
  t: number,
  intervalS: number,
  out: WheelState,
): void {
  out.steerAngle = lerp(a.steerAngle, b.steerAngle, t);
  out.spinRate = lerp(a.spinRate, b.spinRate, t);
  out.spinAngle = lerpSpinAngle(a.spinAngle, b.spinAngle, a.spinRate, b.spinRate, intervalS, t);
  out.slipRatio = lerp(a.slipRatio, b.slipRatio, t);
  out.slipAngle = lerp(a.slipAngle, b.slipAngle, t);
  out.load = lerp(a.load, b.load, t);
  out.forceLong = lerp(a.forceLong, b.forceLong, t);
  out.forceLat = lerp(a.forceLat, b.forceLat, t);
  out.frictionUse = lerp(a.frictionUse, b.frictionUse, t);
  out.suspensionCompression = lerp(a.suspensionCompression, b.suspensionCompression, t);
  out.inContact = near.inContact;
  out.surface = near.surface;
  out.brakeTorque = lerp(a.brakeTorque, b.brakeTorque, t);
  out.driveTorque = lerp(a.driveTorque, b.driveTorque, t);
}

function copyActivity(source: AidActivity, out: AidActivity): void {
  out.enabled = source.enabled;
  out.active = source.active;
  out.wheels = source.wheels;
}

/**
 * Blends two snapshots of the same run into `out` and returns it. `t` is 0 at `a`, 1 at `b`.
 *
 * - Positions, velocities, forces and other continuous numbers: linear.
 * - Orientation: shortest-path slerp. Heading, roll and pitch: along the shorter arc.
 * - Wheel spin angle: guided by the spin rate, wrapped to [0, 2π). Steer angles: linear.
 * - Booleans, gear, surface, ABS phase and the step count come from the nearer snapshot: a blend
 *   of two such values means nothing.
 *
 * `out` must not be `a` or `b`. Allocates nothing but the small per-wheel tuples of the discrete
 * fields, which are shared with the nearer snapshot (never mutated).
 */
export function interpolateVehicleState(
  a: VehicleState,
  b: VehicleState,
  t: number,
  out: VehicleState,
): VehicleState {
  const near = t < 0.5 ? a : b;
  const intervalS = b.time - a.time;

  out.time = lerp(a.time, b.time, t);
  out.step = near.step;
  lerpVec3(a.position, b.position, t, out.position);
  slerpQuat(a.orientation, b.orientation, t, out.orientation);
  lerpVec3(a.velocityWorld, b.velocityWorld, t, out.velocityWorld);
  lerpVec3(a.angularVelocityWorld, b.angularVelocityWorld, t, out.angularVelocityWorld);
  lerpVec3(a.velocity, b.velocity, t, out.velocity);
  lerpVec3(a.angularVelocity, b.angularVelocity, t, out.angularVelocity);
  lerpVec3(a.acceleration, b.acceleration, t, out.acceleration);
  out.speed = lerp(a.speed, b.speed, t);
  out.heading = lerpAngle(a.heading, b.heading, t);
  out.bodySlipAngle = lerp(a.bodySlipAngle, b.bodySlipAngle, t);
  out.roll = lerpAngle(a.roll, b.roll, t);
  out.pitch = lerp(a.pitch, b.pitch, t);
  out.yawRateTarget = lerp(a.yawRateTarget, b.yawRateTarget, t);
  out.steeringWheelAngle = lerp(a.steeringWheelAngle, b.steeringWheelAngle, t);
  out.roadWheelAngle = lerp(a.roadWheelAngle, b.roadWheelAngle, t);
  for (let i = 0; i < 4; i++) {
    const k = i as 0 | 1 | 2 | 3;
    interpolateWheel(a.wheels[k], b.wheels[k], near.wheels[k], t, intervalS, out.wheels[k]);
  }
  out.frontFrictionUse = lerp(a.frontFrictionUse, b.frontFrictionUse, t);
  out.rearFrictionUse = lerp(a.rearFrictionUse, b.rearFrictionUse, t);

  out.powertrain.engineRpm = lerp(a.powertrain.engineRpm, b.powertrain.engineRpm, t);
  out.powertrain.engineTorque = lerp(a.powertrain.engineTorque, b.powertrain.engineTorque, t);
  out.powertrain.gear = near.powertrain.gear;
  out.powertrain.clutch = lerp(a.powertrain.clutch, b.powertrain.clutch, t);

  copyActivity(near.aids.abs, out.aids.abs);
  out.aids.abs.phase = near.aids.abs.phase;
  copyActivity(near.aids.tcs, out.aids.tcs);
  out.aids.tcs.torqueCut = lerp(a.aids.tcs.torqueCut, b.aids.tcs.torqueCut, t);
  copyActivity(near.aids.esc, out.aids.esc);
  out.aids.esc.torqueCut = lerp(a.aids.esc.torqueCut, b.aids.esc.torqueCut, t);
  out.aids.esc.frictionEstimate = lerp(a.aids.esc.frictionEstimate, b.aids.esc.frictionEstimate, t);

  out.input.steer = lerp(a.input.steer, b.input.steer, t);
  out.input.throttle = lerp(a.input.throttle, b.input.throttle, t);
  out.input.brake = lerp(a.input.brake, b.input.brake, t);
  out.input.handbrake = near.input.handbrake;
  out.input.aids.abs = near.input.aids.abs;
  out.input.aids.tcs = near.input.aids.tcs;
  out.input.aids.esc = near.input.aids.esc;

  out.collision = near.collision;
  return out;
}

export interface SnapshotBufferOptions {
  /** How far the render time trails the newest snapshot, s. Default: one snapshot interval. */
  delayS?: number;
  /** Snapshots kept, at least 2. Default 8. */
  capacity?: number;
  /**
   * Time constant, s, over which the render clock closes a gap to its target by running at most
   * 50 % fast or slow. Absorbs jitter in snapshot arrival without jumps. Default 0.1.
   */
  correctionS?: number;
  /** A render clock further behind its target than this, s, jumps to it. Default 0.25. */
  resyncS?: number;
}

/** Slowest simulation rate the render clock follows, as a fraction of real time. */
const MIN_SIMULATION_RATE = 0.05;
/** Wall time, s, the arrivals held must span before their rate is trusted (else real time). */
const MIN_RATE_SPAN_S = 0.03;

/**
 * The latest snapshots of the current run and a render clock that trails them.
 *
 * Use: `startRun(runId)` when the main thread sends `loadScenario` or `reset` (the id it put in the
 * message), together with `CameraRig.snap()` so the chase camera does not swing; `pushMessage` (or `push`) for every snapshot; `sample(nowS)` once per animation frame
 * with the wall clock in seconds. Snapshots of any other run are dropped (worker messages in flight
 * from an abandoned run, docs: src/worker/protocol.ts). After a pause, the clock waits at the
 * newest snapshot until snapshots resume, then eases back to one interval behind.
 *
 * The render clock runs at the simulation's own rate: snapshot times against their arrival times
 * on the wall clock. When the worker cannot keep up it slows the simulation rather than skipping
 * steps (spec 2), and the picture slows with it, smoothly, instead of catching up with each
 * snapshot and then freezing on it. Gaps longer than `resyncS` (a pause, a stall) do not count.
 */
export class SnapshotBuffer {
  readonly delayS: number;
  readonly capacity: number;
  private readonly correctionS: number;
  private readonly resyncS: number;

  /** Snapshots in time order, oldest first. */
  private readonly states: VehicleState[] = [];
  /** Wall time, s, each snapshot arrived; `undefined` until stamped by the next `sample`. */
  private readonly arrivals: (number | undefined)[] = [];
  private runId: number | undefined;
  private clockS: number | undefined;
  private lastNowS: number | undefined;
  private output: VehicleState | undefined;

  constructor(options: SnapshotBufferOptions = {}) {
    this.delayS = options.delayS ?? SNAPSHOT_INTERVAL_S;
    this.capacity = Math.max(2, options.capacity ?? 8);
    this.correctionS = options.correctionS ?? 0.1;
    this.resyncS = options.resyncS ?? 0.25;
  }

  /** The run whose snapshots are kept; `undefined` before the first `startRun`. */
  get currentRunId(): number | undefined {
    return this.runId;
  }

  /** Number of snapshots held. */
  get size(): number {
    return this.states.length;
  }

  /** The newest snapshot held, or `undefined`. Read only. */
  get newest(): Readonly<VehicleState> | undefined {
    return this.states[this.states.length - 1];
  }

  /** Forgets every snapshot and keeps only those of `runId` from now on. */
  startRun(runId: number): void {
    this.runId = runId;
    this.states.length = 0;
    this.arrivals.length = 0;
    this.clockS = undefined;
    this.lastNowS = undefined;
  }

  /**
   * Adds a snapshot message: decodes it only if it belongs to the current run. Returns whether it
   * was kept. `arrivalS` is the wall time it arrived, on the clock given to `sample`; without it,
   * the next `sample` stamps it.
   */
  pushMessage(message: SnapshotMessage, arrivalS?: number): boolean {
    if (message.runId !== this.runId) return false;
    return this.push(message.runId, decodeVehicleState(message.state), arrivalS);
  }

  /**
   * Adds a decoded snapshot. The buffer keeps the object (do not change it afterwards). Dropped,
   * returning false, when it belongs to another run or is not newer than the newest snapshot.
   * `arrivalS` as for `pushMessage`.
   */
  push(runId: number, state: VehicleState, arrivalS?: number): boolean {
    if (runId !== this.runId) return false;
    const newest = this.newest;
    if (newest !== undefined && state.time <= newest.time) return false;
    this.states.push(state);
    this.arrivals.push(arrivalS);
    if (this.states.length > this.capacity) {
      this.states.shift();
      this.arrivals.shift();
    }
    return true;
  }

  /**
   * Simulation seconds per wall second over the snapshots held, in [MIN_SIMULATION_RATE, 1]: 1 in
   * real time, below 1 when the worker runs slow. Intervals longer than `resyncS` on the wall clock
   * (pause, stall) are left out; a burst of late snapshots reads as real time (clamped to 1).
   */
  get simulationRate(): number {
    let simS = 0;
    let wallS = 0;
    for (let i = 1; i < this.states.length; i++) {
      const a = this.arrivals[i - 1];
      const b = this.arrivals[i];
      if (a === undefined || b === undefined) continue;
      const dWall = b - a;
      if (dWall > this.resyncS) continue;
      simS += (this.states[i] as VehicleState).time - (this.states[i - 1] as VehicleState).time;
      wallS += Math.max(0, dWall);
    }
    if (wallS < MIN_RATE_SPAN_S) return 1;
    return Math.min(1, Math.max(MIN_SIMULATION_RATE, simS / wallS));
  }

  /**
   * The state to draw at wall time `nowS` (s, any monotonic clock such as
   * `performance.now() / 1000`), or `undefined` before the first snapshot. The returned object is
   * reused by the next call: read it, do not keep it.
   */
  sample(nowS: number): Readonly<VehicleState> | undefined {
    const first = this.states[0];
    const newest = this.newest;
    if (first === undefined || newest === undefined) return undefined;
    this.output ??= cloneVehicleState(newest);
    for (let i = this.arrivals.length - 1; i >= 0 && this.arrivals[i] === undefined; i--) {
      this.arrivals[i] = nowS;
    }

    const target = newest.time - this.delayS;
    if (this.clockS === undefined || this.lastNowS === undefined) {
      this.clockS = target;
    } else {
      // Wall time elapsed, in simulation seconds at the simulation's current rate.
      const dtS = Math.max(0, nowS - this.lastNowS) * this.simulationRate;
      // Where the clock should be now, against where running at the simulation rate would put it.
      const gap = target - (this.clockS + dtS);
      if (gap > this.resyncS) {
        // Far behind (snapshots arrived in a burst): jump. Far ahead is held by the clamp below.
        this.clockS = target;
      } else {
        // Run the clock a little fast or slow to close the gap: never backward, never a jump.
        const rate = Math.min(1.5, Math.max(0.5, 1 + gap / this.correctionS));
        this.clockS += dtS * rate;
      }
      // Never past the newest snapshot: when snapshots stop (pause, a stalled worker), hold it.
      // Never before the oldest one held: after a burst, skip ahead rather than freeze on it.
      this.clockS = Math.min(Math.max(this.clockS, first.time), newest.time);
    }
    this.lastNowS = nowS;
    return this.stateAt(this.clockS);
  }

  /**
   * The state at simulation time `timeS`, clamped to the snapshots held, or `undefined` when
   * empty. The returned object is reused by the next call.
   */
  stateAt(timeS: number): Readonly<VehicleState> | undefined {
    const states = this.states;
    const first = states[0];
    const newest = this.newest;
    if (first === undefined || newest === undefined) return undefined;
    this.output ??= cloneVehicleState(newest);
    if (states.length === 1 || timeS >= newest.time) {
      const before = states[states.length - 2] ?? newest;
      return interpolateVehicleState(before, newest, 1, this.output);
    }
    if (timeS <= first.time) {
      const after = states[1] ?? first;
      return interpolateVehicleState(first, after, 0, this.output);
    }
    let i = states.length - 2;
    while (i > 0 && (states[i] as VehicleState).time > timeS) i--;
    const a = states[i] as VehicleState;
    const b = states[i + 1] as VehicleState;
    return interpolateVehicleState(a, b, (timeS - a.time) / (b.time - a.time), this.output);
  }

  /** The render clock, simulation seconds, or `undefined` before the first `sample`. */
  get renderTimeS(): number | undefined {
    return this.clockS;
  }
}
