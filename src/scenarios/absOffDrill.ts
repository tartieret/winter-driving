/**
 * Drill 3, "Braking without ABS" (concept, drill 3; issue #39): the stop of drill 2 with ABS
 * switched off. It shows that locked wheels do not steer and practises threshold braking: press
 * hard, but not hard enough to lock the wheels, and ease off a locked brake to steer again (ICBC
 * Learn to Drive Smart, p. 116 and p. 123; the wording is `STRINGS.coach.drills.absOff`).
 *
 * The drill is data on the training area (src/scenarios/trainingArea.ts, owner-review R31): the
 * car starts at 50 km/h in the right lane of the lane-change lane, 70 m before the braking line,
 * with ABS off and fixed (`TRAINING_STARTS.drill3`); a row of cones closes the right lane 35 m
 * after the line. Nothing here acts on the car (Product Rule 1): whether the wheels lock, and
 * whether the car then goes straight into the cones whatever the steering, is the tire and brake
 * model's doing (W15, spec 11 V4).
 *
 * Run rules (owner-review R29): hitting a cone or a wheel reaching the snowbank (its centre past
 * the paved edge by `ABS_OFF_BANK_MARGIN`, as drill 5, owner-review R42) fails the run; stopping
 * completes it. The run does not complete on a line, since a car with locked rear wheels can slide
 * over one tail first. The scoring hooks and options are this drill's calibration (owner-review
 * R40); the post-run report is the shared one (`drillRunReport`, src/coach/drillReport.ts) with
 * this drill's registry entry (`absOffDrillSource`).
 */

import type { ScoreOptions } from '../coach/score';
import type { DrillSource } from './drills';
import { SNOWBANK_PROFILE } from './terrain';
import { TRAINING_ROAD, TRAINING_STARTS, trainingAreaScenario } from './trainingArea';
import type { Scenario } from './types';

/** Scenario id of drill 3 (owner-review R28), also its key in the replay header. */
export const ABS_OFF_DRILL_ID = 'drill-3-abs-off';

/** Id of the braking line, where the drill asks the driver to brake (training area marker). */
export const ABS_OFF_BRAKE_MARKER = 'lane-brake';
const BRAKE_MARKER = ABS_OFF_BRAKE_MARKER;

/**
 * Safe speed of the approach, m/s (owner-review R40): the start speed, 50 km/h, with 5 km/h of
 * margin for a driver holding it by eye. Prevention here means not speeding up toward the cones.
 */
export const ABS_OFF_SAFE_SPEED = 55 / 3.6;

/**
 * How far past the paved edge a wheel centre may go before the run fails, m: where the snowbank
 * starts to rise (`SNOWBANK_PROFILE.riseStart`; drill 5 uses the same, owner-review R42). Steering
 * into the free left lane stays on the road; a wheel on the bank is a car that did not hold it.
 */
export const ABS_OFF_BANK_MARGIN = SNOWBANK_PROFILE.riseStart;

/** Time limit, s (owner-review R40): the approach takes 5 s and a stop about 4 s. */
export const ABS_OFF_TIME_LIMIT = 25;

/**
 * Front axle friction use under braking at or over which the brake counts as at the threshold
 * (`ScoringCalibration.thresholdBrakingUse`, owner-review R40). Threshold braking uses most of the
 * front tires' grip without locking them: on packed snow a pedal that keeps the fronts rolling at
 * 80 % or more of their grip stops within about 3 m of a locked stop, while a light pedal (0.2)
 * uses about 70 % and stops several metres later.
 */
export const ABS_OFF_THRESHOLD_USE = 0.8;

/**
 * Pedal on-off cycles the smoothness measure allows per pedal (`pedalCycleAllowance`, default 1;
 * owner-review R40). On the keyboard the brake reaches full in 0.5 s and the wheels lock past a
 * pedal of about 0.35, so a keyboard driver brakes at the threshold by pulsing the key, which ICBC
 * describes ("Quickly release the brake and press hard again", Learn to Drive Smart p. 116). A
 * pulsed stop is lighter on average and takes up to about 10 s; at two to three pulses a second
 * that is up to about 20 cycles, with margin here.
 */
export const ABS_OFF_PEDAL_CYCLE_ALLOWANCE = 25;

/**
 * Drill 3's scoring options for `scoreRun` (src/coach/score.ts): the default weights (W12), the
 * two technique checks weighted equally, and the threshold and pedal-cycle calibration. No
 * reference stopping distance: on packed snow a locked stop is about as short as a threshold stop,
 * and the drill teaches steering control, not distance. A failed run is capped by the registry, as
 * in every drill (`DRILL_FAILED_TOTAL_CAP`, owner-review R51, answering R40's question).
 */
export const ABS_OFF_SCORE_OPTIONS: Readonly<ScoreOptions> = Object.freeze({
  calibration: Object.freeze({
    thresholdBrakingUse: ABS_OFF_THRESHOLD_USE,
    pedalCycleAllowance: ABS_OFF_PEDAL_CYCLE_ALLOWANCE,
  }),
});

/** Drill 3's scenario: a fresh copy on every call. */
export function absOffDrillScenario(): Scenario {
  const start = TRAINING_STARTS.drill3;
  const scenario = trainingAreaScenario(start);
  const brakeLine = scenario.markers.find((m) => m.id === BRAKE_MARKER);
  if (brakeLine === undefined) throw new Error(`training area has no marker "${BRAKE_MARKER}"`);
  // The drill's cue (STRINGS.coach.drills.absOff.cue, "Brake now") at the braking line (#163).
  const markers = scenario.markers.map((m) =>
    m.id === BRAKE_MARKER ? { ...m, prompt: 'absOff' } : m,
  );
  return {
    ...scenario,
    id: ABS_OFF_DRILL_ID,
    kind: 'drill',
    markers,
    run: {
      timeLimit: ABS_OFF_TIME_LIMIT,
      // In this order (R29: the first condition met wins a tie): a cone hit or a wheel on the
      // snowbank fails the run even on the step the car stops.
      endConditions: [
        { kind: 'collision', outcome: 'failed' },
        { kind: 'leftRoad', outcome: 'failed', wheels: 'any', edgeMargin: ABS_OFF_BANK_MARGIN },
        { kind: 'stopped', speedThreshold: 0.5, holdTime: 1, outcome: 'completed' },
      ],
    },
    scoring: {
      safeSpeed: ABS_OFF_SAFE_SPEED,
      safeSpeedZone: {
        road: TRAINING_ROAD,
        stationStart: start.station,
        stationEnd: brakeLine.station,
      },
      // Threshold braking (press hard, but not hard enough to lock the wheels), and easing off a
      // locked brake to steer again: ICBC Learn to Drive Smart, p. 116 and p. 123.
      techniqueChecks: ['progressiveBraking', 'releaseLockedBrakesToSteer'],
    },
  };
}

/** Drill 3 as the drill registry lists it (`DRILL_SOURCES`, ./drills.ts). */
export function absOffDrillSource(): DrillSource {
  return {
    scenario: absOffDrillScenario(),
    titleKey: 'absOff',
    scoreOptions: ABS_OFF_SCORE_OPTIONS,
  };
}
