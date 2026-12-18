/**
 * The telemetry of a recorded run (docs/spec.md, section 8.3; issue #49): the channels the replay
 * viewer's strip draws, read from the replay record's 60 Hz snapshots, and the markers of the run's
 * events (spec 8.2). Pure, no DOM: the strip (src/ui/telemetry.ts) only draws what this returns.
 *
 * | Channel                 | From each snapshot                                              |
 * | ----------------------- | --------------------------------------------------------------- |
 * | Speed, m/s              | `speed`                                                         |
 * | Steering, -1..1 (+left) | `input.steer` (the input the physics used that step)            |
 * | Throttle, brake, 0..1   | `input.throttle`, `input.brake`                                 |
 * | Front, rear slip, rad   | mean of `wheels[0..1].slipAngle`, of `wheels[2..3].slipAngle`   |
 * | Yaw rate, rad/s (+left) | `angularVelocity.z`                                             |
 * | Yaw rate target, rad/s  | `bicycleYawRate` of `velocity.x` and `roadWheelAngle` (below)   |
 * | ESC's target, rad/s     | `yawRateTarget` (below)                                         |
 * | ABS, TCS, ESC           | `aids.abs.active`, `aids.tcs.active`, `aids.esc.active`         |
 *
 * The yaw rate target is the linear bicycle model's steady state r = Vx·δ / (L + K·Vx²)
 * (`bicycleYawRate`, src/coach/events.ts), with the recorded forward speed Vx and road-wheel angle
 * δ and the car's wheelbase L and understeer gradient K, 0 below 1 m/s: the yaw rate the driver's
 * steering asks for. It is the target the coach's skid marker measures against (a front skid is a
 * shortfall of more than 20 % against it), so in a front-wheel skid the actual yaw rate lies
 * visibly under it, under the Skid marker.
 *
 * ESC's target is the one the car's model records each step (`VehicleState.yawRateTarget`,
 * src/physics/vehicle.ts): the same steady state capped at μ·g/|Vx| with ESC's friction estimate,
 * recorded whether ESC is on or off. At the limit that estimate falls toward the friction the
 * tires find, so the capped target drops onto the yaw rate the car reaches: drawn alone it would
 * hide the plough. The strip shows it as a second, fainter line.
 *
 * Nothing is simulated here: every value is read from the record, or is the bicycle model's
 * formula of recorded values (W6).
 */

import type { VehicleState } from '../physics/types';
import type { VehicleParams } from '../physics/vehicles/params';
import { bicycleModelOf, bicycleYawRate, type CoachEvent } from './events';

/** One sample of a drill's reference input trace. */
export interface ReferenceInputSample {
  /** Run time, s, from the start of the part. */
  time: number;
  /** Normalised steering, -1..1, +left. */
  steer: number;
  /** 0..1. */
  throttle: number;
  /** 0..1. */
  brake: number;
}

/**
 * A drill's reference input trace (spec 8.3: "recorded once by the developers and stored with the
 * drill"; issue #51): the inputs of a run driven with the drill's technique, drawn under the
 * driver's own in the telemetry strip. Optional: a drill without one shows none.
 */
export interface ReferenceInputTrace {
  /** Who recorded it and how (a short note for the record, not shown to the driver). */
  readonly note: string;
  /** In time order. */
  readonly samples: readonly ReferenceInputSample[];
}

/** The channels of a run, one value per snapshot. */
export interface TelemetryChannels {
  /** Run time of each snapshot, s. */
  time: Float64Array;
  speed: Float32Array;
  steer: Float32Array;
  throttle: Float32Array;
  brake: Float32Array;
  slipFront: Float32Array;
  slipRear: Float32Array;
  yawRate: Float32Array;
  /** The bicycle model's uncapped target (the coach's). */
  yawRateTarget: Float32Array;
  /** ESC's capped target, as recorded. */
  yawRateTargetEsc: Float32Array;
  abs: Uint8Array;
  tcs: Uint8Array;
  esc: Uint8Array;
}

/**
 * The telemetry channels of a run's snapshots (see the module doc), for the car `vehicle` (default
 * the sedan, the only car of the MVP).
 */
