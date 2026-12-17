/**
 * Binary codec for a full `VehicleState` (src/physics/types.ts).
 *
 * The physics worker sends one encoded state per snapshot (docs/spec.md, section 2) as a
 * transferable `ArrayBuffer`, and the replay format stores its 60 Hz snapshots with the same codec
 * (spec 8.3, W6). Both functions are pure and run on either thread or in Vitest.
 *
 * ## Layout
 *
 * A snapshot is `STATE_SLOT_COUNT` consecutive 64-bit floats (`STATE_SNAPSHOT_BYTES` bytes) in the
 * platform's byte order (little-endian on every platform browsers run on). Every field is one
 * slot, at the slot index `STATE_SLOTS` (body) or `WHEEL_BASE_SLOT + wheel * WHEEL_STRIDE +
 * WHEEL_SLOTS` (wheels, in the order FL, FR, RL, RR) gives:
 *
 * - numbers are stored as they are (full double precision, so decoding gives the same value);
 * - booleans are 1 (true) or 0 (false);
 * - a surface is its index in `SURFACE_IDS`;
 * - an ABS phase is its index in `ABS_PHASES`.
 *
 * The codec does not check values: it writes NaN and infinities as they are, and decoding trusts
 * the buffer. A state with a non-finite number is a model error: the worker loop (#20) reports it
 * as an `error` with code `internal` instead of encoding it. Stored replays are input to the app,
 * so the replay reader (#7) validates decoded states before use.
 *
 * | Slots   | Content                                                              |
 * | ------- | -------------------------------------------------------------------- |
 * | 0..1    | time, step                                                           |
 * | 2..4    | position x, y, z                                                     |
 * | 5..8    | orientation x, y, z, w                                               |
 * | 9..11   | velocityWorld x, y, z                                                |
 * | 12..14  | angularVelocityWorld x, y, z                                         |
 * | 15..17  | velocity x, y, z                                                     |
 * | 18..20  | angularVelocity x, y, z                                              |
 * | 21..23  | acceleration x, y, z                                                 |
 * | 24..31  | speed, heading, bodySlipAngle, roll, pitch, yawRateTarget,           |
 * |         | steeringWheelAngle, roadWheelAngle                                   |
 * | 32..33  | frontFrictionUse, rearFrictionUse                                    |
 * | 34      | collision                                                            |
 * | 35..38  | powertrain engineRpm, engineTorque, gear, clutch                     |
 * | 39..48  | aids.abs enabled, active, wheels[4], phase[4]                        |
 * | 49..55  | aids.tcs enabled, active, wheels[4], torqueCut                       |
 * | 56..63  | aids.esc enabled, active, wheels[4], torqueCut, frictionEstimate     |
 * | 64..70  | input steer, throttle, brake, handbrake, aids.abs, aids.tcs, aids.esc|
 * | 71..126 | wheels FL, FR, RL, RR, `WHEEL_STRIDE` (14) slots each, see below     |
 *
 * Per wheel, from its first slot: steerAngle, spinRate, spinAngle, slipRatio, slipAngle, load,
 * forceLong, forceLat, frictionUse, suspensionCompression, inContact, surface, brakeTorque,
 * driveTorque.
 *
 * ## Changing the layout
 *
 * Append fields, never move one, and bump `STATE_LAYOUT_VERSION` and the worker
 * `PROTOCOL_VERSION`: stored replays carry the layout version they were written with.
 */

import type { AbsPhase, PerWheel, SurfaceId, VehicleState, WheelState } from '../physics/types';
import { SURFACE_IDS } from '../physics/types';

/** Version of the layout below. Bump it on any change to the slots. */
export const STATE_LAYOUT_VERSION = 1;

/**
 * ABS modulator phases in their binary code order: a phase is encoded as its index here. Append
 * new phases, never reorder.
 */
export const ABS_PHASES = [
  'off',
  'build',
  'hold',
  'release',
] as const satisfies readonly AbsPhase[];

