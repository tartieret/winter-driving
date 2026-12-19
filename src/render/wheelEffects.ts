/**
 * What the wheels leave on the snow (#108): tire tracks (./tireTracks.ts) and snow spray
 * (./snowSpray.ts), driven by the interpolated render state the car is drawn from: the body pose,
 * each wheel's steer, spin, suspension travel and contact, and the slip angle, slip ratio and load
 * the snapshot carries. Render only: it reads the state and never writes it (Product Rule 1), and
 * nothing here acts on the car.
 *
 * Time is the state's own (`VehicleState.time`): a paused run freezes the spray, a replay plays it
 * at the replay's pace, and a state earlier than the last one (a restart, a replay scrubbed back
 * or started again, the next part of a drill) clears the tracks and the spray. A gap of more than `EFFECTS_MAX_GAP_S`, or a contact point
 * moving farther than the car could drive in the time (./tireTracks.ts, `maxTrackStep`), breaks
 * the tracks instead of joining them across the gap. A slow frame rate only makes the segments
 * longer.
 *
 * Frames as in ./sedan.ts: the model faces -Z with Y up, origin at the centre of gravity; the
 * world frame is the renderer's.
 */

import { Group } from 'three';
import type { PerWheel, VehicleState, WheelState } from '../physics/types';
import type { RenderSettings } from './quality';
import type { SedanDimensions } from './sedan';
import { SnowSpray } from './snowSpray';
import { TireTracks, maxTrackStep, type TrackSample } from './tireTracks';

/** What the effects read from the vehicle state. A full `VehicleState` satisfies it. */
export type WheelEffectsState = Pick<VehicleState, 'time' | 'position' | 'orientation'> & {
  wheels: PerWheel<
    Pick<
      WheelState,
      | 'steerAngle'
      | 'spinRate'
      | 'suspensionCompression'
      | 'slipAngle'
      | 'slipRatio'
      | 'load'
      | 'inContact'
      | 'surface'
    >
  >;
};

/** The preset fields the effects read. */
export type WheelEffectsQuality = Pick<
  RenderSettings,
  'trackLength' | 'sprayParticles' | 'materialTier'
>;

/**
 * Gap in the state's time beyond which the tracks break rather than join, s: a replay scrubbed
 * forward, a stalled tab. Longer than a frame at any usable frame rate.
 */
export const EFFECTS_MAX_GAP_S = 0.5;

/**
 * Snow thrown per wheel, particles: per metre of travel above `minSpeed` m/s, and per metre of
 * slip (the tread sliding over the snow), at the reference pool size; a larger pool throws more
 * in proportion.
 */
export const SPRAY_RATE = {
  perMetre: 2,
  minSpeed: 2,
  perSlipMetre: 12,
  referencePool: 240,
} as const;
/** Most particles one wheel throws in one update. */
const SPRAY_MAX_PER_UPDATE = 16;

/** One wheel's contact point and axes this frame, world frame. */
export interface WheelFrame {
  /** Contact point under the wheel centre, m. */
  cx: number;
  cy: number;
  cz: number;
  /** The wheel's forward direction (steered), unit. */
  fx: number;
  fy: number;
  fz: number;
  /** The wheel's axle, pointing left, unit. */
  lx: number;
  ly: number;
  lz: number;
  /** The body's up axis, unit. */
  ux: number;
  uy: number;
  uz: number;
}

/** A zeroed wheel frame. */
export function wheelFrame(): WheelFrame {
  return { cx: 0, cy: 0, cz: 0, fx: 0, fy: 0, fz: -1, lx: -1, ly: 0, lz: 0, ux: 0, uy: 1, uz: 0 };
}

/** Rotates (x, y, z) by the unit quaternion q into `out[0..2]`. */
function rotate(
  q: VehicleState['orientation'],
  x: number,
  y: number,
  z: number,
  out: Float64Array,
): void {
  // v' = v + 2w (q×v) + 2 q×(q×v)
  const tx = 2 * (q.y * z - q.z * y);
  const ty = 2 * (q.z * x - q.x * z);
  const tz = 2 * (q.x * y - q.y * x);
  out[0] = x + q.w * tx + (q.y * tz - q.z * ty);
  out[1] = y + q.w * ty + (q.z * tx - q.x * tz);
  out[2] = z + q.w * tz + (q.x * ty - q.y * tx);
}

const v3 = new Float64Array(3);

/** A wheel centre at rest in the model's frame, m (./sedan.ts, `wheelCentres`). */
export type WheelCentre = Readonly<{ x: number; y: number; z: number }>;