export function telemetryChannels(
  snapshots: readonly VehicleState[],
  vehicle?: Readonly<VehicleParams>,
): TelemetryChannels {
  const n = snapshots.length;
  const model = bicycleModelOf(vehicle);
  const c: TelemetryChannels = {
    time: new Float64Array(n),
    speed: new Float32Array(n),
    steer: new Float32Array(n),
    throttle: new Float32Array(n),
    brake: new Float32Array(n),
    slipFront: new Float32Array(n),
    slipRear: new Float32Array(n),
    yawRate: new Float32Array(n),
    yawRateTarget: new Float32Array(n),
    yawRateTargetEsc: new Float32Array(n),
    abs: new Uint8Array(n),
    tcs: new Uint8Array(n),
    esc: new Uint8Array(n),
  };
  snapshots.forEach((s, i) => {
    c.time[i] = s.time;
    c.speed[i] = s.speed;
    c.steer[i] = s.input.steer;
    c.throttle[i] = s.input.throttle;
    c.brake[i] = s.input.brake;
    c.slipFront[i] = (s.wheels[0].slipAngle + s.wheels[1].slipAngle) / 2;
    c.slipRear[i] = (s.wheels[2].slipAngle + s.wheels[3].slipAngle) / 2;
    c.yawRate[i] = s.angularVelocity.z;
    c.yawRateTarget[i] = bicycleYawRate(
      s.velocity.x,
      s.roadWheelAngle,
      model.wheelbase,
      model.understeerGradient,
    );
    c.yawRateTargetEsc[i] = s.yawRateTarget;
    c.abs[i] = s.aids.abs.active ? 1 : 0;
    c.tcs[i] = s.aids.tcs.active ? 1 : 0;
    c.esc[i] = s.aids.esc.active ? 1 : 0;
  });
  return c;
}

/** What a marker on the strip stands for. */
export const MARKER_KINDS = [
  'skid',
  'reaction',
  'recovery',
  'overcorrection',
  'pumping',
  'hit',
] as const;
export type MarkerKind = (typeof MARKER_KINDS)[number];

export interface TelemetryMarker {
  /** Run time, s. */
  time: number;
  kind: MarkerKind;
  /** For a reaction: whether it matches the drill's technique. */
  correct?: boolean;
}

/**
 * The markers of a run: its coach events (spec 8.2) and the objects it hit, in time order. An
 * overcorrection's skid onset at the same time is shown as the overcorrection only.
 */
export function telemetryMarkers(
  events: readonly CoachEvent[],
  hits: readonly { time: number }[] = [],
): TelemetryMarker[] {
  const overcorrected = new Set(
    events.filter((e) => e.kind === 'overcorrection').map((e) => e.skid),
  );
  const markers: TelemetryMarker[] = [];
  for (const e of events) {
    switch (e.kind) {
      case 'skidOnset':
        if (!overcorrected.has(e.skid)) markers.push({ time: e.time, kind: 'skid' });
        break;
      case 'reaction':
        markers.push({ time: e.time, kind: 'reaction', correct: e.correct });
        break;
      case 'recovery':
        markers.push({ time: e.time, kind: 'recovery' });
        break;
      case 'overcorrection':
        markers.push({ time: e.time, kind: 'overcorrection' });
        break;
      case 'pumping':
        markers.push({ time: e.time, kind: 'pumping' });
        break;
    }
  }
  for (const h of hits) markers.push({ time: h.time, kind: 'hit' });
  // Stable: markers at the same time keep the order above.
  return markers.sort((a, b) => a.time - b.time);
}

/**
 * The symmetric range a signed trace is drawn over: the largest magnitude of `values`, at least
 * `floor` (so a quiet run does not blow noise up to full height).
 */
export function symmetricRange(floor: number, ...values: readonly ArrayLike<number>[]): number {
  let max = floor;
  for (const list of values) {
    for (let i = 0; i < list.length; i++) max = Math.max(max, Math.abs(list[i] as number));
  }
  return max;
}

/** The highest value of `values`, at least `floor`. */
export function maxOf(floor: number, values: ArrayLike<number>): number {
  let max = floor;
  for (let i = 0; i < values.length; i++) max = Math.max(max, values[i] as number);
  return max;
}

/** A tick spacing for a time axis of `span` s: about `target` ticks, at 1, 2 or 5 × 10^n s. */
export function timeTickStep(span: number, target = 8): number {
  if (!(span > 0)) return 1;
  const raw = span / target;
  const power = 10 ** Math.floor(Math.log10(raw));
  for (const m of [1, 2, 5, 10]) if (m * power >= raw) return m * power;
  return 10 * power;
}