// Compile-time check: ABS_PHASES lists every AbsPhase.
type MissingAbsPhase = Exclude<AbsPhase, (typeof ABS_PHASES)[number]>;
const absPhasesComplete: [MissingAbsPhase] extends [never] ? true : never = true;
void absPhasesComplete;

/** Slot index of each body field (one slot = one 64-bit float). */
export const STATE_SLOTS = {
  time: 0,
  step: 1,
  positionX: 2,
  positionY: 3,
  positionZ: 4,
  orientationX: 5,
  orientationY: 6,
  orientationZ: 7,
  orientationW: 8,
  velocityWorldX: 9,
  velocityWorldY: 10,
  velocityWorldZ: 11,
  angularVelocityWorldX: 12,
  angularVelocityWorldY: 13,
  angularVelocityWorldZ: 14,
  velocityX: 15,
  velocityY: 16,
  velocityZ: 17,
  angularVelocityX: 18,
  angularVelocityY: 19,
  angularVelocityZ: 20,
  accelerationX: 21,
  accelerationY: 22,
  accelerationZ: 23,
  speed: 24,
  heading: 25,
  bodySlipAngle: 26,
  roll: 27,
  pitch: 28,
  yawRateTarget: 29,
  steeringWheelAngle: 30,
  roadWheelAngle: 31,
  frontFrictionUse: 32,
  rearFrictionUse: 33,
  collision: 34,
  engineRpm: 35,
  engineTorque: 36,
  gear: 37,
  clutch: 38,
  absEnabled: 39,
  absActive: 40,
  /** First of four slots, wheel order. */
  absWheels: 41,
  /** First of four slots, wheel order. */
  absPhase: 45,
  tcsEnabled: 49,
  tcsActive: 50,
  /** First of four slots, wheel order. */
  tcsWheels: 51,
  tcsTorqueCut: 55,
  escEnabled: 56,
  escActive: 57,
  /** First of four slots, wheel order. */
  escWheels: 58,
  escTorqueCut: 62,
  escFrictionEstimate: 63,
  inputSteer: 64,
  inputThrottle: 65,
  inputBrake: 66,
  inputHandbrake: 67,
  inputAbs: 68,
  inputTcs: 69,
  inputEsc: 70,
} as const;

/** Slot of the first wheel's first field. */
export const WHEEL_BASE_SLOT = 71;

/** Slot of each wheel field, relative to the wheel's first slot. */
export const WHEEL_SLOTS = {
  steerAngle: 0,
  spinRate: 1,
  spinAngle: 2,
  slipRatio: 3,
  slipAngle: 4,
  load: 5,
  forceLong: 6,
  forceLat: 7,
  frictionUse: 8,
  suspensionCompression: 9,
  inContact: 10,
  surface: 11,
  brakeTorque: 12,
  driveTorque: 13,
} as const satisfies Record<keyof WheelState, number>;

/** Slots per wheel. */
export const WHEEL_STRIDE = 14;

/** Slots in one encoded state. */
export const STATE_SLOT_COUNT = WHEEL_BASE_SLOT + 4 * WHEEL_STRIDE;

/** Bytes in one encoded state. */
export const STATE_SNAPSHOT_BYTES = STATE_SLOT_COUNT * Float64Array.BYTES_PER_ELEMENT;

function view(buffer: ArrayBuffer, byteOffset: number): Float64Array {
  if (!Number.isInteger(byteOffset) || byteOffset < 0 || byteOffset % 8 !== 0) {
    throw new RangeError(`State offset must be a non-negative multiple of 8 bytes: ${byteOffset}`);
  }
  if (byteOffset + STATE_SNAPSHOT_BYTES > buffer.byteLength) {
    throw new RangeError(
      `Buffer of ${buffer.byteLength} bytes too short for a state at byte ${byteOffset}`,
    );
  }
  return new Float64Array(buffer, byteOffset, STATE_SLOT_COUNT);
}

