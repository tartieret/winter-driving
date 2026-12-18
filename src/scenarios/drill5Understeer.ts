/**
 * Drill 5, too fast into a curve (issue #41; concept, drill 5; docs/spec.md, sections 6, 8.2 and
 * 8.4): the car comes down the training area's lane-change lane on packed snow at 72 km/h, all
 * aids on and fixed, toward the first 100 m radius curve (a left-hander). The arc needs 0.41 g at
 * that speed, above what packed snow gives (V6: 0.30 to 0.40 g, 62 to 71 km/h on 100 m), so a
 * driver who keeps the speed into the curve has the front tires slide wide (V7: the front axle
 * saturates first). The technique (Manitoba Public Insurance, skid control; ICBC Learn to Drive
 * Smart p. 123; concept, drill 5): take your foot off the accelerator or the brake, look and steer
 * in the direction you would like to go, and do not add more steering. Next time, slow down
 * before the curve.
 *
 * Product Rule 1: the drill is data. The skid comes from the entry speed alone: the start state
 * (speed, place, aids) is set once before the first step, and the road, its surface and its
 * curvature are the training area's (R31). Nothing here changes the car, its grip or its inputs.
 *
 * The run ends (owner-review R42):
 * - **failed** on a collision (the cones on the inside of the arc) or when any wheel reaches the
 *   snowbank (its centre past the paved edge by `UNDERSTEER_CALIBRATION.bankMargin`): the rigid
 *   bank would push a car that runs wide back onto the road (issue #133), so a run that reaches it
 *   has not held the curve;
 * - **completed** when the car crosses the finish line 20 m past the end of the curve, heading
 *   along the road (within `UNDERSTEER_CALIBRATION.finishHeadingTolerance`: a car that spun and
 *   slides over the line tail first does not complete it, R29);
 * - **failed** at the time limit.
 *
 * Scoring (R42): the two checks drill 5 teaches, `easeOffInSkid` and `noAddedLockInUndersteer`
 * (adding lock is the classic mistake the drill is about, so it weighs double); prevention: no
 * faster than the start speed on the approach, up to the curve.
 */

import type { ScoreOptions } from '../coach/score';
import { degreesToRadians } from '../physics/units';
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

/** Scenario id of drill 5 (the planned id, src/app/drills.ts, R28). */
export const UNDERSTEER_ID = 'drill-5-understeer';

/** Id of the line where the first curve's arc begins (the training area's). */
export const UNDERSTEER_ENTRY_MARKER = 'curve-entry';

/** Id of the drill's finish line, past the end of the first curve. */
export const UNDERSTEER_FINISH_MARKER = 'curve-done';

/** Calibration of drill 5 (owner-review R42). SI units. */
export const UNDERSTEER_CALIBRATION = {
  /** Distance from the end of the first curve to the finish line, m (clear of the width blend). */
  finishPastCurve: 20,
  /**
   * Largest angle between the car's heading and the road's direction at the finish line for the
   * crossing to complete the run, rad: a car that understeers wide points within a few degrees
   * of the road; one that spun does not.
   */
  finishHeadingTolerance: degreesToRadians(45),
  /**
   * How far past the paved edge a wheel centre may go before the run fails, m: where the
   * snowbank starts to rise (`SNOWBANK_PROFILE.riseStart`).
   */
  bankMargin: SNOWBANK_PROFILE.riseStart,
  /** Time limit of a run, s: the drill takes about 20 s from the start to the finish line. */
  timeLimit: 40,
  /** Weight of `noAddedLockInUndersteer` against 1 for `easeOffInSkid`. */
  noAddedLockWeight: 2,
} as const;

function findMarker(scenario: Readonly<Scenario>, id: string): Marker {
  const m = scenario.markers.find((x) => x.id === id);
  if (m === undefined) throw new Error(`training area has no marker "${id}"`);
  return m;
}

/** The drill 5 scenario: the training area with drill 5's start, finish, run rules and scoring. */
export function understeerScenario(): Scenario {
  const c = UNDERSTEER_CALIBRATION;
  const area = trainingAreaScenario(TRAINING_STARTS.drill5);
  const entry = findMarker(area, UNDERSTEER_ENTRY_MARKER);
  const half = TRAINING_WIDTHS.hill / 2;
  // The drill's short prompt (STRINGS.coach.drills.understeer.cue) where the arc begins.
  const markers = area.markers.map((m) =>
    m.id === UNDERSTEER_ENTRY_MARKER ? { ...m, prompt: 'understeer' } : m,
  );
  markers.push({
    id: UNDERSTEER_FINISH_MARKER,
    road: TRAINING_ROAD,
    station: TRAINING_STATIONS.curve1End + c.finishPastCurve,
    offsetMin: -half,
    offsetMax: half,
    visible: false,
    prompt: null,
  });
  const start = area.start;
  return {
    ...area,
    id: UNDERSTEER_ID,
    kind: 'drill',
    markers,
    run: {
      timeLimit: c.timeLimit,
      endConditions: [
        { kind: 'collision', outcome: 'failed' },
        { kind: 'leftRoad', outcome: 'failed', wheels: 'any', edgeMargin: c.bankMargin },
        {
          kind: 'crossedLine',
          marker: UNDERSTEER_FINISH_MARKER,
          outcome: 'completed',
          headingTolerance: c.finishHeadingTolerance,
        },
      ],
    },
    scoring: {
      // Prevention: no faster than the start speed on the approach, up to the arc.
      safeSpeed: start.speed,
      safeSpeedZone: {
        road: TRAINING_ROAD,
        stationStart: start.station,
        stationEnd: entry.station,
      },
      techniqueChecks: ['easeOffInSkid', 'noAddedLockInUndersteer'],
      referenceTraceId: null,
    },
  };
}

/** The drill's scoring options (`scoreRun`, src/coach/score.ts). */
export function understeerScoreOptions(): ScoreOptions {
  return {
    techniqueWeights: { noAddedLockInUndersteer: UNDERSTEER_CALIBRATION.noAddedLockWeight },
  };
}

/** Drill 5 as the drill registry lists it (`DRILL_SOURCES`, ./drills.ts). */
export function understeerDrillSource(): DrillSource {
  return {
    scenario: understeerScenario(),
    titleKey: 'understeer',
    scoreOptions: understeerScoreOptions(),
  };
}
