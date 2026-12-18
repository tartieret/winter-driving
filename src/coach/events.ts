/**
 * Coach events (docs/spec.md, section 8.2): skid onset, driver reaction, recovery, overcorrection
 * and pumping, detected from what the replay record holds (src/coach/replay.ts).
 *
 * The detectors read only the recorded run: the driver input of every step and the 60 Hz state
 * snapshots (`VehicleState` fields such as `frontFrictionUse`, `bodySlipAngle`, `roadWheelAngle`,
 * the front wheels' slips and surface, `aids.abs.active`), plus the car's fixed parameters
 * (wheelbase, understeer gradient). They never reach into the vehicle's running state, so a replay
 * finds exactly the
 * events the live run found: `CoachEventDetector` is fed step by step during a run (the worker
 * records the same inputs and snapshots), and `detectEvents` feeds it a decoded record in the same
 * order. Both give the same events for the same record (tested in events.test.ts).
 *
 * Order of feeding: the input of step k (`addInput`), then, if step k is a snapshot step, its
 * state (`addSnapshot`). The start state (step 0) comes before any input.
 *
 * The thresholds are calibration values (spec 8.2; owner-review R23), in `COACH_EVENT_THRESHOLDS`.
 *
 * ## Definitions
 *
 * - **Skid onset** (checked at each snapshot, speed at least `minSpeed`):
 *   - front-wheel skid: the front axle saturated and the yaw rate short of the bicycle-model
 *     target by more than `yawRateShortfall` of it, with a target of at least `minYawRateTarget`
 *     (a straight-line stop asks for no yaw, so it is never a front-wheel skid). Direction: the
 *     side of the turn asked for.
 *     - Saturated: front axle friction use above `frontFrictionUse`, or a front wheel on the
 *       ground with a normalised combined slip (`TireForces.slipNorm`, from its recorded slip
 *       ratio, slip angle and surface) of at least `frontSlipNorm`. Friction use falls again past
 *       the peak (about 0.91 for a locked wheel on dry asphalt), so it cannot see a sliding tire on
 *       its own (src/physics/tire.ts).
 *     - Target: the coach's own linear bicycle model, r = Vx·δ / (L + K·Vx²) with the recorded
 *       forward speed and road-wheel angle and the car's wheelbase and understeer gradient (spec
 *       4.5; owner-review R15), 0 under 1 m/s. Not `VehicleState.yawRateTarget`, which is capped
 *       by ESC's friction estimate: the coach must find the same skid with ESC on or off.
 *   - rear-wheel skid: body slip angle above `rearBodySlipAngle` and larger than at the previous
 *     snapshot, the car moving forward. Direction: the side the nose swings to, the opposite of
 *     the body slip angle's sign (tail out to the right, β < 0: direction +1, left).
 * - **Driver reaction:** the first input change after onset: steering by more than
 *   `reactionSteer`, a pedal by more than `reactionPedal`, against each channel's baseline.
 *   Classified with the default rule of `classifyReaction` (the official technique, see there)
 *   unless a drill gives its own (spec 8.4: "per drill").
 *   - Baseline: a channel still at rest at onset (no change within `inputMotionWindow`) is
 *     measured from its value at onset. A channel moving at onset (a keyboard ramp, a steering
 *     wheel being turned) is not the driver's reaction to a skid that has only just started, for
 *     at most `reactionGrace` after onset (a driver's reaction time): it is measured from the
 *     moment it stops (no change for `inputMotionWindow`: its value then) or reverses (its value
 *     before the reversal), so letting go of a turn key counts and the rest of the ramp does not.
 *     A motion still going the same way when the grace runs out is measured from its value then,
 *     so going on turning into an understeer, or pressing a pedal further, is a (wrong) reaction.
 *   - After a wrong first reaction the detector keeps looking for the first correct one (spec
 *     8.4: "skid onset to first correct input"), with the baselines taken again the same way but
 *     with no time limit: the rest of the wrong motion is measured from where it stops or
 *     reverses (it would only be wrong again). A skid has at most two reaction events per window:
 *     the first (`first: true` in the skid's first window) and, if that was wrong, the first
 *     correct one (`first: false`).
 *   - After a correct reaction in a rear skid, a slide that grows again on the same side by more
 *     than `regrowthBodySlipAngle` past its lowest value since that reaction opens a new reaction
 *     window (ICBC Learn to Drive Smart p. 117: repeat until you regain control; owner-review
 *     R44): baselines are taken again with a fresh `reactionGrace`, and the window's first
 *     reaction (`first: false`), right or wrong, is reported, then the first correct one if it was
 *     wrong.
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
 *
 * Times: every time is step × physicsStep, for inputs and snapshots alike, so live and replay
 * compare the same numbers even when a replay stores `state.time` in single precision.
 *
 * Not detected yet: a front-wheel skid that turns into a rear-wheel skid on the same side
 * (understeer, then lift-off oversteer) stays one front skid; two front skids in opposite turns
 * within `overcorrectionWindow` (an evasive lane change that understeers twice) count as an
 * overcorrection (owner-review R23).
 */

