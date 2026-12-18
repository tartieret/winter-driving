/**
 * Drill 2, ABS emergency stop (issue #38; concept, drill 2; docs/spec.md, sections 6, 8.2 and
 * 8.4): the car runs at 50 km/h in the right lane of the training area's lane-change lane, ABS on
 * and fixed. At the painted braking line a row of cones closes the right lane 35 m ahead, about
 * the stop V2 gives from 50 km/h on packed snow (27 to 33 m), so braking alone barely stops short.
 * The technique (ICBC Learn to Drive Smart p. 116; Canada Safety Council): press down hard and
 * hold it down until the car stops, do not pump, and steer around the cones, since ABS keeps the
 * steering.
 *
 * Product Rule 1: the drill is data. The obstacle "appears" through geometry and timing only: the
 * cones are static objects of the training area (`trainingArea.ts`, R31), the braking line is the
 * moment they are 35 m ahead, and the start state (speed, place, aids) is set once before the
 * first step. Nothing here changes the car, its grip or its inputs during the run.
 *
 * The run ends (owner-review R39):
 * - **failed** on a collision (a cone, R29) or when every wheel leaves the road;
 * - **completed** once the car has stopped (under 0.5 m/s for 0.5 s), short of the cones or beside
 *   them in the left lane;
 * - **failed** if the car passes the lane's "clear" line 45 m past the cones without stopping
 *   (it steered around but never stopped), or at the 30 s time limit.
 *
 * A stop needs no heading check (R29): the drill completes on "stopped", never on a line, and a
 * line it can cross only fails it.
 *
 * Known limit (R39): the format has no "stopped after a line" condition, and the cones are in
 * view from the start, so a driver who brakes at once stops before the braking line and completes
 * the run; the steering check then scores nothing. A precondition on the stop (or an obstacle that
 * shows at the line) needs a change to the scenario format.
 *
 * Scoring (R39): the three checks drill 2 teaches, `noAbsPumping` weighted double (issue #115,
 * item 5); `steerAroundObstacle` judged on the approach to the cones only, from the start to just past
 * them (`obstacleZone`, issue #115, item 3); a reference stopping distance of 33 m, V2's upper bound from 50 km/h, scaled to the speed at which braking began
 * (by its square), for the outcome.
 */

import type { ScoreOptions } from '../coach/score';
import { kmhToMetresPerSecond } from '../physics/units';
import type { DrillSource } from './drills';
import {
  LANE_OBSTACLE_DISTANCE,
  TRAINING_ROAD,
  TRAINING_STARTS,
  trainingAreaScenario,
} from './trainingArea';
import type { Marker, Scenario } from './types';

/** Scenario id of drill 2 (the planned id, src/app/drills.ts, R28). */
export const ABS_STOP_ID = 'drill-2-abs-stop';

/** Id of the braking line: where the cones are `LANE_OBSTACLE_DISTANCE` ahead. */
export const ABS_STOP_BRAKE_MARKER = 'lane-brake';

/** Id of the line past the cones: crossing it without having stopped fails the run. */
export const ABS_STOP_CLEAR_MARKER = 'lane-clear';

/** Calibration of drill 2 (owner-review R39). SI units. */
export const ABS_STOP_CALIBRATION = {
  /**
   * Distance from the start to the braking line, m, at the area's drill 2 start speed (50 km/h):
   * about 2 s to settle in the lane before the line.
   */
  startDistance: 30,
  /** Time limit of a run, s: the stop takes about 6 s from the start. */
  timeLimit: 30,
  /** Under this speed the car has stopped, m/s (the scoring's `stopSpeed`). */
  stoppedSpeed: 0.5,
  /** How long the car must stay under `stoppedSpeed`, s. */
  stoppedHold: 0.5,
  /**
   * Reference stopping distance, m, from the stop's brake application: V2's upper bound (packed
   * snow, ABS, 50 to 0 km/h in 27 to 33 m; Auto Bild 2024 winter tire test), for a stop from
   * `stoppingReferenceSpeedKmh`. The scoring scales it with the square of the speed at which
   * braking began (the car coasts to the line, so it brakes from about 46 km/h).
   */
  stoppingDistanceReference: 33,
  /** Speed of V2's stop, km/h. */
  stoppingReferenceSpeedKmh: 50,
  /** Weight of `noAbsPumping` against 1 for the other two checks (issue #115, item 5). */
  noAbsPumpingWeight: 2,
  /**
   * How far past the cones the obstacle zone reaches, m: the zone is judged at the centre of
   * gravity, and a car clipping the last cone with its side or rear has its centre up to about
   * half its length (4.8 m) past them.
   */
  obstacleZonePastCones: 4,
} as const;

