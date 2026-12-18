/**
 * Coach events (docs/spec.md, section 8.2): skid onset, driver reaction, recovery, overcorrection
 * and pumping, detected from what the replay record holds (src/coach/replay.ts).
 *
 * The detectors read only the recorded run: the driver input of every step and the 60 Hz state
 * snapshots (`VehicleState` fields such as `frontFrictionUse`, `bodySlipAngle`, `yawRateTarget`,
 * `aids.abs.active`). They never reach into the vehicle model, so a replay finds exactly the
 * events the live run found: `CoachEventDetector` is fed step by step during a run (the worker
 * records the same inputs and snapshots), and `detectEvents` feeds it a decoded record in the same
 * order. Both give the same events for the same record (tested in events.test.ts).
 *
 * Order of feeding: the input of step k (`addInput`), then, if step k is a snapshot step, its
 * state (`addSnapshot`). The start state (step 0) comes before any input.
 *
 * The thresholds are calibration values (spec 8.2; owner-review R20), in `COACH_EVENT_THRESHOLDS`.
 *
 * ## Definitions
 *
 * - **Skid onset** (checked at each snapshot, speed at least `minSpeed`):
 *   - front-wheel skid: front axle friction use above `frontFrictionUse` and the yaw rate short of
 *     the bicycle-model target (`yawRateTarget`) by more than `yawRateShortfall` of it, with a
 *     target of at least `minYawRateTarget` (a straight-line stop asks for no yaw, so it is never
 *     a front-wheel skid). Direction: the side of the turn asked for.
 *   - rear-wheel skid: body slip angle above `rearBodySlipAngle` and larger than at the previous
 *     snapshot, the car moving forward. Direction: the side the nose swings to, the opposite of
 *     the body slip angle's sign (tail out to the right, β < 0: direction +1, left).
 * - **Driver reaction:** the first input change after onset, against the input held at onset:
 *   steering by more than `reactionSteer`, a pedal by more than `reactionPedal`. Classified with
 *   the default rule of `classifyReaction` (the official technique, see there) unless a drill
 *   gives its own (spec 8.4: "per drill").
 * - **Recovery:** body slip angle back under `recoveryBodySlipAngle` and both axles under
 *   `recoveryFrictionUse`. Ends the skid.
 * - **Overcorrection:** a skid onset in the direction opposite to the previous skid, within
 *   `overcorrectionWindow` of that skid's recovery. A skid that swings to the other side without
 *   passing the recovery thresholds (a fishtail) is an overcorrection too: the first skid ends at
 *   the swing, without a recovery event, and the overcorrection's `sinceRecovery` is 0.
 * - **Pumping:** during an ABS stop (ABS switched on, ABS active at a snapshot within the last
 *   `pumpingWindow`, speed at least `minSpeed`), the brake released (pedal at or under
 *   `brakeReleased`) and reapplied (at or over `brakeApplied`) at least `pumpingReapplies` times
 *   within `pumpingWindow`. One event per such group: the count starts again after it.
 */

import type { DriverInput, VehicleState } from '../physics/types';
import { degreesToRadians } from '../physics/units';
import type { ReplayRecord } from './replay';

/** Calibration values of the detectors (spec 8.2; owner-review R20). SI units. */
export interface CoachEventThresholds {
  /** Front axle friction use above which a yaw shortfall is a front-wheel skid (spec: 0.95). */
  frontFrictionUse: number;
  /** Share of the yaw rate target the car must fall short by (spec: 20 %), 0..1. */
  yawRateShortfall: number;
  /** Smallest yaw rate target, rad/s, for a front-wheel skid: below it the driver asks for none. */
  minYawRateTarget: number;
  /** Body slip angle above which a growing slip is a rear-wheel skid, rad (spec: 4°). */
  rearBodySlipAngle: number;
  /** Body slip angle under which the car has recovered, rad (spec: 2°). */
  recoveryBodySlipAngle: number;
  /** Friction use under which both axles must be to recover (spec: 0.9). */
  recoveryFrictionUse: number;
  /** Time after a recovery within which an opposite skid is an overcorrection, s (spec: 3 s). */
  overcorrectionWindow: number;
  /** Window for pumping and for "during an ABS stop", s (spec: 2 s). */
  pumpingWindow: number;
  /** Reapplications within the window that make pumping (spec: "more than once", so 2). */
  pumpingReapplies: number;
  /** Brake pedal at or over which the brake counts as applied, 0..1. */
  brakeApplied: number;
  /** Brake pedal at or under which the brake counts as released, 0..1. */
  brakeReleased: number;
  /** Steering change that counts as a reaction, in normalised steer (1 = full lock). */
  reactionSteer: number;
  /** Pedal change that counts as a reaction, 0..1. */
  reactionPedal: number;
  /** Speed under which no skid starts and no pumping counts, m/s. */
  minSpeed: number;
}