import { SURFACES } from '../physics/surfaces';
import { computeTireForces, createTireForces } from '../physics/tire';
import type { DriverInput, VehicleState } from '../physics/types';
import { degreesToRadians } from '../physics/units';
import { understeerGradient } from '../physics/vehicle';
import { deriveChassis, type VehicleParams } from '../physics/vehicles/params';
import { SEDAN, SEDAN_CHASSIS } from '../physics/vehicles/sedan';
import type { ReplayRecord } from './replay';

/** Calibration values of the detectors (spec 8.2; owner-review R23). SI units. */
export interface CoachEventThresholds {
  /** Front axle friction use above which a yaw shortfall is a front-wheel skid (spec: 0.95). */
  frontFrictionUse: number;
  /** Normalised combined slip of one front wheel at or above which the axle is saturated (1: peak). */
  frontSlipNorm: number;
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
  /**
   * An input channel that changed within this time is moving, s: at onset its reaction is measured
   * from when it stops or reverses. Longer than a 30 Hz input frame, so a ramp fed frame by frame
   * reads as one motion.
   */
  inputMotionWindow: number;
  /**
   * Longest time after onset for which a motion under way at onset is not a reaction, s: a
   * driver's reaction time (owner-review R23). Past it, the motion that goes on counts.
   */
  reactionGrace: number;
  /** Speed under which no skid starts and no pumping counts, m/s. */
  minSpeed: number;
  /**
   * Growth of a rear skid's body slip angle, on the skid's side, past its lowest value since a
   * correct reaction, that opens a new reaction window, rad (owner-review R44).
   */
  regrowthBodySlipAngle: number;
}

/**
 * Snapshots back over which the coach judges whether the slide is still growing (owner-review
 * R44): 3 at 60 Hz, about 50 ms.
 */
export const SLIP_TREND_SNAPSHOTS = 3;

/**
 * Whether |body slip angle| at the last of `slips` is above its value `SLIP_TREND_SNAPSHOTS`
 * earlier (or the earliest one, with fewer); false with fewer than two.
 */
export function slipStillGrowing(slips: readonly number[]): boolean {
  const n = slips.length;
  if (n < 2) return false;
  const back = slips[Math.max(0, n - 1 - SLIP_TREND_SNAPSHOTS)] as number;
  return Math.abs(slips[n - 1] as number) > Math.abs(back);
}

/** Default calibration (owner-review R23). */
export const COACH_EVENT_THRESHOLDS: Readonly<CoachEventThresholds> = {
  frontFrictionUse: 0.95,
  frontSlipNorm: 1,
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
  inputMotionWindow: 0.05,
  // Shorter than the fastest brake reaction of an alert driver to an expected signal, about
  // 0.7 s (Green 2000); see owner-review R23.
  reactionGrace: 0.7,
  minSpeed: 3,
  // A slide that grows again by about 1 degree after a correct reaction is not under control yet:
  // the driver must react again (ICBC Learn to Drive Smart p. 117: repeat until you regain
  // control; owner-review R44).
  regrowthBodySlipAngle: degreesToRadians(1),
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
  /** Value now minus the channel's baseline (normalised steer, +left; pedals 0..1). */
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
  /**
   * True for the first input change of the skid; false for the first correct change after a wrong
   * one (spec 8.4: "skid onset to first correct input"), and for the first change in a reaction
   * window that a growing slide opened again (see the module doc).
   */
  first: boolean;
  /** Every channel past its threshold at this step, against its baseline (see the module doc). */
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
  /**
   * The steering at the reaction, normalised (+ left). With `slipGrowing`, the default rule can
   * tell taking back a counter-steer from steering into a rear skid (see `classifyReaction`).
   */
  steer?: number;
  /**
   * Whether the slide is still growing: |body slip angle| at the last snapshot above its value
   * `SLIP_TREND_SNAPSHOTS` snapshots earlier (about 50 ms at 60 Hz, so a one-sample plateau
   * does not count as easing).
   */
  slipGrowing?: boolean;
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
 *   where the car is going) is right. Taking back a counter-steer as the car straightens is not
 *   steering into the skid: a move toward the swing while the slip is no longer growing
 *   (`slipGrowing` false, over the last `SLIP_TREND_SNAPSHOTS` snapshots) that leaves the wheel
 *   still turned against the swing, or straight (`steer` on the far side of zero from the
 *   swing), is right (Manitoba Public Insurance, skid
 *   control: as the vehicle straightens out, straighten the front wheels; owner-review R44). Zero
 *   is the straight-ahead wheel, so on a curve a driver who eases the curve's own steering while
 *   the nose swings out of the curve counts as straightening too;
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
    if (Math.sign(change.delta) !== context.direction) continue;
    // A rear skid's counter-steer being taken back, the wheel not turned toward the swing.
    const unwinding =
      context.type === 'rear' &&
      context.slipGrowing === false &&
      context.steer !== undefined &&
      context.direction * context.steer <= 0;
    if (!unwinding) return false;
  }
  return true;
}

