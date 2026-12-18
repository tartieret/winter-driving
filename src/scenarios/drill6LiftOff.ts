/**
 * Drill 6, lift-off in a curve, oversteer (issue #42; concept, drill 6; docs/spec.md, sections 6,
 * 8.2, 8.4 and 11, V8): the car arrives at the training area's first 100 m curve on packed snow,
 * near the limit of its grip, stability control (ESC) off and fixed. Partway round, a cue asks the
 * driver to brake; braking in the curve moves weight onto the front wheels and asks the rear tires
 * for braking grip they no longer have to spare, and the rear of the car slides. A second cue, a
 * little later, gives the technique (ICBC Learn to Drive Smart p. 117): ease off the accelerator,
 * do not brake, look and steer smoothly in the direction you want to go.
 *
 * Product Rule 1 and W18: the drill is data. With the sourced snow tire a gentle lift alone does
 * not step the tail out (W18, spec 11 V8), so the drill gets its rear skid from its set-up: the
 * entry speed (near the curve's limit on packed snow, V6) and the brake cue. Nothing here changes
 * the car, its grip or its inputs during the run; the cues are text at a line, as drill 2's is.
 * The braked response is not monotonic in the pedal (issue #111), so the validation test
 * (tests/validation/liftOffDrill.test.ts) checks that the coach finds a rear skid across a range
 * of pedal levels, brake ramps and brake points, not at one value.
 *
 * The two cues come one after the other, never together (owner-review R34 review): "brake now"
 * at `LIFT_OFF_BRAKE_MARKER`, then the drill's cue ("Ease off. Do not brake. ...") at
 * `LIFT_OFF_RECOVER_MARKER`, about when a driver who braked at the first cue feels the tail go.
 *
 * The run ends (owner-review R43):
 * - **completed** when the car crosses the end of the curve's arc (`curve-exit`);
 * - **failed** on a collision, as soon as one wheel reaches the snowbank (its centre past the paved
 *   edge by `LIFT_OFF_CALIBRATION.bankMargin`), when the car stops (a spin, or a car braked to a
 *   stop in the curve), or at the time limit. The rigid bank pushes a car that runs wide back onto
 *   the road (issue #133), so a driver who kept the speed up and leant on the bank would otherwise
 *   complete the curve on the bank instead of the tires.
 *
 * Spin risk (R29): a line crossed tail first counts. The exit line is about 220 m past the brake
 * cue, much further than a car that spins on packed snow slides before it stops, and the run fails
 * as soon as the car stops, so a spun car cannot complete the drill by sliding over the line.
 *
 * Scoring (R43): the three checks of the rear-wheel skid technique (`easeOffInSkid`,
 * `brakeReleasedInRearSkid`, `steerTowardIntendedPath`), with the brake check counting double:
 * "do not brake" is the step the cue asks the driver to unlearn. Prevention: no faster than the
 * start speed from the start to the brake cue.
 */

import type { ScoreOptions } from '../coach/score';
import { kmhToMetresPerSecond } from '../physics/units';
import type { DrillSource } from './drills';
import { SNOWBANK_PROFILE } from './terrain';
import {
  TRAINING_ROAD,
  TRAINING_STARTS,
  TRAINING_STATIONS,
  TRAINING_WIDTHS,
  trainingAreaScenario,
} from './trainingArea';
import type { Marker, Scenario } from './types';

/** Scenario id of drill 6 (the planned id, src/app/drills.ts, R28). */
export const LIFT_OFF_ID = 'drill-6-lift-off';

/** Id of the line of the "brake now" cue, partway round the curve's arc. */
export const LIFT_OFF_BRAKE_MARKER = 'lift-off-brake';

/** Id of the line of the drill's cue ("Ease off. Do not brake. ..."), after the brake cue. */
export const LIFT_OFF_RECOVER_MARKER = 'lift-off-recover';

/** Id of the line at the end of the curve's arc: crossing it completes the run. */
export const LIFT_OFF_EXIT_MARKER = 'curve-exit';

/**
 * Prompt keys of the two cues (`Marker.prompt`; text by `markerPromptText`,
 * src/coach/feedback.ts): the brake cue (`STRINGS.coach.drills.liftOff.brakeCue`), then the
 * drill's cue (`STRINGS.coach.drills.liftOff.cue`).
 */
export const LIFT_OFF_PROMPTS = { brake: 'liftOff-brakeCue', recover: 'liftOff' } as const;

