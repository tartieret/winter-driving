/**
 * Drill 7, overcorrection (issue #43; concept, drill 7; docs/spec.md, sections 6, 8.2 and 8.4):
 * the car runs at 70 km/h in the right lane of the training area's lane-change lane, on packed
 * snow, with stability control (ESC) off and fixed (ABS and TCS on). The row of cones that closes
 * the right lane (R31) makes the driver change lanes. The technique (Manitoba Public Insurance,
 * skid control; ICBC Learn to Drive Smart p. 117): when the rear slides, look and steer where you
 * want to go; as the car straightens out, straighten the front wheels to prevent a skid in the
 * opposite direction, and repeat until control returns.
 *
 * Product Rule 1 and W18: the drill is data. It sets the place (the lane-change lane and its
 * cones), the surface (packed snow), the speed and the aid switches; nothing acts on the car, its
 * grip or its inputs during the run. A gentle lift does not step the tail out on packed snow with
 * the sourced snow tire (W18), so the drill does not rely on one: at 70 km/h a lane change brisk
 * enough to clear the cones makes the rear slide (the car turns in faster than its tires can
 * follow), and a counter-steer held after the car has straightened swings the tail to the other
 * side (a fishtail), as the physics gives it. tests/validation/overcorrectionDrill.test.ts checks
 * both over a range of lane changes and counter-steers. A driver who slows down first, or changes
 * lanes gently, may not skid at all: the score gives a run without a skid its full skid marks
 * (R30), as the official technique puts prevention first.
 *
 * The run ends (owner-review R44):
 * - **failed** on a collision (a cone, R29) or when any wheel reaches the snowbank (its centre
 *   past the paved edge by `OVERCORRECTION_CALIBRATION.bankMargin`): the rigid bank would push a
 *   car that runs wide back onto the road (issue #133), so a run that reaches it has not held the
 *   lane;
 * - **completed** when the car crosses the drill's finish line, 100 m past the cones, heading
 *   along the road (within `OVERCORRECTION_CALIBRATION.finishHeadingTolerance`: a car that spun
 *   and slides over the line tail first does not complete it, R29): far enough for a second skid
 *   after the lane change to start and end before the run does;
 * - **failed** at the 30 s time limit.
 *
 * Scoring (R44): the three rear-skid checks of drills 6 and 7, `straightenAsCarRecovers`
 * weighted double (the drill is scored on the second skid); the overcorrection component weighs
 * 20 instead of W12's 10, taken from prevention (25 to 15), which judges little here since the
 * drill sets the speed.
 */

import type { ScoreOptions } from '../coach/score';
import { degreesToRadians } from '../physics/units';
import type { DrillSource } from './drills';
import {
  LANE_OBSTACLE_DISTANCE,
  TRAINING_ROAD,
  TRAINING_STARTS,
  TRAINING_WIDTHS,
  trainingAreaScenario,
} from './trainingArea';
import { SNOWBANK_PROFILE } from './terrain';
import type { Marker, Scenario } from './types';

/** Scenario id of drill 7 (the planned id, src/app/drills.ts, R28). */
export const OVERCORRECTION_ID = 'drill-7-overcorrection';

/** Id of the lane's painted line, 35 m before the cones: the drill's cue shows there. */
export const OVERCORRECTION_CUE_MARKER = 'lane-brake';

/** Id of the drill's finish line, `OVERCORRECTION_CALIBRATION.finishPastCones` past the cones. */
export const OVERCORRECTION_FINISH_MARKER = 'overcorrection-finish';

