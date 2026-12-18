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
const BRAKE_MARKER = 'lane-brake';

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
 * Highest total of a failed run (`ScoreOptions.failedTotalCap`, owner-review R40). Without a skid
 * a run collects prevention, reaction time, smoothness and overcorrection (65 points) whatever its
 * outcome, so a light pedal that drives into the cones would outscore a locked stop that stops
 * short. Under the lowest completed locked stop on the model (about 55).
 */
export const ABS_OFF_FAILED_TOTAL_CAP = 50;

/**
 * The failed-run cap applies only to a run that braked lightly: one whose share of braking time
 * with the wheels rolling but the front friction use under `ABS_OFF_THRESHOLD_USE` is above this
 * value, or one that never braked (`ScoreOptions.failedTotalCapLightBrakingAbove`, owner-review
 * R40). On the model, braking on time or up to 0.8 s late: threshold braking (pedal 0.26 to 0.3)
 * reads 0.03 to 0.14, a locked brake eased off to just below the lock (0.25) 0.07 to 0.34, a stamp
 * and hold 0.02 to 0.03; a light pedal (0.24 or less), or a brake eased off to 0.2 and held there,
 * reads 0.56 to 1. So a late threshold or eased-off stop that clips the cones keeps its total, and
 * still outranks a stamp and hold (W12), while a light pedal into the cones stays under every
 * completed locked stop.
 */
export const ABS_OFF_CAP_LIGHT_BRAKING_ABOVE = 0.5;

/**
 * Drill 3's scoring options for `scoreRun` (src/coach/score.ts): the default weights (W12), the
 * two technique checks weighted equally, the threshold and pedal-cycle calibration, and the cap
 * on a failed run that braked lightly or not at all. No reference stopping distance: on packed snow a locked stop is about as short
 * as a threshold stop, and the drill teaches steering control, not distance.
 */
export const ABS_OFF_SCORE_OPTIONS: Readonly<ScoreOptions> = Object.freeze({
  failedTotalCap: ABS_OFF_FAILED_TOTAL_CAP,
  failedTotalCapLightBrakingAbove: ABS_OFF_CAP_LIGHT_BRAKING_ABOVE,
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
  return {
    ...scenario,
    id: ABS_OFF_DRILL_ID,
    kind: 'drill',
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
      referenceTraceId: null,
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
