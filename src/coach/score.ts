/**
 * The run score (docs/spec.md, section 8.4; W12): out of 100, per drill run, so that correct
 * technique outranks survival.
 *
 * The score reads only what a run leaves behind: the replay record (driver input of every step,
 * 60 Hz state snapshots, `src/coach/replay.ts`), the coach events found in it
 * (`src/coach/events.ts`), and the drill's data (scoring hooks, road geometry). It never reads the
 * vehicle model's running state, so a stored replay scores the same as the live run.
 *
 * ## Components (spec 8.4, weights of W12)
 *
 * Each component gives a fraction 0..1; its points are fraction × weight; the total is their sum.
 *
 * | Component         | Weight | How it is measured here                                          |
 * | ----------------- | ------ | ---------------------------------------------------------------- |
 * | Correct technique | 30     | Mean of the drill's technique checks (`scenario.scoring.techniqueChecks`), see below |
 * | Prevention        | 25     | Highest speed in the drill's safe-speed zone against its safe speed |
 * | Reaction time     | 15     | Per skid, onset to first correct input; mean over the skids (a skid under an ABS stop in a press-and-hold drill is not judged, as for `easeOffInSkid`) |
 * | Smoothness        | 15     | Steering reversals and pedal on-off cycles beyond an allowance   |
 * | Overcorrection    | 10     | Peak body slip angle of the worst secondary skid                 |
 * | Outcome           | 5      | Run completed (stayed on the road, stopped short of the obstacle), and stopping distance against the drill's reference when it gives one, scaled to the speed at which braking began when the drill gives the reference's speed |
 *
 * A run with no skid scores reaction time, overcorrection and the skid technique checks in full:
 * the driver prevented the skid, which is the first thing the official technique asks.
 *
 * A drill may cap the total of a failed run (`ScoreOptions.failedTotalCap`), when its set-up lets a
 * failed run collect most of the other components for free (drill 3, owner-review R40). The cap
 * may apply only to a run that braked lightly or not at all (`failedTotalCapLightBrakingAbove`:
 * the share of its braking time with the wheels rolling but under `thresholdBrakingUse`), so a run
 * with the official technique that fails narrowly, threshold braking or a locked brake eased off,
 * is not ranked below the classic mistake that completes; `ScoreBreakdown.failedTotalCap` says when
 * the cap lowered the total.
 *
 * ## Technique checks (owner-review R2)
 *
 * Skid checks, per skid of the kind the check is about (full marks when there is none):
 *
 * - `easeOffInSkid` (every skid, except, in a drill that also scores `pressAndHoldWithAbs`, one
 *   that starts under an ABS stop: ABS on and the brake at `brakeApplied` or more at onset, where
 *   that drill's technique is press and hold): the first reaction pressed no pedal harder, and each pedal in use
 *   at onset was eased off during the skid. Pedals held but not pressed harder, or a wrong first
 *   move that the driver then put right (a correct reaction followed), earn `correctedCredit`.
 * - `noAddedLockInUndersteer` (front skids): the first reaction added no steering lock toward the
 *   turn, and none was added later in the skid (past the coach's reaction grace, by more than
 *   `addedLockSteer` beyond the most lock held up to then). Added lock then unwound, or a correct
 *   first reaction followed by added lock, earns `correctedCredit`. A steering key held at the
 *   keyboard's range does not add lock as the range widens with the car slowing (the request did
 *   not change).
 * - `brakeReleasedInRearSkid` (rear skids): a brake in use at onset was released (to
 *   `brakeReleased` or less) during the skid; a brake not in use was not applied.
 * - `steerTowardIntendedPath` (rear skids): the driver steered against the nose's swing (look and
 *   steer where you want to go), or held a counter-steer from before onset through a skid that
 *   recovered, without turning the wheel toward the swing during it, and the first steering move
 *   was not toward the swing.
 *   Taking back a counter-steer as the car straightens (the slide no longer growing, the wheel
 *   still turned against the swing or straight) is not a move toward the swing (owner-review
 *   R44). Steering the wrong way first, then right, earns `correctedCredit`. A skid that recovered
 *   within `quickRecovery` without a wrong move needs no steering.
 * - `straightenAsCarRecovers` (rear skids): the skid recovered and no overcorrection followed it
 *   (the wheels were straightened as the car straightened).
 *
 * Action checks (zero when the driver never did the action the drill teaches):
 *
 * - `progressiveBraking`: share of the braking time with no wheel locked (slip ratio at or below
 *   -`wheelLockSlip`) and, when the drill sets `thresholdBrakingUse` above 0 (threshold braking,
 *   drill 3), the front axle's friction use at or over it: the brake uses most of the front tires'
 *   grip without locking them.
 * - `gentleThrottle`: share of the time on the throttle with no wheel spinning (slip ratio at or
 *   above `wheelSpinSlip`) and TCS not acting: TCS acting means the pedal asked the tires for more
 *   than they had, so a floored pedal does not earn full marks because TCS hid the spin (issue
 *   #115, item 2; owner-review R41). It never rewards climbing time or distance (W17).
 * - `pressAndHoldWithAbs`: from the first firm application with ABS switched on until the car
 *   stops, the share of the time the pedal stayed at `firmBrake` or more.
 * - `noAbsPumping`: no pumping event (zero after any pumping); full marks when the brake was never
 *   applied with ABS on (nothing to judge).
 * - `steerAroundObstacle`: the driver steered by `steerAroundMin` or more while braking, for
 *   `steerAroundTime` in all (a tap does not count), and hit
 *   nothing (half credit when it steered but hit something). With `ScoreOptions.obstacleZone`
 *   (drill 2), only braking, steering and hits while the centre of gravity is in that station range
 *   count (issue #115): a steering wobble far from the obstacle, or a cone hit elsewhere, does not.
 * - `releaseLockedBrakesToSteer`: each time a front wheel locked, the brake came off and the wheels
 *   rolled again before the car stopped, scored on how quickly (full marks when nothing locked).
 *
 * Every weight and threshold here is a calibration value (owner-review R30). A drill may override
 * the component weights (they must still sum to 100), weigh its technique checks, give a reference
 * stopping distance and tune the calibration through `ScoreOptions`.
 */