export interface CoachEventOptions {
  /** Overrides of the default calibration. */
  thresholds?: Partial<CoachEventThresholds>;
  /** Reaction rule of the drill (default `classifyReaction`). */
  reactionRule?: ReactionRule;
  /** The car that was driven, for the bicycle-model yaw rate target (default the sedan). */
  vehicle?: Readonly<VehicleParams>;
}

/**
 * Intended yaw rate of the linear bicycle model, r = Vx·δ / (L + K·Vx²), rad/s, +left; 0 when
 * |Vx| is under 1 m/s (spec 4.5). Uncapped: unlike `VehicleState.yawRateTarget` it does not
 * depend on ESC's friction estimate.
 *
 * @param forwardSpeed Vx, m/s, vehicle frame
 * @param roadWheelAngle δ, rad, +left
 * @param wheelbase L, m
 * @param understeerGradient K, rad/(m/s²)
 */
export function bicycleYawRate(
  forwardSpeed: number,
  roadWheelAngle: number,
  wheelbase: number,
  understeerGradient: number,
): number {
  if (Math.abs(forwardSpeed) < 1) return 0;
  return (
    (forwardSpeed * roadWheelAngle) / (wheelbase + understeerGradient * forwardSpeed * forwardSpeed)
  );
}

/** The constants of `bicycleYawRate` for a car. */
export interface BicycleModel {
  /** L, m. */
  wheelbase: number;
  /** K, rad/(m/s²). */
  understeerGradient: number;
}

/** The wheelbase and understeer gradient of `vehicle` (default the sedan) for `bicycleYawRate`. */
export function bicycleModelOf(vehicle: Readonly<VehicleParams> = SEDAN): BicycleModel {
  return {
    wheelbase: vehicle.wheelbase,
    understeerGradient: understeerGradient(
      vehicle === SEDAN ? SEDAN_CHASSIS : deriveChassis(vehicle),
    ),
  };
}

const INPUT_CHANNELS: readonly InputChannel[] = ['steer', 'throttle', 'brake'];

/** How one input channel is measured during a skid. */
interface ChannelBaseline {
  /** The value changes are measured from; null while the motion under way at onset goes on. */
  value: number | null;
  /** Direction of that motion (+1 increasing, -1 decreasing); 0 when measured. */
  ramp: number;
}