/** Calibration of drill 7 (owner-review R44). SI units unless the name says otherwise. */
export const OVERCORRECTION_CALIBRATION = {
  /**
   * Distance from the start to the cue line, m: about 2 s at 70 km/h to settle in the lane, and
   * 75 m in all to the cones, so a lane change can start well before them.
   */
  startDistance: 40,
  /**
   * Distance from the cones to the finish line, m (about 5 s at 70 km/h): a fishtail after the
   * lane change starts within about 1 s of it and settles within about 3 s.
   */
  finishPastCones: 100,
  /**
   * Largest angle between the car's heading and the road's direction for the finish crossing to
   * complete the run, rad: drill 5's value (R42). A car still catching a slide points within
   * about 20 degrees of the road; one that spun does not.
   */
  finishHeadingTolerance: degreesToRadians(45),
  /**
   * How far past the paved edge a wheel centre may go before the run fails, m: where the
   * snowbank starts to rise (`SNOWBANK_PROFILE.riseStart`), as in drill 5 (R42).
   */
  bankMargin: SNOWBANK_PROFILE.riseStart,
  /** Time limit of a run, s: the finish is about 9 s from the start at 70 km/h. */
  timeLimit: 30,
  /** Weight of `straightenAsCarRecovers` against 1 for the other two checks. */
  straightenWeight: 2,
} as const;

/**
 * The drill's component weights (owner-review R44): W12's, with 10 points moved from prevention
 * to overcorrection.
 */
export const OVERCORRECTION_WEIGHTS = {
  technique: 30,
  prevention: 15,
  reactionTime: 15,
  smoothness: 15,
  overcorrection: 20,
  outcome: 5,
} as const;

function marker(scenario: Readonly<Scenario>, id: string): Marker {
  const m = scenario.markers.find((x) => x.id === id);
  if (m === undefined) throw new Error(`training area has no marker "${id}"`);
  return m;
}

/** The drill 7 scenario: the training area with drill 7's start, run rules and scoring hooks. */
export function overcorrectionScenario(): Scenario {
  const c = OVERCORRECTION_CALIBRATION;
  const cue = marker(trainingAreaScenario(), OVERCORRECTION_CUE_MARKER);
  const scenario = trainingAreaScenario({
    ...TRAINING_STARTS.drill7,
    station: cue.station - c.startDistance,
  });
  const cones = cue.station + LANE_OBSTACLE_DISTANCE;
  // The drill's short prompt (STRINGS.coach.drills.overcorrection.cue) at the painted line, and a
  // painted finish line across both lanes.
  scenario.markers = [
    ...scenario.markers.map((m) =>
      m.id === OVERCORRECTION_CUE_MARKER ? { ...m, prompt: 'overcorrection' } : m,
    ),
    {
      id: OVERCORRECTION_FINISH_MARKER,
      road: TRAINING_ROAD,
      station: cones + c.finishPastCones,
      offsetMin: -TRAINING_WIDTHS.lane / 2,
      offsetMax: TRAINING_WIDTHS.lane / 2,
      visible: true,
      prompt: null,
    },
  ];
  const start = scenario.start;
  return {
    ...scenario,
    id: OVERCORRECTION_ID,
    kind: 'drill',
    run: {
      timeLimit: c.timeLimit,
      endConditions: [
        { kind: 'collision', outcome: 'failed' },
        { kind: 'leftRoad', outcome: 'failed', wheels: 'any', edgeMargin: c.bankMargin },
        {
          kind: 'crossedLine',
          marker: OVERCORRECTION_FINISH_MARKER,
          outcome: 'completed',
          headingTolerance: c.finishHeadingTolerance,
        },
      ],
    },
    scoring: {
      // Prevention: no faster than the start speed on the way to the cones.
      safeSpeed: start.speed,
      safeSpeedZone: { road: TRAINING_ROAD, stationStart: start.station, stationEnd: cones },
      techniqueChecks: ['easeOffInSkid', 'steerTowardIntendedPath', 'straightenAsCarRecovers'],
      referenceTraceId: null,
    },
  };
}

/** The drill's scoring options (`scoreRun`, src/coach/score.ts; owner-review R44). */
export function overcorrectionScoreOptions(): ScoreOptions {
  return {
    weights: { ...OVERCORRECTION_WEIGHTS },
    techniqueWeights: { straightenAsCarRecovers: OVERCORRECTION_CALIBRATION.straightenWeight },
  };
}

/** Drill 7 as the drill registry lists it (`DRILL_SOURCES`, ./drills.ts). */
export function overcorrectionDrillSource(): DrillSource {
  return {
    scenario: overcorrectionScenario(),
    titleKey: 'overcorrection',
    scoreOptions: overcorrectionScoreOptions(),
  };
}