import type { VehicleState } from '../physics/types';
import { keyboardSteerRange } from '../input/mapping';
import { INPUT_TUNING } from '../input/tuning';
import { degreesToRadians } from '../physics/units';
import { buildRoadGeometry, stationAt } from '../scenarios/geometry';
import type {
  RunOutcome,
  RunRules,
  Scenario,
  StationRange,
  TechniqueCheckId,
} from '../scenarios/types';
import {
  COACH_EVENT_THRESHOLDS,
  detectEvents,
  slipStillGrowing,
  SLIP_TREND_SNAPSHOTS,
  type CoachEvent,
  type CoachEventOptions,
  type CoachEventThresholds,
  type ReactionEvent,
  type SkidOnsetEvent,
} from './events';
import type { ReplayRecord } from './replay';

/** The components of spec 8.4, in the order the post-run screen lists them. */
export const SCORE_COMPONENT_IDS = [
  'technique',
  'prevention',
  'reactionTime',
  'smoothness',
  'overcorrection',
  'outcome',
] as const;
export type ScoreComponentId = (typeof SCORE_COMPONENT_IDS)[number];

/** Points of each component; they sum to 100. */
export type ScoreWeights = Record<ScoreComponentId, number>;

/** W12: technique outranks survival, outcome weighs least. */
export const SCORE_WEIGHTS: Readonly<ScoreWeights> = {
  technique: 30,
  prevention: 25,
  reactionTime: 15,
  smoothness: 15,
  overcorrection: 10,
  outcome: 5,
};

/** Calibration of the measures (owner-review R30). SI units; pedals and steer normalised. */
export interface ScoringCalibration {
  /** Credit for a wrong first move that the driver then put right, 0..1. */
  correctedCredit: number;
  /** Reaction time at or under which a reaction earns full marks, s. */
  reactionFull: number;
  /** Reaction time at or over which a reaction earns nothing, s. */
  reactionZero: number;
  /** A skid that recovers this soon after onset, with no wrong move, needed no steering, s. */
  quickRecovery: number;
  /** A wheel with a slip ratio at or below minus this is locked. */
  wheelLockSlip: number;
  /**
   * Front axle friction use (`VehicleState.frontFrictionUse`) at or over which braking counts as
   * at the threshold for `progressiveBraking`, 0..1. 0 (the default): any braking with no wheel
   * locked counts. Drill 3 sets it (owner-review R40) to reward a pedal near the tires' peak.
   */
  thresholdBrakingUse: number;
  /** A wheel with a slip ratio at or above this is spinning (spec 11, V10: 0.3). */
  wheelSpinSlip: number;
  /** Brake pedal at or over which the brake is pressed firmly (press and hold). */
  firmBrake: number;
  /** Steering that counts as steering around an obstacle, normalised (1 = full lock). */
  steerAroundMin: number;
  /** How long that steering must last while braking to count, s (a tap is not steering around). */
  steerAroundTime: number;
  /**
   * Steering further toward the turn, past the reaction grace of a front skid, that counts as
   * adding lock, normalised (`noAddedLockInUndersteer`).
   */
  addedLockSteer: number;
  /**
   * Largest gap between the steering and the keyboard's speed-sensitive range (spec 7) for the
   * steering to count as a steering key held at that range, normalised (`noAddedLockInUndersteer`).
   */
  keyboardRangeTolerance: number;
  /** Time from a front wheel locking to it rolling again that earns full marks, s. */
  lockReleaseFull: number;
  /** Time from a front wheel locking to it rolling again that earns nothing, s. */
  lockReleaseZero: number;
  /** Share over the safe speed at which prevention earns nothing (linear from the safe speed). */
  safeSpeedTolerance: number;
  /** Peak body slip angle of a secondary skid that leaves no overcorrection marks, rad. */
  overcorrectionZeroSlip: number;
  /** Share over the reference stopping distance at which the stopping measure earns nothing. */
  stoppingTolerance: number;
  /** Speed under which the car has stopped, m/s. */
  stopSpeed: number;
  /** Steering movement that counts as one direction of travel, normalised (hysteresis). */
  steerReversalHysteresis: number;
  /** Steering reversals allowed for the run itself, before any skid. */
  steerReversalAllowance: number;
  /** Steering reversals allowed per skid (catch it, then straighten). */
  steerReversalsPerSkid: number;
  /** Smoothness lost per reversal beyond the allowance, 0..1. */
  steerReversalCost: number;
  /** On-off cycles allowed per pedal (one application is not a cycle). */
  pedalCycleAllowance: number;
  /** Smoothness lost per pedal cycle beyond the allowance, 0..1. */
  pedalCycleCost: number;
}

/** Default calibration (owner-review R30). */
export const SCORING_CALIBRATION: Readonly<ScoringCalibration> = {
  correctedCredit: 0.5,
  // Full marks at about the reaction time of an alert driver to an expected event (Green 2000:
  // about 0.75 s); nothing past the time of a surprised driver with margin (about 1.5 s, doubled
  // here because a skid is harder to read than a brake light).
  reactionFull: 0.75,
  reactionZero: 2.5,
  quickRecovery: 0.75,
  // Well past the peak of the slip curve on every surface (0.1 to 0.2): the wheel is sliding.
  wheelLockSlip: 0.5,
  thresholdBrakingUse: 0,
  wheelSpinSlip: 0.3,
  firmBrake: 0.8,
  // About 26° of steering wheel on the sedan (full lock ±525°).
  steerAroundMin: 0.05,
  steerAroundTime: 0.3,
  // About 26° of steering wheel on the sedan, as `steerAroundMin`: more than holding the wheel
  // steady, or a small correction, moves it (owner-review R42).
  addedLockSteer: 0.05,
  // The range moves by about 0.01 per km/h: well over what the car loses between two snapshots.
  keyboardRangeTolerance: 0.01,
  lockReleaseFull: 0.75,
  lockReleaseZero: 2.5,
  // 25 % over the safe speed is about 56 % more kinetic energy to lose.
  safeSpeedTolerance: 0.25,
  overcorrectionZeroSlip: degreesToRadians(15),
  stoppingTolerance: 0.5,
  stopSpeed: 0.5,
  steerReversalHysteresis: 0.05,
  steerReversalAllowance: 2,
  steerReversalsPerSkid: 2,
  steerReversalCost: 0.1,
  pedalCycleAllowance: 1,
  pedalCycleCost: 0.15,
};