/** Default calibration (owner-review R20). */
export const COACH_EVENT_THRESHOLDS: Readonly<CoachEventThresholds> = {
  frontFrictionUse: 0.95,
  yawRateShortfall: 0.2,
  minYawRateTarget: 0.05,
  rearBodySlipAngle: degreesToRadians(4),
  recoveryBodySlipAngle: degreesToRadians(2),
  recoveryFrictionUse: 0.9,
  overcorrectionWindow: 3,
  pumpingWindow: 2,
  pumpingReapplies: 2,
  brakeApplied: 0.3,
  brakeReleased: 0.1,
  // About 10° of steering wheel on the sedan (full lock ±525°).
  reactionSteer: 0.02,
  reactionPedal: 0.1,
  minSpeed: 3,
};

/** Which axle lost grip first. */
export type SkidType = 'front' | 'rear';

/** A side: +1 left, -1 right (ISO 8855). */
export type Side = 1 | -1;

/** A driver input channel. */
export type InputChannel = 'steer' | 'throttle' | 'brake';

/** One input channel that changed past its reaction threshold. */
export interface InputChange {
  channel: InputChannel;
  /** Value now minus value at onset (normalised steer, +left; pedals 0..1). */
  delta: number;
}

interface EventBase {
  /** Run time of the state or step the event was found at, s. */
  time: number;
  /** Physics step of that state or input. */
  step: number;
}

export interface SkidOnsetEvent extends EventBase {
  kind: 'skidOnset';
  /** Index of the skid in the run, from 0. */
  skid: number;
  type: SkidType;
  /** Front: the side of the turn asked for. Rear: the side the nose swings to. */
  direction: Side;
}

export interface ReactionEvent extends EventBase {
  kind: 'reaction';
  skid: number;
  /** Time from the skid onset to this input, s. */
  reactionTime: number;
  /** Every channel past its threshold at this step. */
  changes: InputChange[];
  /** Whether the reaction follows the technique (`classifyReaction` or the drill's rule). */
  correct: boolean;
}

export interface RecoveryEvent extends EventBase {
  kind: 'recovery';
  skid: number;
  /** Time from the skid onset, s. */
  duration: number;
  /** Largest |body slip angle| at a snapshot during the skid, rad. */
  peakBodySlipAngle: number;
}

export interface OvercorrectionEvent extends EventBase {
  kind: 'overcorrection';
  /** The new skid (its onset is at the same time). */
  skid: number;
  /** The skid it overcorrects. */
  previousSkid: number;
  /** Time from the previous skid's recovery, s; 0 when it swung across without recovering. */
  sinceRecovery: number;
}

export interface PumpingEvent extends EventBase {
  kind: 'pumping';
  /** Reapplications counted within the window. */
  reapplies: number;
}

export type CoachEvent =
  SkidOnsetEvent | ReactionEvent | RecoveryEvent | OvercorrectionEvent | PumpingEvent;

/** What a reaction rule knows about the skid. */
export interface ReactionContext {
  type: SkidType;
  direction: Side;
  /** The input held at onset. */
  inputAtOnset: Readonly<DriverInput>;
  changes: readonly InputChange[];
}

/** Decides whether a reaction is correct (a drill may give its own, spec 8.4). */
export type ReactionRule = (context: ReactionContext) => boolean;

/**
 * The default reaction rule, from the official technique (ICBC Learn to Drive Smart: ease off,
 * look and steer where you want to go; front-wheel skid: release the brake or accelerator and
 * straighten the wheels enough to regain traction). A reaction is correct when no channel moved
 * the wrong way:
 *
 * - throttle or brake pressed harder: wrong in either skid;
 * - rear-wheel skid: steering toward the nose's swing is wrong; steering against it (toward
 *   where the car is going) is right;
 * - front-wheel skid: adding lock in the direction of the turn is wrong; unwinding is right.
 *
 * Easing off a pedal is always right.
 */
export function classifyReaction(context: ReactionContext): boolean {
  for (const change of context.changes) {
    if (change.channel !== 'steer') {
      if (change.delta > 0) return false;
      continue;
    }
    // Steering toward the skid's direction: more rotation (rear) or more lock (front).
    if (Math.sign(change.delta) === context.direction) return false;
  }
  return true;
}

