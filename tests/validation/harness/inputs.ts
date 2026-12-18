/**
 * Scripted driver inputs for the validation suite: piecewise ramps triggered by time or by a
 * condition on the car's state ("brake when the speed reaches 50 km/h").
 *
 * An `InputSource` is sampled once per step, before the step, with the state the previous step
 * left (at t = 0, the settled start). It writes a whole `DriverInput`, as the input layer would.
 */

import type { AidSwitches, DriverInput, VehicleState } from '../../../src/physics/types';
import { degreesToRadians } from '../../../src/physics/units';
import { SEDAN } from '../../../src/physics/vehicles/sedan';
import { TIME_TOLERANCE } from './trace';

/** What a run reads its input from, once per step. */
export interface InputSource {
  /** Back to the start of a run. */
  reset(): void;
  /** Fills `out` for the step that starts at `state.time`. */
  sample(state: Readonly<VehicleState>, out: DriverInput): void;
}

/** The pedal and steering channels a phase can ramp. */
export type Channel = 'steer' | 'throttle' | 'brake';

/** One phase of a timeline. It starts once, the first step its trigger holds, and stays started. */
export interface Phase {
  /** Name, to read its start time back (`InputTimeline.startTime`). */
  label?: string;
  /** Earliest start, s of run time (default 0). */
  at?: number;
  /** Start condition, checked each step from `at` on (default: none). */
  when?: (state: Readonly<VehicleState>) => boolean;
  /**
   * Targets per channel. Each channel ramps linearly from its value when the phase starts to the
   * target over `ramp` seconds. A channel a phase leaves out keeps what earlier phases set.
   */
  set?: Partial<Record<Channel, number>>;
  /** Ramp time, s (default 0: a step). */
  ramp?: number;
  /** Handbrake from the phase start on (default: unchanged). */
  handbrake?: boolean;
}

interface ChannelRamp {
  from: number;
  to: number;
  start: number;
  duration: number;
}

const CHANNELS: readonly Channel[] = ['steer', 'throttle', 'brake'];

/**
 * A list of phases, started in order: phase k + 1 is not checked until phase k has started, so
 * "brake at 2 s, then release when stopped" reads as written. Every channel starts at 0, no
 * handbrake, with the given aid switches.
 */
export class InputTimeline implements InputSource {
  private next = 0;
  private handbrake = false;
  private readonly starts = new Map<string, number>();
  private readonly ramps: Record<Channel, ChannelRamp> = {
    steer: { from: 0, to: 0, start: 0, duration: 0 },
    throttle: { from: 0, to: 0, start: 0, duration: 0 },
    brake: { from: 0, to: 0, start: 0, duration: 0 },
  };

  constructor(
    readonly phases: readonly Phase[],
    readonly aids: Readonly<AidSwitches> = { abs: false, tcs: false, esc: false },
  ) {}

  reset(): void {
    this.next = 0;
    this.handbrake = false;
    this.starts.clear();
    for (const c of CHANNELS) {
      const r = this.ramps[c];
      r.from = 0;
      r.to = 0;
      r.start = 0;
      r.duration = 0;
    }
  }

  /** Start time of the phase with this label, s, or undefined if it has not started. */
  startTime(label: string): number | undefined {
    return this.starts.get(label);
  }

  /** Value of a channel at run time `t`, s. */
  value(channel: Channel, t: number): number {
    const r = this.ramps[channel];
    if (r.duration <= 0 || t >= r.start + r.duration) return r.to;
    const u = Math.max(0, (t - r.start) / r.duration);
    return r.from + (r.to - r.from) * u;
  }

  sample(state: Readonly<VehicleState>, out: DriverInput): void {
    const t = state.time;
    while (this.next < this.phases.length) {
      const phase = this.phases[this.next] as Phase;
      // Run time is a sum of 1 ms steps: allow for its rounding.
      if (t < (phase.at ?? 0) - TIME_TOLERANCE) break;
      if (phase.when && !phase.when(state)) break;
      this.begin(phase, t);
      this.next++;
    }
    out.steer = this.value('steer', t);
    out.throttle = this.value('throttle', t);
    out.brake = this.value('brake', t);
    out.handbrake = this.handbrake;
    out.aids.abs = this.aids.abs;
    out.aids.tcs = this.aids.tcs;
    out.aids.esc = this.aids.esc;
  }

  private begin(phase: Phase, t: number): void {
    if (phase.label !== undefined) this.starts.set(phase.label, t);
    if (phase.handbrake !== undefined) this.handbrake = phase.handbrake;
    if (!phase.set) return;
    for (const c of CHANNELS) {
      const target = phase.set[c];
      if (target === undefined) continue;
      const r = this.ramps[c];
      r.from = this.value(c, t);
      r.to = target;
      r.start = t;
      r.duration = phase.ramp ?? 0;
    }
  }
}

/** A timeline of phases (see `InputTimeline`). */
export function timeline(phases: readonly Phase[], aids?: Readonly<AidSwitches>): InputTimeline {
  return new InputTimeline(phases, aids);
}

/** All aids on (spec 4.5: the car's default). */
export const AIDS_ON: Readonly<AidSwitches> = { abs: true, tcs: true, esc: true };
/** All aids off. */
export const AIDS_OFF: Readonly<AidSwitches> = { abs: false, tcs: false, esc: false };

/**
 * The normalised `steer` that turns the steering wheel by `steeringWheelDeg`, + left (the sedan's
 * full lock is the road-wheel limit times the steering ratio, ±525°).
 */
export function steerForSteeringWheelDeg(steeringWheelDeg: number): number {
  const fullLock = SEDAN.maxRoadWheelAngle * SEDAN.steeringRatio;
  return degreesToRadians(steeringWheelDeg) / fullLock;
}

/** The normalised `steer` that turns the front wheels by `roadWheelAngle`, rad, + left. */
export function steerForRoadWheelAngle(roadWheelAngle: number): number {
  return roadWheelAngle / SEDAN.maxRoadWheelAngle;
}

/** A condition: speed at or below `speed`, m/s. */
export const speedAtMost =
  (speed: number) =>
  (state: Readonly<VehicleState>): boolean =>
    state.speed <= speed;

/** A condition: speed at or above `speed`, m/s. */
export const speedAtLeast =
  (speed: number) =>
  (state: Readonly<VehicleState>): boolean =>
    state.speed >= speed;