/**
 * Each wheel's contact point and axes from the state (wheel order FL, FR, RL, RR), into `out`:
 * the wheel centre where the model draws it (`centres`, from ./sedan.ts `wheelCentres`, moved up
 * by the suspension compression beyond static), the contact point one tyre radius below it along
 * the body's up axis.
 */
export function wheelFrames(
  state: WheelEffectsState,
  dims: SedanDimensions,
  centres: PerWheel<WheelCentre>,
  out: readonly WheelFrame[],
): void {
  const q = state.orientation;
  const p = state.position;
  rotate(q, 0, 1, 0, v3);
  const ux = v3[0] as number;
  const uy = v3[1] as number;
  const uz = v3[2] as number;
  for (let i = 0; i < 4; i++) {
    const f = out[i];
    if (!f) continue;
    const c = centres[i as 0 | 1 | 2 | 3];
    const wheel = state.wheels[i as 0 | 1 | 2 | 3];
    const atRest = i < 2 ? dims.staticCompressionFront : dims.staticCompressionRear;
    const y = c.y + (wheel.suspensionCompression - atRest) - dims.tireRadius;
    rotate(q, c.x, y, c.z, v3);
    f.cx = p.x + (v3[0] as number);
    f.cy = p.y + (v3[1] as number);
    f.cz = p.z + (v3[2] as number);
    // Steered +left about the model's +Y: forward (0, 0, -1) and left (-1, 0, 0) turn with it.
    const s = Math.sin(wheel.steerAngle);
    const k = Math.cos(wheel.steerAngle);
    rotate(q, -s, 0, -k, v3);
    f.fx = v3[0] as number;
    f.fy = v3[1] as number;
    f.fz = v3[2] as number;
    rotate(q, -k, 0, s, v3);
    f.lx = v3[0] as number;
    f.ly = v3[1] as number;
    f.lz = v3[2] as number;
    f.ux = ux;
    f.uy = uy;
    f.uz = uz;
  }
}

export class WheelEffects {
  /** The tracks and the spray: add it to the scene beside the car. */
  readonly group = new Group();
  readonly tracks: TireTracks;
  readonly spray: SnowSpray;

  private readonly dims: SedanDimensions;
  private readonly centres: PerWheel<WheelCentre>;
  private readonly now = [wheelFrame(), wheelFrame(), wheelFrame(), wheelFrame()] as const;
  private readonly before = [wheelFrame(), wheelFrame(), wheelFrame(), wheelFrame()] as const;
  private readonly sample: TrackSample = {
    x: 0,
    y: 0,
    z: 0,
    upX: 0,
    upY: 1,
    upZ: 0,
    slipAngle: 0,
    slipRatio: 0,
    load: 0,
    onSnow: false,
  };
  /** Fractions of a particle owed per wheel, carried to the next update. */
  private readonly owed = new Float64Array(4);
  private lastTime: number | undefined;
  /** Distance travelled since the last clear, m: the farthest any contact point moved, summed. */
  private distance = 0;

  /** `centres`: the wheel centres at rest in the model's frame (./sedan.ts, `wheelCentres`). */
  constructor(
    dims: SedanDimensions,
    centres: PerWheel<WheelCentre>,
    quality?: WheelEffectsQuality,
  ) {
    this.dims = dims;
    this.centres = centres;
    this.tracks = new TireTracks(
      dims.tireWidth,
      quality?.trackLength ?? 150,
      quality?.materialTier,
    );
    this.spray = new SnowSpray(quality?.sprayParticles ?? 0);
    this.group.name = 'wheel-effects';
    this.group.add(this.tracks.mesh, this.spray.points);
  }

  /** Applies the preset's track length, spray pool and material tier. */
  applyQuality(quality: WheelEffectsQuality): void {
    if (quality.trackLength !== this.tracks.length) this.tracks.setLength(quality.trackLength);
    if (quality.sprayParticles !== this.spray.maxParticles)
      this.spray.setCapacity(quality.sprayParticles);
    this.tracks.setTier(quality.materialTier);
  }

  /** Removes the tracks and the spray (a new run). */
  clear(): void {
    this.tracks.clear();
    this.spray.clear();
    this.owed.fill(0);
    this.lastTime = undefined;
    this.distance = 0;
    this.tracks.setHead(0);
  }