export interface CoachEventOptions {
  /** Overrides of the default calibration. */
  thresholds?: Partial<CoachEventThresholds>;
  /** Reaction rule of the drill (default `classifyReaction`). */
  reactionRule?: ReactionRule;
}

interface ActiveSkid {
  index: number;
  type: SkidType;
  direction: Side;
  onsetTime: number;
  inputAtOnset: DriverInput;
  reacted: boolean;
  peakBodySlipAngle: number;
}

interface RecoveredSkid {
  index: number;
  direction: Side;
  time: number;
}

function copyInput(input: Readonly<DriverInput>): DriverInput {
  return { ...input, aids: { ...input.aids } };
}

/**
 * Finds the events of one run from its inputs and snapshots, fed in step order (see the module
 * doc). Each `add...` call returns the events it found, also appended to `events`.
 */
export class CoachEventDetector {
  /** Every event found so far, in the order found. */
  readonly events: CoachEvent[] = [];

  private readonly t: CoachEventThresholds;
  private readonly rule: ReactionRule;
  private step = 0;
  private input: DriverInput | null = null;
  private previousSlip: number | null = null;
  private speed = 0;
  private skids = 0;
  private active: ActiveSkid | null = null;
  private recovered: RecoveredSkid | null = null;
  private brakeHeld = false;
  private brakeWasHeld = false;
  private lastAbsTime = -Infinity;
  private reapplies: number[] = [];

  /**
   * @param physicsStep the run's step, s (`ReplayHeader.physicsStep`): times of input events are
   *   step × physicsStep
   */
  constructor(
    readonly physicsStep: number,
    options: CoachEventOptions = {},
  ) {
    this.t = { ...COACH_EVENT_THRESHOLDS, ...options.thresholds };
    this.rule = options.reactionRule ?? classifyReaction;
  }

  /** The input applied at the next step. */
  addInput(input: Readonly<DriverInput>): CoachEvent[] {
    this.step += 1;
    this.input = copyInput(input);
    const time = this.step * this.physicsStep;
    const found: CoachEvent[] = [];
    this.checkReaction(time, found);
    this.checkPumping(time, found);
    return this.emit(found);
  }

  /** The state of the last step fed (or the start state, step 0, before any input). */
  addSnapshot(state: Readonly<VehicleState>): CoachEvent[] {
    if (state.step !== this.step) {
      throw new RangeError(`Snapshot of step ${state.step} after ${this.step} inputs`);
    }
    const found: CoachEvent[] = [];
    this.speed = state.speed;
    if (state.aids.abs.active) this.lastAbsTime = state.time;
    if (this.step > 0) this.checkSkid(state, found);
    this.previousSlip = state.bodySlipAngle;
    return this.emit(found);
  }

  private emit(found: CoachEvent[]): CoachEvent[] {
    for (const e of found) this.events.push(e);
    return found;
  }

  private checkSkid(s: Readonly<VehicleState>, found: CoachEvent[]): void {
    const t = this.t;
    const slip = Math.abs(s.bodySlipAngle);
    const active = this.active;
    if (active !== null) active.peakBodySlipAngle = Math.max(active.peakBodySlipAngle, slip);

    const onset = this.onsetAt(s);
    if (active !== null) {
      // A swing to the other side without recovering: a new skid, overcorrecting this one.
      if (onset !== null && onset.type === 'rear' && onset.direction !== active.direction) {
        this.active = null;
        this.startSkid(s, onset.type, onset.direction, found, {
          previousSkid: active.index,
          sinceRecovery: 0,
        });
        return;
      }
      if (
        slip < t.recoveryBodySlipAngle &&
        s.frontFrictionUse < t.recoveryFrictionUse &&
        s.rearFrictionUse < t.recoveryFrictionUse
      ) {
        found.push({
          kind: 'recovery',
          time: s.time,
          step: s.step,
          skid: active.index,
          duration: s.time - active.onsetTime,
          peakBodySlipAngle: active.peakBodySlipAngle,
        });
        this.recovered = { index: active.index, direction: active.direction, time: s.time };
        this.active = null;
      }
      return;
    }

    if (onset === null) return;
    const r = this.recovered;
    const over =
      r !== null && r.direction !== onset.direction && s.time - r.time <= t.overcorrectionWindow
        ? { previousSkid: r.index, sinceRecovery: s.time - r.time }
        : null;
    this.startSkid(s, onset.type, onset.direction, found, over);
  }