/** One technique check's result. */
export interface TechniqueCheckResult {
  id: TechniqueCheckId;
  /** 0..1 */
  score: number;
  /** Weight of the check in the technique component (default 1). */
  weight: number;
  /**
   * Whether the run gave the check something to judge (a skid of its kind, a brake application).
   * A skid check with nothing to judge scores 1 (the skid was prevented); an action check scores 0
   * (the driver never did what the drill teaches).
   */
  exercised: boolean;
}

/** One component of the breakdown. */
export interface ScoreComponent {
  id: ScoreComponentId;
  /** Points available. */
  weight: number;
  /** Share earned, 0..1. */
  fraction: number;
  /** fraction × weight. */
  points: number;
}

/** What the post-run screen shows (spec 8.4). */
export interface ScoreBreakdown {
  /**
   * 0..100, the sum of the components' points, unrounded; for a failed run, at most the drill's
   * `failedTotalCap` when it gives one and the cap applies (`failedTotalCapLightBrakingAbove`).
   */
  total: number;
  /**
   * The cap that lowered this run's total, with the total before it, for the post-run screen to
   * say so; null when no cap lowered the total.
   */
  failedTotalCap: { cap: number; uncappedTotal: number } | null;
  components: ScoreComponent[];
  techniqueChecks: TechniqueCheckResult[];
  /** Per skid: its kind and the time to the first correct input (null: none came). */
  skids: SkidSummary[];
  /** Highest speed in the safe-speed zone, m/s, or null if the car never entered it. */
  zoneSpeed: number | null;
  /** Stopping distance from the stop's brake application, m, or null if none or no stop. */
  stoppingDistance: number | null;
  /** Speed when that brake application began, m/s, or null when there was no stop. */
  stoppingStartSpeed: number | null;
  /**
   * The reference the stopping distance was scored against, m (scaled to `stoppingStartSpeed`
   * when the drill gives `stoppingDistanceReferenceSpeed`), or null when the drill gives none or
   * there was no stop.
   */
  stoppingReference: number | null;
  outcome: RunOutcome;
}

export interface SkidSummary {
  skid: number;
  type: SkidOnsetEvent['type'];
  /** Onset to the first correct input, s; null when no correct input came. */
  reactionTime: number | null;
  /** Whether the skid recovered (coach recovery event). */
  recovered: boolean;
  /** Whether this skid overcorrected an earlier one. */
  overcorrection: boolean;
}

/** Per-drill hooks (the drill's data sets them) and test overrides. */
export interface ScoreOptions {
  /** The drill's component weights, summing to 100 (default W12). */
  weights?: Readonly<ScoreWeights>;
  /** Weight of each technique check in the technique component (default 1 each). */
  techniqueWeights?: Partial<Record<TechniqueCheckId, number>>;
  /** Reference stopping distance of the drill, m (> 0), for the outcome; none by default. */
  stoppingDistanceReference?: number;
  /**
   * Speed the reference stopping distance is for, m/s (> 0). When given, the reference scales
   * with the square of the speed at which braking began over this speed (the stop of a constant
   * deceleration), so a driver who brakes later, and faster, is not held to a slower car's stop.
   * Without it the reference is a fixed distance.
   */
  stoppingDistanceReferenceSpeed?: number;
  /**
   * The approach to the drill's obstacle (drill 2): `steerAroundObstacle` only counts braking,
   * steering and hits while the centre of gravity is in this station range. The whole run by
   * default.
   */
  obstacleZone?: Readonly<StationRange>;
  /**
   * Highest total a failed run can score, 0..100; none by default. For a drill where a failed run
   * would otherwise outscore a completed one (drill 3, owner-review R40).
   */
  failedTotalCap?: number;
  /**
   * With `failedTotalCap`: the cap applies only to a run that braked lightly, 0..1. That is a run
   * whose share of braking time (brake applied, car moving) with no wheel locked and the front
   * axle's friction use under `ScoringCalibration.thresholdBrakingUse` is above this value, or a
   * run that never braked. A failed run that braked at the threshold, or locked the wheels (and
   * eased off, or not), keeps its total (drill 3, owner-review R40). Without it the cap applies to
   * every failed run.
   */
  failedTotalCapLightBrakingAbove?: number;
  /** Overrides of the default calibration. */
  calibration?: Partial<ScoringCalibration>;
  /** The coach events of the run; found from the record with `coach` when omitted. */
  events?: readonly CoachEvent[];
  /** Options for the coach detectors: their thresholds are used here too. */
  coach?: CoachEventOptions;
}

/**
 * The outcome of a run from its end reason (`ReplayEnd.reason`) and the drill's run rules: the
 * outcome of the end conditions of that kind, when they agree. A time limit or the recording cap
 * is a failed run. Null when the reason names no condition of the rules, or conditions of that
 * kind disagree (two crossed lines, one completing and one failing): the runtime then knows better
 * and passes the outcome itself.
 */
export function outcomeForEnd(rules: Readonly<RunRules>, reason: string): RunOutcome | null {
  if (reason === 'timeLimit' || reason === 'recordLimit') return 'failed';
  const outcomes = new Set(
    rules.endConditions.filter((c) => c.kind === reason).map((c) => c.outcome),
  );
  return outcomes.size === 1 ? ([...outcomes][0] as RunOutcome) : null;
}

/** Checks a set of weights: finite, non-negative, summing to 100. */
export function validateWeights(weights: Readonly<ScoreWeights>): void {
  let sum = 0;
  for (const id of SCORE_COMPONENT_IDS) {
    const w = weights[id];
    if (!Number.isFinite(w) || w < 0) throw new RangeError(`Weight of ${id} invalid: ${w}`);
    sum += w;
  }
  if (Math.abs(sum - 100) > 1e-9) throw new RangeError(`Weights sum to ${sum}, not 100`);
}

const clamp01 = (x: number) => Math.min(1, Math.max(0, x));

/** 1 at or under `full`, 0 at or over `zero`, linear between. */
function ramp(value: number, full: number, zero: number): number {
  if (value <= full) return 1;
  if (value >= zero) return 0;
  return (zero - value) / (zero - full);
}

/** The record's inputs expanded per step (index k is step k; index 0 unused). */
interface StepInputs {
  steer: Float64Array;
  throttle: Float64Array;
  brake: Float64Array;
  abs: Uint8Array;
  steps: number;
}