const bit = (b: boolean): number => (b ? 1 : 0);

function writeFour(f: Float64Array, slot: number, values: PerWheel<number>): void {
  f[slot] = values[0];
  f[slot + 1] = values[1];
  f[slot + 2] = values[2];
  f[slot + 3] = values[3];
}

function bits(values: PerWheel<boolean>): PerWheel<number> {
  return [bit(values[0]), bit(values[1]), bit(values[2]), bit(values[3])];
}

function surfaceCode(surface: SurfaceId): number {
  const code = SURFACE_IDS.indexOf(surface);
  if (code < 0) throw new RangeError(`Unknown surface: ${String(surface)}`);
  return code;
}

function absPhaseCode(phase: AbsPhase): number {
  const code = ABS_PHASES.indexOf(phase);
  if (code < 0) throw new RangeError(`Unknown ABS phase: ${String(phase)}`);
  return code;
}

/**
 * Writes `state` into `target` at `byteOffset` (a multiple of 8) and returns `target`. Without a
 * target, allocates a new buffer of `STATE_SNAPSHOT_BYTES`. Throws a `RangeError` if the target is
 * too short, or the state holds an unknown surface or ABS phase.
 */
export function encodeVehicleState(
  state: VehicleState,
  target: ArrayBuffer = new ArrayBuffer(STATE_SNAPSHOT_BYTES),
  byteOffset = 0,
): ArrayBuffer {
  const f = view(target, byteOffset);
  const s = STATE_SLOTS;

  f[s.time] = state.time;
  f[s.step] = state.step;
  f[s.positionX] = state.position.x;
  f[s.positionY] = state.position.y;
  f[s.positionZ] = state.position.z;
  f[s.orientationX] = state.orientation.x;
  f[s.orientationY] = state.orientation.y;
  f[s.orientationZ] = state.orientation.z;
  f[s.orientationW] = state.orientation.w;
  f[s.velocityWorldX] = state.velocityWorld.x;
  f[s.velocityWorldY] = state.velocityWorld.y;
  f[s.velocityWorldZ] = state.velocityWorld.z;
  f[s.angularVelocityWorldX] = state.angularVelocityWorld.x;
  f[s.angularVelocityWorldY] = state.angularVelocityWorld.y;
  f[s.angularVelocityWorldZ] = state.angularVelocityWorld.z;
  f[s.velocityX] = state.velocity.x;
  f[s.velocityY] = state.velocity.y;
  f[s.velocityZ] = state.velocity.z;
  f[s.angularVelocityX] = state.angularVelocity.x;
  f[s.angularVelocityY] = state.angularVelocity.y;
  f[s.angularVelocityZ] = state.angularVelocity.z;
  f[s.accelerationX] = state.acceleration.x;
  f[s.accelerationY] = state.acceleration.y;
  f[s.accelerationZ] = state.acceleration.z;
  f[s.speed] = state.speed;
  f[s.heading] = state.heading;
  f[s.bodySlipAngle] = state.bodySlipAngle;
  f[s.roll] = state.roll;
  f[s.pitch] = state.pitch;
  f[s.yawRateTarget] = state.yawRateTarget;
  f[s.steeringWheelAngle] = state.steeringWheelAngle;
  f[s.roadWheelAngle] = state.roadWheelAngle;
  f[s.frontFrictionUse] = state.frontFrictionUse;
  f[s.rearFrictionUse] = state.rearFrictionUse;
  f[s.collision] = bit(state.collision);

  const p = state.powertrain;
  f[s.engineRpm] = p.engineRpm;
  f[s.engineTorque] = p.engineTorque;
  f[s.gear] = p.gear;
  f[s.clutch] = p.clutch;

  const { abs, tcs, esc } = state.aids;
  f[s.absEnabled] = bit(abs.enabled);
  f[s.absActive] = bit(abs.active);
  writeFour(f, s.absWheels, bits(abs.wheels));
  writeFour(f, s.absPhase, [
    absPhaseCode(abs.phase[0]),
    absPhaseCode(abs.phase[1]),
    absPhaseCode(abs.phase[2]),
    absPhaseCode(abs.phase[3]),
  ]);
  f[s.tcsEnabled] = bit(tcs.enabled);
  f[s.tcsActive] = bit(tcs.active);
  writeFour(f, s.tcsWheels, bits(tcs.wheels));
  f[s.tcsTorqueCut] = tcs.torqueCut;
  f[s.escEnabled] = bit(esc.enabled);
  f[s.escActive] = bit(esc.active);
  writeFour(f, s.escWheels, bits(esc.wheels));
  f[s.escTorqueCut] = esc.torqueCut;
  f[s.escFrictionEstimate] = esc.frictionEstimate;

  const i = state.input;
  f[s.inputSteer] = i.steer;
  f[s.inputThrottle] = i.throttle;
  f[s.inputBrake] = i.brake;
  f[s.inputHandbrake] = bit(i.handbrake);
  f[s.inputAbs] = bit(i.aids.abs);
  f[s.inputTcs] = bit(i.aids.tcs);
  f[s.inputEsc] = bit(i.aids.esc);

  const w = WHEEL_SLOTS;
  state.wheels.forEach((wheel, index) => {
    const base = WHEEL_BASE_SLOT + index * WHEEL_STRIDE;
    f[base + w.steerAngle] = wheel.steerAngle;
    f[base + w.spinRate] = wheel.spinRate;
    f[base + w.spinAngle] = wheel.spinAngle;
    f[base + w.slipRatio] = wheel.slipRatio;
    f[base + w.slipAngle] = wheel.slipAngle;
    f[base + w.load] = wheel.load;
    f[base + w.forceLong] = wheel.forceLong;
    f[base + w.forceLat] = wheel.forceLat;
    f[base + w.frictionUse] = wheel.frictionUse;
    f[base + w.suspensionCompression] = wheel.suspensionCompression;
    f[base + w.inContact] = bit(wheel.inContact);
    f[base + w.surface] = surfaceCode(wheel.surface);
    f[base + w.brakeTorque] = wheel.brakeTorque;
    f[base + w.driveTorque] = wheel.driveTorque;
  });

  return target;
}