  /** Moves the effects on to `state` (see the module comment). Reads the state only. */
  update(state: WheelEffectsState): void {
    const t = state.time;
    if (this.lastTime !== undefined && t < this.lastTime) this.clear();
    if (this.lastTime === undefined) {
      this.lastTime = t;
      wheelFrames(state, this.dims, this.centres, this.before);
      return;
    }
    const dt = t - this.lastTime;
    if (dt <= 0) return;
    this.lastTime = t;
    wheelFrames(state, this.dims, this.centres, this.now);
    if (dt > EFFECTS_MAX_GAP_S) {
      for (let i = 0; i < 4; i++) this.tracks.breakTrack(i);
      this.spray.clear();
      this.swap();
      return;
    }
    const maxStep = maxTrackStep(dt);
    let farthest = 0;
    for (let i = 0; i < 4; i++) {
      const a = this.before[i] as WheelFrame;
      const b = this.now[i] as WheelFrame;
      const step = Math.hypot(b.cx - a.cx, b.cy - a.cy, b.cz - a.cz);
      if (step <= maxStep) farthest = Math.max(farthest, step);
    }
    this.distance += farthest;
    for (let i = 0; i < 4; i++) this.updateWheel(i, state, dt, maxStep);
    this.tracks.setHead(this.distance);
    this.spray.step(dt);
    this.swap();
  }

  /** Frees the GPU resources. */
  dispose(): void {
    this.tracks.dispose();
    this.spray.dispose();
  }

  private updateWheel(i: number, state: WheelEffectsState, dt: number, maxStep: number): void {
    const wheel = state.wheels[i as 0 | 1 | 2 | 3];
    const a = this.before[i] as WheelFrame;
    const b = this.now[i] as WheelFrame;
    const onSnow = wheel.inContact && wheel.surface === 'packedSnow';
    const s = this.sample;
    s.x = b.cx;
    s.y = b.cy;
    s.z = b.cz;
    s.upX = b.ux;
    s.upY = b.uy;
    s.upZ = b.uz;
    s.slipAngle = wheel.slipAngle;
    s.slipRatio = wheel.slipRatio;
    s.load = wheel.load;
    s.onSnow = onSnow;
    this.tracks.add(i, s, this.distance, maxStep);

    if (!onSnow || this.spray.maxParticles === 0) {
      this.owed[i] = 0;
      return;
    }
    const dx = b.cx - a.cx;
    const dy = b.cy - a.cy;
    const dz = b.cz - a.cz;
    const step = Math.hypot(dx, dy, dz);
    if (step > maxStep) return;
    // The contact point's velocity along the wheel and across it, m/s.
    const vLong = (dx * b.fx + dy * b.fy + dz * b.fz) / dt;
    const vLat = (dx * b.lx + dy * b.ly + dz * b.lz) / dt;
    // The tread's speed over the snow along the wheel: + spinning, - locked or braking hard.
    const slipLong = wheel.spinRate * this.dims.tireRadius - vLong;
    const slipSpeed = Math.hypot(slipLong, vLat);
    const speed = step / dt;
    const scale = this.spray.maxParticles / SPRAY_RATE.referencePool;
    const rate =
      scale *
      (SPRAY_RATE.perMetre * Math.max(0, speed - SPRAY_RATE.minSpeed) +
        SPRAY_RATE.perSlipMetre * slipSpeed);
    const owed = (this.owed[i] as number) + rate * dt;
    const n = Math.min(Math.floor(owed), SPRAY_MAX_PER_UPDATE);
    this.owed[i] = owed - Math.floor(owed);
    const spray = this.spray;
    // Faster and slipping tyres throw the snow higher, m/s.
    const lift = 0.8 + 0.06 * speed + 2 * Math.min(1, slipSpeed / 5);
    for (let k = 0; k < n; k++) {
      const across = (spray.rand() - 0.5) * this.dims.tireWidth;
      const scatterLong = (spray.rand() - 0.5) * 0.8;
      const scatterLat = (spray.rand() - 0.5) * 0.8;
      // Most of the contact point's motion, the snow the tread flings back (or pushes ahead when
      // locked) and the snow a sliding tyre pushes sideways, and a toss upward.
      const along = 0.3 * vLong - 0.45 * slipLong + scatterLong;
      const side = 0.65 * vLat + scatterLat;
      const up = lift * (0.4 + 0.6 * spray.rand());
      const vx = b.fx * along + b.lx * side + b.ux * up;
      const vy = b.fy * along + b.ly * side + b.uy * up;
      const vz = b.fz * along + b.lz * side + b.uz * up;
      // Spread over the update, so a frame's particles do not leave in one clump.
      const lag = spray.rand() * dt;
      spray.emit(
        b.cx + b.lx * across + b.ux * 0.04 + vx * lag,
        b.cy + b.ly * across + b.uy * 0.04 + vy * lag,
        b.cz + b.lz * across + b.uz * 0.04 + vz * lag,
        vx,
        vy,
        vz,
      );
    }
  }

  private swap(): void {
    for (let i = 0; i < 4; i++) Object.assign(this.before[i] as WheelFrame, this.now[i]);
  }
}