function expandInputs(record: ReplayRecord): StepInputs {
  const steps = record.end.step;
  const out: StepInputs = {
    steer: new Float64Array(steps + 1),
    throttle: new Float64Array(steps + 1),
    brake: new Float64Array(steps + 1),
    abs: new Uint8Array(steps + 1),
    steps,
  };
  let k = 1;
  for (const run of record.inputs) {
    for (let n = 0; n < run.stepCount && k <= steps; n++, k++) {
      out.steer[k] = run.input.steer;
      out.throttle[k] = run.input.throttle;
      out.brake[k] = run.input.brake;
      out.abs[k] = run.input.aids.abs ? 1 : 0;
    }
  }
  return out;
}

/** A skid as the coach found it, with the steps it spans. */
interface SkidSpan {
  onset: SkidOnsetEvent;
  /** Last step of the skid: its recovery, the next skid's onset, or the end of the run. */
  endStep: number;
  recovered: boolean;
  overcorrected: boolean;
  /** Whether a later skid overcorrects this one. */
  overcorrectedBy: number | null;
  reactions: ReactionEvent[];
  /** Peak |body slip angle| during the skid, rad (from its recovery, else the snapshots). */
  peakSlip: number;
}

function skidSpans(events: readonly CoachEvent[], record: ReplayRecord): SkidSpan[] {
  const onsets = events.filter((e): e is SkidOnsetEvent => e.kind === 'skidOnset');
  return onsets.map((onset, i) => {
    const recovery = events.find((e) => e.kind === 'recovery' && e.skid === onset.skid);
    const next = onsets[i + 1];
    const endStep =
      recovery !== undefined ? recovery.step : next !== undefined ? next.step : record.end.step;
    let peakSlip = 0;
    if (recovery !== undefined && recovery.kind === 'recovery') {
      peakSlip = recovery.peakBodySlipAngle;
    } else {
      for (const s of record.snapshots) {
        if (s.step >= onset.step && s.step <= endStep) {
          peakSlip = Math.max(peakSlip, Math.abs(s.bodySlipAngle));
        }
      }
    }
    const later = events.find((e) => e.kind === 'overcorrection' && e.previousSkid === onset.skid);
    return {
      onset,
      endStep,
      recovered: recovery !== undefined,
      overcorrected: events.some((e) => e.kind === 'overcorrection' && e.skid === onset.skid),
      overcorrectedBy: later !== undefined && later.kind === 'overcorrection' ? later.skid : null,
      reactions: events.filter(
        (e): e is ReactionEvent => e.kind === 'reaction' && e.skid === onset.skid,
      ),
      peakSlip,
    };
  });
}

/** Context shared by the measures. */
interface Run {
  record: ReplayRecord;
  inputs: StepInputs;
  events: readonly CoachEvent[];
  skids: SkidSpan[];
  c: ScoringCalibration;
  t: CoachEventThresholds;
  dt: number;
  /** The drill scores `pressAndHoldWithAbs`: its technique under an ABS stop is press and hold. */
  scoresPressAndHold: boolean;
  /** Whether the car's centre of gravity is in the obstacle zone at step k (always without one). */
  inObstacleZone: (k: number) => boolean;
}

/** First correct reaction of a skid (the first one when correct, else the later correct one). */
function firstCorrect(skid: SkidSpan): ReactionEvent | undefined {
  return skid.reactions.find((r) => r.correct);
}

function firstReaction(skid: SkidSpan): ReactionEvent | undefined {
  return skid.reactions.find((r) => r.first);
}

/** Steps of a skid window, onset to end, inclusive (input steps after the onset snapshot). */
function forSkidSteps(run: Run, skid: SkidSpan, visit: (k: number) => void): void {
  const last = Math.min(skid.endStep, run.inputs.steps);
  for (let k = skid.onset.step + 1; k <= last; k++) visit(k);
}

/** The input held at the onset snapshot (the input of the onset step). */
function inputAtOnset(
  run: Run,
  skid: SkidSpan,
): { steer: number; throttle: number; brake: number } {
  const k = Math.max(1, Math.min(skid.onset.step, run.inputs.steps));
  return {
    steer: run.inputs.steer[k] ?? 0,
    throttle: run.inputs.throttle[k] ?? 0,
    brake: run.inputs.brake[k] ?? 0,
  };
}

/** Mean of per-skid scores; null (not exercised) when no skid matches. */
function perSkid(
  run: Run,
  match: (s: SkidSpan) => boolean,
  score: (s: SkidSpan) => number,
): number | null {
  const list = run.skids.filter(match);
  if (list.length === 0) return null;
  return list.reduce((sum, s) => sum + score(s), 0) / list.length;
}

/**
 * A skid that starts under an ABS stop (ABS on, brake at `brakeApplied` or more) in a drill that
 * scores `pressAndHoldWithAbs`: the technique the drill teaches there is press and hold, so
 * `easeOffInSkid` does not judge it. In any other drill (a braked skid in a curve, say) ABS being
 * on is no reason to keep the brake on, and the check still judges the skid.
 */
function underAbsStop(run: Run, skid: SkidSpan): boolean {
  if (!run.scoresPressAndHold) return false;
  const k = Math.max(1, Math.min(skid.onset.step, run.inputs.steps));
  return run.inputs.abs[k] === 1 && inputAtOnset(run, skid).brake >= run.t.brakeApplied;
}

function easeOffInSkid(run: Run): number | null {
  const { c, t } = run;
  return perSkid(
    run,
    (skid) => !underAbsStop(run, skid),
    (skid) => {
      const first = firstReaction(skid);
      const wrongFirst =
        first !== undefined && first.changes.some((ch) => ch.channel !== 'steer' && ch.delta > 0);
      const at = inputAtOnset(run, skid);
      let eased = true;
      for (const pedal of ['throttle', 'brake'] as const) {
        if (at[pedal] <= t.brakeReleased) continue;
        let dropped = false;
        const values = run.inputs[pedal];
        forSkidSteps(run, skid, (k) => {
          const v = values[k] ?? 0;
          if (v <= t.brakeReleased || at[pedal] - v > t.reactionPedal) dropped = true;
        });
        if (!dropped) eased = false;
      }
      if (!wrongFirst) return eased ? 1 : c.correctedCredit;
      return firstCorrect(skid) !== undefined ? c.correctedCredit : 0;
    },
  );
}

/**
 * Whether the steering went further toward the turn later in a front skid: past the reaction
 * grace after onset, by more than `addedLockSteer` beyond the most lock the driver held between
 * onset and the end of the grace (what was already under way when the skid started).
 */