/** Reads one slot; the view always has `STATE_SLOT_COUNT` slots, so the index is in range. */
function at(f: Float64Array, slot: number): number {
  return f[slot] as number;
}

function decodeSurface(code: number): SurfaceId {
  const surface = SURFACE_IDS[code];
  if (surface === undefined) throw new RangeError(`Unknown surface code: ${code}`);
  return surface;
}

function decodeAbsPhase(code: number): AbsPhase {
  const phase = ABS_PHASES[code];
  if (phase === undefined) throw new RangeError(`Unknown ABS phase code: ${code}`);
  return phase;
}

function readBools(f: Float64Array, slot: number): PerWheel<boolean> {
  return [at(f, slot) !== 0, at(f, slot + 1) !== 0, at(f, slot + 2) !== 0, at(f, slot + 3) !== 0];
}

function readWheel(f: Float64Array, index: number): WheelState {
  const base = WHEEL_BASE_SLOT + index * WHEEL_STRIDE;
  const w = WHEEL_SLOTS;
  return {
    steerAngle: at(f, base + w.steerAngle),
    spinRate: at(f, base + w.spinRate),
    spinAngle: at(f, base + w.spinAngle),
    slipRatio: at(f, base + w.slipRatio),
    slipAngle: at(f, base + w.slipAngle),
    load: at(f, base + w.load),
    forceLong: at(f, base + w.forceLong),
    forceLat: at(f, base + w.forceLat),
    frictionUse: at(f, base + w.frictionUse),
    suspensionCompression: at(f, base + w.suspensionCompression),
    inContact: at(f, base + w.inContact) !== 0,
    surface: decodeSurface(at(f, base + w.surface)),
    brakeTorque: at(f, base + w.brakeTorque),
    driveTorque: at(f, base + w.driveTorque),
  };
}