  /** The skid this snapshot starts, if any (rear first: the tail going is the larger danger). */
  private onsetAt(s: Readonly<VehicleState>): { type: SkidType; direction: Side } | null {
    const t = this.t;
    if (s.speed < t.minSpeed) return null;
    const slip = Math.abs(s.bodySlipAngle);
    const previous = this.previousSlip === null ? Infinity : Math.abs(this.previousSlip);
    if (s.velocity.x > 0 && slip > t.rearBodySlipAngle && slip > previous) {
      return { type: 'rear', direction: s.bodySlipAngle > 0 ? -1 : 1 };
    }
    const target = s.yawRateTarget;
    if (
      s.frontFrictionUse > t.frontFrictionUse &&
      Math.abs(target) >= t.minYawRateTarget &&
      s.angularVelocity.z * Math.sign(target) < (1 - t.yawRateShortfall) * Math.abs(target)
    ) {
      return { type: 'front', direction: target > 0 ? 1 : -1 };
    }
    return null;
  }

  private startSkid(
    s: Readonly<VehicleState>,
    type: SkidType,
    direction: Side,
    found: CoachEvent[],
    over: { previousSkid: number; sinceRecovery: number } | null,
  ): void {
    const index = this.skids++;
    this.active = {
      index,
      type,
      direction,
      onsetTime: s.time,
      inputAtOnset: copyInput(this.input as DriverInput),
      reacted: false,
      peakBodySlipAngle: Math.abs(s.bodySlipAngle),
    };
    this.recovered = null;
    found.push({ kind: 'skidOnset', time: s.time, step: s.step, skid: index, type, direction });
    if (over !== null) {
      found.push({ kind: 'overcorrection', time: s.time, step: s.step, skid: index, ...over });
    }
  }

  private checkReaction(time: number, found: CoachEvent[]): void {
    const a = this.active;
    if (a === null || a.reacted) return;
    const now = this.input as DriverInput;
    const before = a.inputAtOnset;
    const changes: InputChange[] = [];
    const steer = now.steer - before.steer;
    if (Math.abs(steer) > this.t.reactionSteer) changes.push({ channel: 'steer', delta: steer });
    for (const channel of ['throttle', 'brake'] as const) {
      const delta = now[channel] - before[channel];
      if (Math.abs(delta) > this.t.reactionPedal) changes.push({ channel, delta });
    }
    if (changes.length === 0) return;
    a.reacted = true;
    found.push({
      kind: 'reaction',
      time,
      step: this.step,
      skid: a.index,
      reactionTime: time - a.onsetTime,
      changes,
      correct: this.rule({
        type: a.type,
        direction: a.direction,
        inputAtOnset: before,
        changes,
      }),
    });
  }

  private checkPumping(time: number, found: CoachEvent[]): void {
    const t = this.t;
    const input = this.input as DriverInput;
    if (this.brakeHeld) {
      if (input.brake <= t.brakeReleased) this.brakeHeld = false;
      return;
    }
    if (input.brake < t.brakeApplied) return;
    this.brakeHeld = true;
    const reapplied = this.brakeWasHeld;
    this.brakeWasHeld = true;
    const inAbsStop =
      input.aids.abs && time - this.lastAbsTime <= t.pumpingWindow && this.speed >= t.minSpeed;
    if (!reapplied || !inAbsStop) return;
    this.reapplies = this.reapplies.filter((r) => time - r <= t.pumpingWindow);
    this.reapplies.push(time);
    if (this.reapplies.length >= t.pumpingReapplies) {
      found.push({ kind: 'pumping', time, step: this.step, reapplies: this.reapplies.length });
      this.reapplies = [];
    }
  }
}

/**
 * The events of a recorded run (a decoded `ReplayRecord`), found by feeding a `CoachEventDetector`
 * its inputs and snapshots in step order: the same events the live run found.
 */
export function detectEvents(record: ReplayRecord, options: CoachEventOptions = {}): CoachEvent[] {
  const detector = new CoachEventDetector(record.header.physicsStep, options);
  const { snapshots } = record;
  let next = 0;
  let step = 0;
  const feedSnapshots = () => {
    while (next < snapshots.length && (snapshots[next] as VehicleState).step === step) {
      detector.addSnapshot(snapshots[next] as VehicleState);
      next++;
    }
  };
  feedSnapshots();
  for (const run of record.inputs) {
    for (let k = 0; k < run.stepCount; k++) {
      detector.addInput(run.input);
      step++;
      feedSnapshots();
    }
  }
  return detector.events;
}