function lockAddedLater(run: Run, skid: SkidSpan): boolean {
  const direction = skid.onset.direction;
  const graceEnd = skid.onset.step + Math.round(run.t.reactionGrace / run.dt);
  const at = snapshotIndexer(run.record.snapshots);
  const tolerance = run.c.keyboardRangeTolerance;
  /** Whether the lock at step k is a steering key held at the keyboard range for the speed. */
  const atKeyboardRange = (k: number, lock: number): boolean => {
    const s = at(k);
    return s !== null && Math.abs(lock - keyboardSteerRange(s.speed, INPUT_TUNING)) <= tolerance;
  };
  let base = direction * inputAtOnset(run, skid).steer;
  // Whether the most lock held up to the end of the grace was a steering key held at its range.
  let keyHeld = atKeyboardRange(skid.onset.step, base);
  let added = false;
  forSkidSteps(run, skid, (k) => {
    const lock = direction * (run.inputs.steer[k] ?? 0);
    if (k <= graceEnd) {
      if (lock > base) {
        base = lock;
        keyHeld = atKeyboardRange(k, lock);
      }
    } else if (lock > base + run.c.addedLockSteer) {
      // The keyboard's speed-sensitive range widens as the car slows: a key still held follows
      // it. That is the same request, not added lock (owner-review R42).
      if (!(keyHeld && atKeyboardRange(k, lock))) added = true;
    }
  });
  return added;
}

function noAddedLockInUndersteer(run: Run): number | null {
  return perSkid(
    run,
    (s) => s.onset.type === 'front',
    (skid) => {
      const first = firstReaction(skid);
      const addedFirst =
        first !== undefined &&
        first.changes.some(
          (ch) => ch.channel === 'steer' && Math.sign(ch.delta) === skid.onset.direction,
        );
      if (addedFirst) return firstCorrect(skid) !== undefined ? run.c.correctedCredit : 0;
      return lockAddedLater(run, skid) ? run.c.correctedCredit : 1;
    },
  );
}

function brakeReleasedInRearSkid(run: Run): number | null {
  const { t } = run;
  return perSkid(
    run,
    (s) => s.onset.type === 'rear',
    (skid) => {
      const atOnset = inputAtOnset(run, skid).brake;
      let released = false;
      let applied = false;
      forSkidSteps(run, skid, (k) => {
        const b = run.inputs.brake[k] ?? 0;
        if (b <= t.brakeReleased) released = true;
        if (b >= t.brakeApplied && b > atOnset + t.reactionPedal) applied = true;
      });
      if (atOnset > t.brakeReleased) return released && !applied ? 1 : 0;
      return applied ? 0 : 1;
    },
  );
}

function steerTowardIntendedPath(run: Run): number | null {
  const { c, t } = run;
  return perSkid(
    run,
    (s) => s.onset.type === 'rear',
    (skid) => {
      const direction = skid.onset.direction;
      // The first steering move the coach saw (its ramp handling applies), from the reactions,
      // with the steering it left the wheel at and whether the slide was still growing.
      const steerMoves = skid.reactions.flatMap((r) =>
        r.changes
          .filter((ch) => ch.channel === 'steer')
          .map((ch) => ({
            delta: ch.delta,
            steer: run.inputs.steer[r.step] ?? 0,
            slipGrowing: slipGrowingAt(run.record.snapshots, r.step),
          })),
      );
      const firstSteer = steerMoves[0];
      // Toward the swing: wrong, unless it takes back a counter-steer as the car straightens (the
      // slide no longer growing, the wheel still turned against the swing or straight; R44).
      const wrongFirst =
        firstSteer !== undefined &&
        Math.sign(firstSteer.delta) === direction &&
        (firstSteer.slipGrowing || direction * firstSteer.steer > 0);
      // Any counter-steer during the skid, against the steering held at onset; or one held at
      // onset (the driver caught the slide before the coach called it a skid), when the skid
      // recovered and the wheel never turned toward the swing during it.
      const atOnset = inputAtOnset(run, skid).steer;
      let counter = steerMoves.some((ch) => Math.sign(ch.delta) === -direction);
      if (skid.recovered && -direction * atOnset > t.reactionSteer) {
        let towardSwing = false;
        forSkidSteps(run, skid, (k) => {
          if (direction * (run.inputs.steer[k] ?? 0) > t.reactionSteer) towardSwing = true;
        });
        if (!towardSwing) counter = true;
      }
      forSkidSteps(run, skid, (k) => {
        if (-direction * ((run.inputs.steer[k] ?? 0) - atOnset) > t.reactionSteer) counter = true;
      });
      if (!wrongFirst) {
        if (counter) return 1;
        const quick =
          skid.recovered && (skid.endStep - skid.onset.step) * run.dt <= c.quickRecovery;
        return quick ? 1 : 0;
      }
      return counter ? c.correctedCredit : 0;
    },
  );
}

/**
 * Whether the slide was still growing when the input of step k was judged, as the coach's
 * reaction rule reads it (`slipStillGrowing`, src/coach/events.ts): from the snapshots before
 * step k, since the detector judges the input of step k before it sees that step's snapshot.
 */
function slipGrowingAt(snapshots: readonly VehicleState[], k: number): boolean {
  // The number of snapshots with step < k (snapshots are in step order).
  let lo = 0;
  let hi = snapshots.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if ((snapshots[mid] as VehicleState).step < k) lo = mid + 1;
    else hi = mid;
  }
  const from = Math.max(0, lo - 1 - SLIP_TREND_SNAPSHOTS);
  return slipStillGrowing(snapshots.slice(from, lo).map((x) => x.bodySlipAngle));
}

function straightenAsCarRecovers(run: Run): number | null {
  return perSkid(
    run,
    (s) => s.onset.type === 'rear',
    (skid) => (skid.recovered && skid.overcorrectedBy === null ? 1 : 0),
  );
}

/** Snapshot covering step k: the latest at or before it. */
function snapshotIndexer(snapshots: readonly VehicleState[]): (k: number) => VehicleState | null {
  let i = 0;
  let lastK = -1;
  return (k: number) => {
    if (k < lastK) i = 0;
    lastK = k;
    while (i + 1 < snapshots.length && (snapshots[i + 1] as VehicleState).step <= k) i++;
    const s = snapshots[i];
    return s !== undefined && s.step <= k ? s : null;
  };
}