/**
 * Reads the state at `byteOffset` (a multiple of 8) of `buffer`. Throws a `RangeError` if the
 * buffer is too short or holds an unknown surface or ABS phase code.
 */
export function decodeVehicleState(buffer: ArrayBuffer, byteOffset = 0): VehicleState {
  const f = view(buffer, byteOffset);
  const s = STATE_SLOTS;
  const vec = (x: number, y: number, z: number) => ({ x: at(f, x), y: at(f, y), z: at(f, z) });

  return {
    time: at(f, s.time),
    step: at(f, s.step),
    position: vec(s.positionX, s.positionY, s.positionZ),
    orientation: {
      x: at(f, s.orientationX),
      y: at(f, s.orientationY),
      z: at(f, s.orientationZ),
      w: at(f, s.orientationW),
    },
    velocityWorld: vec(s.velocityWorldX, s.velocityWorldY, s.velocityWorldZ),
    angularVelocityWorld: vec(
      s.angularVelocityWorldX,
      s.angularVelocityWorldY,
      s.angularVelocityWorldZ,
    ),
    velocity: vec(s.velocityX, s.velocityY, s.velocityZ),
    angularVelocity: vec(s.angularVelocityX, s.angularVelocityY, s.angularVelocityZ),
    acceleration: vec(s.accelerationX, s.accelerationY, s.accelerationZ),
    speed: at(f, s.speed),
    heading: at(f, s.heading),
    bodySlipAngle: at(f, s.bodySlipAngle),
    roll: at(f, s.roll),
    pitch: at(f, s.pitch),
    yawRateTarget: at(f, s.yawRateTarget),
    steeringWheelAngle: at(f, s.steeringWheelAngle),
    roadWheelAngle: at(f, s.roadWheelAngle),
    wheels: [readWheel(f, 0), readWheel(f, 1), readWheel(f, 2), readWheel(f, 3)],
    frontFrictionUse: at(f, s.frontFrictionUse),
    rearFrictionUse: at(f, s.rearFrictionUse),
    powertrain: {
      engineRpm: at(f, s.engineRpm),
      engineTorque: at(f, s.engineTorque),
      gear: at(f, s.gear),
      clutch: at(f, s.clutch),
    },
    aids: {
      abs: {
        enabled: at(f, s.absEnabled) !== 0,
        active: at(f, s.absActive) !== 0,
        wheels: readBools(f, s.absWheels),
        phase: [
          decodeAbsPhase(at(f, s.absPhase)),
          decodeAbsPhase(at(f, s.absPhase + 1)),
          decodeAbsPhase(at(f, s.absPhase + 2)),
          decodeAbsPhase(at(f, s.absPhase + 3)),
        ],
      },
      tcs: {
        enabled: at(f, s.tcsEnabled) !== 0,
        active: at(f, s.tcsActive) !== 0,
        wheels: readBools(f, s.tcsWheels),
        torqueCut: at(f, s.tcsTorqueCut),
      },
      esc: {
        enabled: at(f, s.escEnabled) !== 0,
        active: at(f, s.escActive) !== 0,
        wheels: readBools(f, s.escWheels),
        torqueCut: at(f, s.escTorqueCut),
        frictionEstimate: at(f, s.escFrictionEstimate),
      },
    },
    input: {
      steer: at(f, s.inputSteer),
      throttle: at(f, s.inputThrottle),
      brake: at(f, s.inputBrake),
      handbrake: at(f, s.inputHandbrake) !== 0,
      aids: {
        abs: at(f, s.inputAbs) !== 0,
        tcs: at(f, s.inputTcs) !== 0,
        esc: at(f, s.inputEsc) !== 0,
      },
    },
    collision: at(f, s.collision) !== 0,
  };
}