function brakeMarker(scenario: Readonly<Scenario>): Marker {
  const m = scenario.markers.find((x) => x.id === ABS_STOP_BRAKE_MARKER);
  if (m === undefined) throw new Error(`training area has no marker "${ABS_STOP_BRAKE_MARKER}"`);
  return m;
}

/** The drill 2 scenario: the training area with drill 2's start, run rules and scoring hooks. */
export function absStopScenario(): Scenario {
  const c = ABS_STOP_CALIBRATION;
  const area = trainingAreaScenario(TRAINING_STARTS.drill2);
  const brake = brakeMarker(area);
  // Closer to the braking line than the area's drill 2 start (70 m): coasting that far in gear
  // costs about 9 km/h, and the stop would no longer need the steering (R39).
  const scenario = trainingAreaScenario({
    ...TRAINING_STARTS.drill2,
    station: brake.station - c.startDistance,
  });
  // The drill's short prompt (STRINGS.coach.drills.absStop.cue) at the braking line.
  scenario.markers = scenario.markers.map((m) =>
    m.id === ABS_STOP_BRAKE_MARKER ? { ...m, prompt: 'absStop' } : m,
  );
  const start = scenario.start;
  return {
    ...scenario,
    id: ABS_STOP_ID,
    kind: 'drill',
    run: {
      timeLimit: c.timeLimit,
      endConditions: [
        { kind: 'collision', outcome: 'failed' },
        { kind: 'leftRoad', outcome: 'failed' },
        {
          kind: 'stopped',
          speedThreshold: c.stoppedSpeed,
          holdTime: c.stoppedHold,
          outcome: 'completed',
        },
        { kind: 'crossedLine', marker: ABS_STOP_CLEAR_MARKER, outcome: 'failed' },
      ],
    },
    scoring: {
      // Prevention: no faster than the start speed on the way to the braking line.
      safeSpeed: start.speed,
      safeSpeedZone: {
        road: TRAINING_ROAD,
        stationStart: start.station,
        stationEnd: brake.station,
      },
      techniqueChecks: ['pressAndHoldWithAbs', 'noAbsPumping', 'steerAroundObstacle'],
      referenceTraceId: null,
    },
  };
}

/**
 * The drill's scoring options (`scoreRun`, src/coach/score.ts): check weights, the reference
 * stopping distance and the obstacle zone: the approach, from the start to just past the cones,
 * so steering well past them does not count, while a cone clipped by the car's side or rear
 * still does. A driver who sees the cones and steers around them before the braking line is
 * steering around them too.
 */
export function absStopScoreOptions(scenario: Readonly<Scenario>): ScoreOptions {
  const brake = brakeMarker(scenario);
  const c = ABS_STOP_CALIBRATION;
  return {
    techniqueWeights: { noAbsPumping: c.noAbsPumpingWeight },
    stoppingDistanceReference: c.stoppingDistanceReference,
    stoppingDistanceReferenceSpeed: kmhToMetresPerSecond(c.stoppingReferenceSpeedKmh),
    obstacleZone: {
      road: brake.road,
      stationStart: scenario.start.station,
      stationEnd: brake.station + LANE_OBSTACLE_DISTANCE + c.obstacleZonePastCones,
    },
  };
}

/** Drill 2 as the drill registry lists it (`DRILL_SOURCES`, ./drills.ts). */
export function absStopDrillSource(): DrillSource {
  const scenario = absStopScenario();
  return { scenario, titleKey: 'absStop', scoreOptions: absStopScoreOptions(scenario) };
}