function anyWheel(s: VehicleState, test: (slipRatio: number) => boolean, front = false): boolean {
  const n = front ? 2 : 4;
  for (let i = 0; i < n; i++) {
    const w = s.wheels[i];
    if (w !== undefined && w.inContact && test(w.slipRatio)) return true;
  }
  return false;
}

/** Share of the snapshots meeting `when` that do not meet `bad`; null when none meets `when`. */
function shareGood(
  run: Run,
  when: (s: VehicleState) => boolean,
  bad: (s: VehicleState) => boolean,
): number | null {
  let n = 0;
  let good = 0;
  for (const s of run.record.snapshots) {
    if (s.step === 0 || !when(s)) continue;
    n++;
    if (!bad(s)) good++;
  }
  return n === 0 ? null : good / n;
}

function progressiveBraking(run: Run): number | null {
  const { c, t } = run;
  // Keep both tests together: a locked tire on packed snow (flat curve past the peak) still reads a
  // friction use near 1, so the friction use alone would count a locked wheel as at the threshold.
  return shareGood(
    run,
    (s) => s.input.brake > t.brakeReleased && s.speed >= t.minSpeed,
    (s) => anyWheel(s, (k) => k <= -c.wheelLockSlip) || s.frontFrictionUse < c.thresholdBrakingUse,
  );
}

/**
 * Share of the braking time (as `progressiveBraking`) with every wheel rolling but the front axle's
 * friction use under `thresholdBrakingUse`: the brake left grip unused. Null when the driver never
 * braked. A locked wheel is not light braking, so a stamp and hold reads 0.
 */
function lightBrakingShare(run: Run): number | null {
  const { c, t } = run;
  const share = shareGood(
    run,
    (s) => s.input.brake > t.brakeReleased && s.speed >= t.minSpeed,
    (s) => !anyWheel(s, (k) => k <= -c.wheelLockSlip) && s.frontFrictionUse < c.thresholdBrakingUse,
  );
  return share === null ? null : 1 - share;
}

function gentleThrottle(run: Run): number | null {
  const { c, t } = run;
  return shareGood(
    run,
    (s) => s.input.throttle > t.brakeReleased,
    (s) => s.aids.tcs.active || anyWheel(s, (k) => k >= c.wheelSpinSlip),
  );
}

function pressAndHoldWithAbs(run: Run): number | null {
  const { c, inputs } = run;
  let start = -1;
  for (let k = 1; k <= inputs.steps; k++) {
    if (inputs.abs[k] === 1 && (inputs.brake[k] ?? 0) >= c.firmBrake) {
      start = k;
      break;
    }
  }
  if (start < 0) return null;
  const at = snapshotIndexer(run.record.snapshots);
  let n = 0;
  let held = 0;
  for (let k = start; k <= inputs.steps; k++) {
    const s = at(k);
    if (s !== null && s.step > start && s.speed < c.stopSpeed) break;
    n++;
    if ((inputs.brake[k] ?? 0) >= c.firmBrake) held++;
  }
  return n === 0 ? null : held / n;
}

/** Null when the brake was never applied with ABS switched on. */
function noAbsPumping(run: Run): number | null {
  const { inputs, t } = run;
  let absStop = false;
  for (let k = 1; k <= inputs.steps && !absStop; k++) {
    absStop = inputs.abs[k] === 1 && (inputs.brake[k] ?? 0) >= t.brakeApplied;
  }
  if (!absStop) return null;
  return run.events.some((e) => e.kind === 'pumping') ? 0 : 1;
}

function hitSomething(run: Run): boolean {
  return run.record.snapshots.some((s) => s.collision && run.inObstacleZone(s.step));
}

function steerAroundObstacle(run: Run): number | null {
  const { c, t, inputs } = run;
  let braked = false;
  let steering = 0;
  const needed = Math.max(1, Math.round(c.steerAroundTime / run.dt));
  for (let k = 1; k <= inputs.steps && steering < needed; k++) {
    if ((inputs.brake[k] ?? 0) < t.brakeApplied || !run.inObstacleZone(k)) continue;
    braked = true;
    if (Math.abs(inputs.steer[k] ?? 0) >= c.steerAroundMin) steering++;
  }
  const steered = steering >= needed;
  if (!braked) return null;
  if (!steered) return 0;
  return hitSomething(run) ? 0.5 : 1;
}

function releaseLockedBrakesToSteer(run: Run): number | null {
  const { c, t } = run;
  const locked = (s: VehicleState) =>
    s.speed >= t.minSpeed && anyWheel(s, (k) => k <= -c.wheelLockSlip, true);
  const scores: number[] = [];
  let lockStart: number | null = null;
  for (const s of run.record.snapshots) {
    if (s.step === 0) continue;
    const time = s.step * run.dt;
    if (lockStart === null) {
      if (locked(s)) lockStart = time;
      continue;
    }
    if (locked(s)) continue;
    // Rolling again while still moving: released in time; stopped while locked: never released.
    scores.push(
      s.speed >= t.minSpeed ? ramp(time - lockStart, c.lockReleaseFull, c.lockReleaseZero) : 0,
    );
    lockStart = null;
  }
  if (lockStart !== null) scores.push(0);
  if (scores.length === 0) return null;
  return scores.reduce((a, b) => a + b, 0) / scores.length;
}

/** Skid checks: nothing to judge means the skid was prevented (1). Action checks: 0. */
const TECHNIQUE_CHECKS: Record<
  TechniqueCheckId,
  { measure: (run: Run) => number | null; whenNotExercised: number }
> = {
  progressiveBraking: { measure: progressiveBraking, whenNotExercised: 0 },
  gentleThrottle: { measure: gentleThrottle, whenNotExercised: 0 },
  pressAndHoldWithAbs: { measure: pressAndHoldWithAbs, whenNotExercised: 0 },
  noAbsPumping: { measure: noAbsPumping, whenNotExercised: 1 },
  steerAroundObstacle: { measure: steerAroundObstacle, whenNotExercised: 0 },
  releaseLockedBrakesToSteer: { measure: releaseLockedBrakesToSteer, whenNotExercised: 1 },
  easeOffInSkid: { measure: easeOffInSkid, whenNotExercised: 1 },
  noAddedLockInUndersteer: { measure: noAddedLockInUndersteer, whenNotExercised: 1 },
  brakeReleasedInRearSkid: { measure: brakeReleasedInRearSkid, whenNotExercised: 1 },
  steerTowardIntendedPath: { measure: steerTowardIntendedPath, whenNotExercised: 1 },
  straightenAsCarRecovers: { measure: straightenAsCarRecovers, whenNotExercised: 1 },
};