interface ActiveSkid {
  index: number;
  type: SkidType;
  direction: Side;
  onsetTime: number;
  inputAtOnset: DriverInput;
  baselines: Record<InputChannel, ChannelBaseline>;
  /**
   * Time after which a motion under way at onset counts as a reaction, s. Infinite once a wrong
   * reaction is reported: the rest of a wrong motion is measured from where it stops or reverses.
   */
  graceEnd: number;
  /** A first reaction was reported. */
  reacted: boolean;
  /** A correct reaction was reported: nothing more to look for unless the slide grows again. */
  done: boolean;
  /**
   * Lowest body slip angle on the skid's side since the last correct reaction, rad, >= 0 (a rear
   * skid's regrowth check, see the module doc).
   */
  settledSlip: number;
  /** A window opened again by a growing slide has not reported its first reaction yet. */
  reopened: boolean;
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
  private readonly wheelbase: number;
  private readonly understeerGradient: number;
  private readonly tire = createTireForces();
  private step = 0;
  private input: DriverInput | null = null;
  /** Each channel's value at the step before the current one. */
  private readonly previous: Record<InputChannel, number> = { steer: 0, throttle: 0, brake: 0 };
  /** Time each channel last changed, s, and the sign of that change. */
  private readonly lastChange: Record<InputChannel, { time: number; sign: number }> = {
    steer: { time: -Infinity, sign: 0 },
    throttle: { time: -Infinity, sign: 0 },
    brake: { time: -Infinity, sign: 0 },
  };
  private previousSlip: number | null = null;
  /** Body slip angles of the last snapshots, oldest first (`SLIP_TREND_SNAPSHOTS` + 1). */
  private readonly recentSlips: number[] = [];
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
    const model = bicycleModelOf(options.vehicle);
    this.wheelbase = model.wheelbase;
    this.understeerGradient = model.understeerGradient;
  }

  /** The input applied at the next step. */
  addInput(input: Readonly<DriverInput>): CoachEvent[] {
    // The first input has nothing before it: it counts as no change.
    const before = this.input ?? input;
    for (const c of INPUT_CHANNELS) this.previous[c] = before[c];
    this.step += 1;
    this.input = copyInput(input);
    const time = this.step * this.physicsStep;
    const found: CoachEvent[] = [];
    for (const c of INPUT_CHANNELS) {
      const d = input[c] - this.previous[c];
      if (d !== 0) {
        this.lastChange[c].time = time;
        this.lastChange[c].sign = Math.sign(d);
      }
    }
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
    if (state.aids.abs.active) this.lastAbsTime = this.step * this.physicsStep;
    if (this.step > 0) this.checkSkid(state, found);
    this.recentSlips.push(state.bodySlipAngle);
    if (this.recentSlips.length > SLIP_TREND_SNAPSHOTS + 1) this.recentSlips.shift();
    this.previousSlip = state.bodySlipAngle;
    return this.emit(found);
  }

  private emit(found: CoachEvent[]): CoachEvent[] {
    for (const e of found) this.events.push(e);
    return found;
  }

  private checkSkid(s: Readonly<VehicleState>, found: CoachEvent[]): void {
    const t = this.t;
    const time = s.step * this.physicsStep;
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
      if (active.done && active.type === 'rear') this.checkRegrowth(active, s, time);
      if (
        slip < t.recoveryBodySlipAngle &&
        s.frontFrictionUse < t.recoveryFrictionUse &&
        s.rearFrictionUse < t.recoveryFrictionUse
      ) {
        found.push({
          kind: 'recovery',
          time,
          step: s.step,
          skid: active.index,
          duration: time - active.onsetTime,
          peakBodySlipAngle: active.peakBodySlipAngle,
        });
        this.recovered = { index: active.index, direction: active.direction, time };
        this.active = null;
      }
      return;
    }

    if (onset === null) return;
    const r = this.recovered;
    const over =
      r !== null && r.direction !== onset.direction && time - r.time <= t.overcorrectionWindow
        ? { previousSkid: r.index, sinceRecovery: time - r.time }
        : null;
    this.startSkid(s, onset.type, onset.direction, found, over);
  }

  /**
   * After a correct reaction in a rear skid, opens a new reaction window when the slide grows
   * again on the skid's side by more than `regrowthBodySlipAngle` (see the module doc).
   */
  private checkRegrowth(a: ActiveSkid, s: Readonly<VehicleState>, time: number): void {
    // Body slip on the skid's side: tail out to the right (beta < 0) for a skid to the left.
    const sideSlip = Math.max(0, -a.direction * s.bodySlipAngle);
    if (sideSlip > a.settledSlip + this.t.regrowthBodySlipAngle) {
      a.done = false;
      a.reopened = true;
      a.baselines = this.baselinesAt(time);
      a.graceEnd = time + this.t.reactionGrace;
      return;
    }
    a.settledSlip = Math.min(a.settledSlip, sideSlip);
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
    const target = bicycleYawRate(
      s.velocity.x,
      s.roadWheelAngle,
      this.wheelbase,
      this.understeerGradient,
    );
    if (
      Math.abs(target) >= t.minYawRateTarget &&
      this.frontSaturated(s) &&
      s.angularVelocity.z * Math.sign(target) < (1 - t.yawRateShortfall) * Math.abs(target)
    ) {
      return { type: 'front', direction: target > 0 ? 1 : -1 };
    }
    return null;
  }

  /** Front axle friction use over the threshold, or a front wheel past its peak slip. */
  private frontSaturated(s: Readonly<VehicleState>): boolean {
    if (s.frontFrictionUse > this.t.frontFrictionUse) return true;
    for (let i = 0; i < 2; i++) {
      const w = s.wheels[i];
      if (w === undefined || !w.inContact) continue;
      // Fz = Fz0 = 1: the normalised slip does not depend on the load.
      const tire = computeTireForces(
        SURFACES[w.surface],
        1,
        1,
        w.slipRatio,
        w.slipAngle,
        this.tire,
      );
      if (tire.slipNorm >= this.t.frontSlipNorm) return true;
    }
    return false;
  }

  /** Takes each channel's baseline from now on (see the module doc). */
  private baselinesAt(time: number): Record<InputChannel, ChannelBaseline> {
    const input = this.input as DriverInput;
    const out = {} as Record<InputChannel, ChannelBaseline>;
    for (const c of INPUT_CHANNELS) {
      const last = this.lastChange[c];
      const moving = time - last.time <= this.t.inputMotionWindow;
      out[c] = moving ? { value: null, ramp: last.sign } : { value: input[c], ramp: 0 };
    }
    return out;
  }

  private startSkid(
    s: Readonly<VehicleState>,
    type: SkidType,
    direction: Side,
    found: CoachEvent[],
    over: { previousSkid: number; sinceRecovery: number } | null,
  ): void {
    const index = this.skids++;
    const time = s.step * this.physicsStep;
    this.active = {
      index,
      type,
      direction,
      onsetTime: time,
      inputAtOnset: copyInput(this.input as DriverInput),
      baselines: this.baselinesAt(time),
      graceEnd: time + this.t.reactionGrace,
      reacted: false,
      done: false,
      settledSlip: 0,
      reopened: false,
      peakBodySlipAngle: Math.abs(s.bodySlipAngle),
    };
    this.recovered = null;
    found.push({ kind: 'skidOnset', time, step: s.step, skid: index, type, direction });
    if (over !== null) {
      found.push({ kind: 'overcorrection', time, step: s.step, skid: index, ...over });
    }
  }

  private checkReaction(time: number, found: CoachEvent[]): void {
    const a = this.active;
    if (a === null || a.done) return;
    const now = this.input as DriverInput;
    const changes: InputChange[] = [];
    for (const c of INPUT_CHANNELS) {
      const b = a.baselines[c];
      if (b.value === null) {
        const d = now[c] - this.previous[c];
        if (d !== 0 && Math.sign(d) === -b.ramp) {
          // Reversed: measured from the value before the reversal.
          b.value = this.previous[c];
        } else if (d === 0 && time - this.lastChange[c].time > this.t.inputMotionWindow) {
          // Stopped: measured from where it stopped.
          b.value = now[c];
        } else if (time >= a.graceEnd) {
          // Still going past the reaction time: what follows is the driver's doing.
          b.value = now[c];
        } else {
          continue;
        }
        b.ramp = 0;
      }
      const delta = now[c] - b.value;
      const threshold = c === 'steer' ? this.t.reactionSteer : this.t.reactionPedal;
      if (Math.abs(delta) > threshold) changes.push({ channel: c, delta });
    }
    if (changes.length === 0) return;
    const correct = this.rule({
      type: a.type,
      direction: a.direction,
      inputAtOnset: a.inputAtOnset,
      changes,
      steer: now.steer,
      slipGrowing: slipStillGrowing(this.recentSlips),
    });
    const first = !a.reacted;
    const opensWindow = a.reopened;
    a.reacted = true;
    a.reopened = false;
    if (correct) {
      a.done = true;
      const slip = this.recentSlips[this.recentSlips.length - 1] ?? 0;
      a.settledSlip = Math.max(0, -a.direction * slip);
    }
    // After a wrong move, look for the first correct one, from baselines taken again now. The
    // channel that just moved counts as moving, so the rest of a wrong ramp is not reported.
    else {
      a.baselines = this.baselinesAt(time);
      a.graceEnd = Infinity;
    }
    if (!first && !correct && !opensWindow) return;
    found.push({
      kind: 'reaction',
      time,
      step: this.step,
      skid: a.index,
      reactionTime: time - a.onsetTime,
      first,
      changes,
      correct,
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