/** Calibration of drill 6 (owner-review R43). SI units unless the name says otherwise. */
export const LIFT_OFF_CALIBRATION = {
  /**
   * Start speed, km/h: about 0.30 g on the 100 m arc, the lower bound of V6's limit on packed
   * snow (0.30 to 0.40 g). Near the limit, braking in the curve makes the rear slide over a
   * range of pedal levels; at R31's 55 km/h (about 0.24 g) it does at some levels only, and a
   * little faster (64 km/h) braking saturates the front first (tests/validation/liftOffDrill.test.ts).
   */
  startSpeedKmh: 62,
  /** Distance from the start of the arc to the brake cue, m: the car has settled on the arc. */
  brakeIntoArc: 60,
  /**
   * Distance from the brake cue to the drill's cue, m: about 1.5 s at the start speed, a
   * driver's reaction to the brake cue plus the half second the tail takes to go.
   */
  recoverAfterBrake: 25,
  /**
   * How far past the paved edge a wheel centre may go before the run fails, m: where the
   * snowbank starts to rise (`SNOWBANK_PROFILE.riseStart`), as in drill 5 (R42).
   */
  bankMargin: SNOWBANK_PROFILE.riseStart,
  /** Time limit of a run, s: the curve takes about 25 s at the start speed. */
  timeLimit: 60,
  /** Under this speed the car has stopped, m/s. */
  stoppedSpeed: 0.5,
  /** How long the car must stay under `stoppedSpeed` for the run to fail, s. */
  stoppedHold: 1,
  /** Weight of `brakeReleasedInRearSkid` against 1 for the other two checks. */
  brakeReleasedWeight: 2,
} as const;

function cueMarker(id: string, station: number, prompt: string): Marker {
  const half = TRAINING_WIDTHS.curve / 2;
  return {
    id,
    road: TRAINING_ROAD,
    station,
    offsetMin: -half,
    offsetMax: half,
    visible: false,
    prompt,
  };
}

/** The drill 6 scenario: the training area with drill 6's start, cues, run rules and scoring. */
export function liftOffScenario(): Scenario {
  const c = LIFT_OFF_CALIBRATION;
  const scenario = trainingAreaScenario({
    ...TRAINING_STARTS.drill6,
    speed: kmhToMetresPerSecond(c.startSpeedKmh),
  });
  if (!scenario.markers.some((m) => m.id === LIFT_OFF_EXIT_MARKER)) {
    throw new Error(`training area has no marker "${LIFT_OFF_EXIT_MARKER}"`);
  }
  const brakeStation = TRAINING_STATIONS.curve1ArcStart + c.brakeIntoArc;
  scenario.markers = [
    ...scenario.markers,
    cueMarker(LIFT_OFF_BRAKE_MARKER, brakeStation, LIFT_OFF_PROMPTS.brake),
    cueMarker(
      LIFT_OFF_RECOVER_MARKER,
      brakeStation + c.recoverAfterBrake,
      LIFT_OFF_PROMPTS.recover,
    ),
  ];
  const start = scenario.start;
  return {
    ...scenario,
    id: LIFT_OFF_ID,
    kind: 'drill',
    run: {
      timeLimit: c.timeLimit,
      endConditions: [
        { kind: 'collision', outcome: 'failed' },
        { kind: 'leftRoad', outcome: 'failed', wheels: 'any', edgeMargin: c.bankMargin },
        {
          kind: 'stopped',
          speedThreshold: c.stoppedSpeed,
          holdTime: c.stoppedHold,
          outcome: 'failed',
        },
        { kind: 'crossedLine', marker: LIFT_OFF_EXIT_MARKER, outcome: 'completed' },
      ],
    },
    scoring: {
      // Prevention: no faster than the start speed on the way to the brake cue.
      safeSpeed: start.speed,
      safeSpeedZone: { road: TRAINING_ROAD, stationStart: start.station, stationEnd: brakeStation },
      techniqueChecks: ['easeOffInSkid', 'brakeReleasedInRearSkid', 'steerTowardIntendedPath'],
      referenceTraceId: null,
    },
  };
}

/** The drill's scoring options (`scoreRun`, src/coach/score.ts): the brake check counts double. */
export function liftOffScoreOptions(): ScoreOptions {
  return {
    techniqueWeights: { brakeReleasedInRearSkid: LIFT_OFF_CALIBRATION.brakeReleasedWeight },
  };
}

/** Drill 6 as the drill registry lists it (`DRILL_SOURCES`, ./drills.ts). */
export function liftOffDrillSource(): DrillSource {
  return { scenario: liftOffScenario(), titleKey: 'liftOff', scoreOptions: liftOffScoreOptions() };
}