/** Scores one technique check on a run. */
function techniqueCheck(run: Run, id: TechniqueCheckId, weight: number): TechniqueCheckResult {
  const check = TECHNIQUE_CHECKS[id];
  const value = check.measure(run);
  return {
    id,
    weight,
    exercised: value !== null,
    score: clamp01(value ?? check.whenNotExercised),
  };
}

/** Highest speed while the centre of gravity is in the safe-speed zone, or null. */
function zoneSpeed(run: Run, scenario: Scenario): number | null {
  const hooks = scenario.scoring;
  if (hooks === null) return null;
  const zone = hooks.safeSpeedZone;
  const road = scenario.roads.find((r) => r.id === zone.road);
  if (road === undefined) throw new RangeError(`Safe-speed zone on unknown road ${zone.road}`);
  const geometry = buildRoadGeometry(road);
  let hint: number | undefined;
  let best: number | null = null;
  for (const s of run.record.snapshots) {
    const loc = stationAt(geometry, s.position, hint);
    hint = loc.station;
    if (loc.station < zone.stationStart || loc.station > zone.stationEnd) continue;
    best = Math.max(best ?? 0, s.speed);
  }
  return best;
}

/**
 * Whether the centre of gravity is in `zone` at step k, from the snapshot covering the step (the
 * latest at or before it). Stations are found once per snapshot, so steps can be asked in any
 * order.
 */
function obstacleZoneTest(
  scenario: Scenario,
  record: ReplayRecord,
  zone: Readonly<StationRange> | undefined,
): (k: number) => boolean {
  if (zone === undefined) return () => true;
  const road = scenario.roads.find((r) => r.id === zone.road);
  if (road === undefined) throw new RangeError(`Obstacle zone on unknown road ${zone.road}`);
  const geometry = buildRoadGeometry(road);
  let hint: number | undefined;
  const inside = record.snapshots.map((s) => {
    const loc = stationAt(geometry, s.position, hint);
    hint = loc.station;
    return loc.station >= zone.stationStart && loc.station <= zone.stationEnd;
  });
  const steps = record.snapshots.map((s) => s.step);
  return (k: number) => {
    // Latest snapshot at or before step k (binary search: snapshots are in step order).
    let lo = 0;
    let hi = steps.length - 1;
    if (hi < 0 || (steps[0] as number) > k) return false;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if ((steps[mid] as number) <= k) lo = mid;
      else hi = mid - 1;
    }
    return inside[lo] as boolean;
  };
}

/**
 * Stopping distance from the start of the stop's brake application (`brakeApplied` or more, the
 * car above `stopSpeed`) to the first snapshot under `stopSpeed`, in plan, m; null when there was
 * none. Releases shorter than the coach's `pumpingWindow` (pumping) belong to the same stop; a
 * longer one starts a new stop at the next application.
 */
function stoppingDistance(run: Run): { distance: number; startSpeed: number } | null {
  const { c, t, inputs } = run;
  const at = snapshotIndexer(run.record.snapshots);
  let start: VehicleState | null = null;
  /** Step at which the brake was last released (at or under `brakeReleased`), or -1. */
  let releasedAt = -1;
  const window = Math.round(t.pumpingWindow / run.dt);
  for (let k = 1; k <= inputs.steps; k++) {
    const s = at(k);
    if (s === null) continue;
    if (start !== null && s.step > start.step && s.speed < c.stopSpeed) {
      return {
        distance: Math.hypot(s.position.x - start.position.x, s.position.z - start.position.z),
        startSpeed: start.speed,
      };
    }
    const brake = inputs.brake[k] ?? 0;
    if (brake <= t.brakeReleased) {
      if (releasedAt < 0) releasedAt = k;
    } else if (brake >= t.brakeApplied) {
      // A brake released for longer than the pumping window and applied again starts a new stop:
      // a touch of the brake long before the stop does not count the coast in between.
      const fresh = start === null || (releasedAt >= 0 && k - releasedAt > window);
      if (fresh && s.speed >= c.stopSpeed) start = s;
      releasedAt = -1;
    }
  }
  return null;
}

/** Steering reversals (with hysteresis) and pedal on-off cycles beyond the first application. */
function inputActivity(run: Run): {
  steerReversals: number;
  pedalCycles: { throttle: number; brake: number };
} {
  const { c, t } = run;
  let steerReversals = 0;
  let dir = 0;
  let anchor = run.record.inputs[0]?.input.steer ?? 0;
  const h = c.steerReversalHysteresis;
  const applications = { throttle: 0, brake: 0 };
  const held = { throttle: false, brake: false };
  for (const { input } of run.record.inputs) {
    const v = input.steer;
    if (dir === 0) {
      if (v - anchor > h) dir = 1;
      else if (anchor - v > h) dir = -1;
      if (dir !== 0) anchor = v;
    } else if (dir * (v - anchor) > 0) {
      anchor = v;
    } else if (dir * (anchor - v) > h) {
      steerReversals++;
      dir = -dir;
      anchor = v;
    }
    for (const pedal of ['throttle', 'brake'] as const) {
      if (held[pedal]) {
        if (input[pedal] <= t.brakeReleased) held[pedal] = false;
      } else if (input[pedal] >= t.brakeApplied) {
        held[pedal] = true;
        applications[pedal]++;
      }
    }
  }
  return {
    steerReversals,
    pedalCycles: {
      throttle: Math.max(0, applications.throttle - 1),
      brake: Math.max(0, applications.brake - 1),
    },
  };
}

function smoothness(run: Run): number {
  const { c } = run;
  const { steerReversals, pedalCycles } = inputActivity(run);
  const steerAllowance = c.steerReversalAllowance + c.steerReversalsPerSkid * run.skids.length;
  const steerPenalty = Math.max(0, steerReversals - steerAllowance) * c.steerReversalCost;
  const pedalPenalty =
    (Math.max(0, pedalCycles.throttle - c.pedalCycleAllowance) +
      Math.max(0, pedalCycles.brake - c.pedalCycleAllowance)) *
    c.pedalCycleCost;
  return clamp01(1 - steerPenalty - pedalPenalty);
}

/**
 * Reaction time, over the skids it judges: a skid under an ABS stop in a press-and-hold drill
 * (`underAbsStop`) is not judged, since the correct input there is to keep pressing and steer
 * around, not to unwind the steering or ease off (as for `easeOffInSkid`). Full marks when no
 * skid is judged.
 */
function reactionTime(run: Run): { fraction: number; perSkid: (number | null)[] } {
  const { c } = run;
  const perSkid = run.skids.map((s) => {
    const r = firstCorrect(s);
    return r === undefined ? null : r.reactionTime;
  });
  const judged = run.skids.filter((skid) => !underAbsStop(run, skid)).length;
  if (judged === 0) return { fraction: 1, perSkid };
  let sum = 0;
  run.skids.forEach((skid, i) => {
    if (underAbsStop(run, skid)) return;
    const time = perSkid[i];
    if (time !== null && time !== undefined) {
      sum += ramp(time, c.reactionFull, c.reactionZero);
      return;
    }
    // No correct input: full marks only if it recovered before the driver could react and no
    // wrong move came first.
    const quick = skid.recovered && (skid.endStep - skid.onset.step) * run.dt <= c.quickRecovery;
    if (quick && skid.reactions.length === 0) sum += 1;
  });
  return { fraction: sum / judged, perSkid };
}

function overcorrection(run: Run): number {
  const { c } = run;
  let worst = 1;
  for (const skid of run.skids) {
    if (!skid.overcorrected) continue;
    worst = Math.min(worst, clamp01(1 - skid.peakSlip / c.overcorrectionZeroSlip));
  }
  return worst;
}

/**
 * Scores a drill run. Returns null for a scenario without scoring hooks (free drive).
 *
 * @param scenario the drill that was run (its scoring hooks and roads)
 * @param record the decoded replay record of the run
 * @param outcome how the run ended, from the drill's end conditions (see `outcomeForEnd`)
 */
export function scoreRun(
  scenario: Scenario,
  record: ReplayRecord,
  outcome: RunOutcome,
  options: ScoreOptions = {},
): ScoreBreakdown | null {
  const hooks = scenario.scoring;
  if (hooks === null) return null;
  const weights = options.weights ?? SCORE_WEIGHTS;
  validateWeights(weights);
  const c: ScoringCalibration = { ...SCORING_CALIBRATION, ...options.calibration };
  const t: CoachEventThresholds = { ...COACH_EVENT_THRESHOLDS, ...options.coach?.thresholds };
  const events = options.events ?? detectEvents(record, options.coach);
  const run: Run = {
    record,
    inputs: expandInputs(record),
    events,
    skids: skidSpans(events, record),
    c,
    t,
    dt: record.header.physicsStep,
    scoresPressAndHold: hooks.techniqueChecks.includes('pressAndHoldWithAbs'),
    inObstacleZone: obstacleZoneTest(scenario, record, options.obstacleZone),
  };

  const checks = hooks.techniqueChecks.map((id) => {
    const w = options.techniqueWeights?.[id] ?? 1;
    if (!Number.isFinite(w) || w < 0) throw new RangeError(`Weight of check ${id} invalid: ${w}`);
    return techniqueCheck(run, id, w);
  });
  const checkWeight = checks.reduce((sum, ch) => sum + ch.weight, 0);
  const technique =
    checkWeight > 0 ? checks.reduce((sum, ch) => sum + ch.score * ch.weight, 0) / checkWeight : 0;

  const vZone = zoneSpeed(run, scenario);
  const prevention =
    vZone === null ? 0 : ramp(vZone, hooks.safeSpeed, hooks.safeSpeed * (1 + c.safeSpeedTolerance));

  const reaction = reactionTime(run);

  const stop = stoppingDistance(run);
  const completed = outcome === 'completed' ? 1 : 0;
  const reference = options.stoppingDistanceReference;
  const referenceSpeed = options.stoppingDistanceReferenceSpeed;
  let outcomeFraction = completed;
  let stoppingReference: number | null = null;
  if (reference !== undefined) {
    if (!(reference > 0)) throw new RangeError(`Stopping distance reference ${reference}`);
    if (referenceSpeed !== undefined && !(referenceSpeed > 0)) {
      throw new RangeError(`Stopping distance reference speed ${referenceSpeed}`);
    }
    let stopScore = 0;
    if (stop !== null) {
      stoppingReference =
        referenceSpeed === undefined
          ? reference
          : reference * (stop.startSpeed / referenceSpeed) ** 2;
      stopScore = ramp(
        stop.distance,
        stoppingReference,
        stoppingReference * (1 + c.stoppingTolerance),
      );
    }
    outcomeFraction = (completed + stopScore) / 2;
  }

  const fractions: Record<ScoreComponentId, number> = {
    technique,
    prevention,
    reactionTime: reaction.fraction,
    smoothness: smoothness(run),
    overcorrection: overcorrection(run),
    outcome: outcomeFraction,
  };
  const components = SCORE_COMPONENT_IDS.map((id) => {
    const fraction = clamp01(fractions[id]);
    return { id, weight: weights[id], fraction, points: fraction * weights[id] };
  });
  const sum = components.reduce((total, x) => total + x.points, 0);
  const cap = options.failedTotalCap;
  if (cap !== undefined && !(cap >= 0 && cap <= 100)) {
    throw new RangeError(`Failed run total cap ${cap}`);
  }
  const lightAbove = options.failedTotalCapLightBrakingAbove;
  if (lightAbove !== undefined && !(lightAbove >= 0 && lightAbove <= 1)) {
    throw new RangeError(`Failed run cap light braking bound ${lightAbove}`);
  }
  const braking = lightAbove === undefined ? null : lightBrakingShare(run);
  const capped =
    outcome === 'failed' &&
    cap !== undefined &&
    sum > cap &&
    (lightAbove === undefined || braking === null || braking > lightAbove);
  return {
    total: capped ? cap : sum,
    failedTotalCap: capped ? { cap, uncappedTotal: sum } : null,
    components,
    techniqueChecks: checks,
    skids: run.skids.map((s, i) => ({
      skid: s.onset.skid,
      type: s.onset.type,
      reactionTime: reaction.perSkid[i] ?? null,
      recovered: s.recovered,
      overcorrection: s.overcorrected,
    })),
    zoneSpeed: vZone,
    stoppingDistance: stop?.distance ?? null,
    stoppingStartSpeed: stop?.startSpeed ?? null,
    stoppingReference,
    outcome,
  };
}
