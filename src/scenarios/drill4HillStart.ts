/**
 * Drill 4, gentle start on a hill (issue #40; concept, drill 4; docs/spec.md, sections 6, 8.4 and
 * 11, V10): the car stands in the right lane halfway up the training area's 8 % climb, on packed
 * snow, and pulls away to the top. The technique (ICBC Learn to Drive Smart p. 122: "Accelerate
 * gently. Sudden starts can send a vehicle into a skid or cause the wheels to spin."): a gentle
 * pedal keeps the front wheels near their peak grip; a heavy one spins them, and a spinning front
 * tire spends its grip on drive and has little left to steer with (W17, spec 11 V10). Traction
 * control (TCS) is on at the start and the driver may switch it off and on, to feel the spin
 * without it and see the TCS light with it.
 *
 * Product Rule 1: the drill is data. It sets the place (the area's 8 % grade, R31), the surface
 * (packed snow), the start state (at rest, first gear, aids on) and the run rules. The wheels spin
 * because the driver asks the tires for more than the snow gives; nothing here changes the car, its
 * grip or its inputs during the run.
 *
 * W17 (owner-review R26): the model climbs a little faster with the wheels spinning (a tire past
 * its peak on packed snow still pulls about as hard, and snow polishing is not modelled), so the
 * drill must not reward the time or the distance of the climb, nor teach that flooring it climbs
 * slower. Hence (owner-review R41):
 * - the run **completes** on reaching the top of the climb, whatever the time it took (the time
 *   limit only ends a run that never gets there, a car that rolls back or stays put);
 * - **prevention** does not judge the climb: its safe speed is above what any start from rest
 *   reaches in the 50 m to the top, so it neither rewards a slow climb nor penalises a fast one;
 * - the one technique check is `gentleThrottle`: the share of the time on the throttle with no
 *   front wheel spinning and TCS not acting (TCS acting means the pedal asked for more than the
 *   tires had; issue #115, item 2).
 *
 * The run ends (R41):
 * - **completed** when the car crosses the top of the climb (`climb-top`). A car cannot cross it
 *   tail first from below (no reverse in the MVP), so no heading check is needed (R29);
 * - **failed** on a collision, when every wheel leaves the road, or at the time limit.
 */

import { kmhToMetresPerSecond } from '../physics/units';
import type { DrillSource } from './drills';
import { TRAINING_ROAD, TRAINING_STARTS, trainingAreaScenario } from './trainingArea';
import type { Marker, Scenario } from './types';

/** Scenario id of drill 4 (the planned id, src/app/drills.ts, R28). */
export const HILL_START_ID = 'drill-4-hill-start';

/** Id of the line at the top of the climb: crossing it completes the run. */
export const HILL_START_TOP_MARKER = 'climb-top';

/** Id of the line at the foot of the climb, where the safe-speed zone starts. */
export const HILL_START_FOOT_MARKER = 'climb-foot';

/** Calibration of drill 4 (owner-review R41). SI units unless the name says otherwise. */
export const HILL_START_CALIBRATION = {
  /**
   * Time limit of a run, s. A gentle start (throttle 0.3) reaches the top in about 12 s; the
   * limit leaves room for a slower, gentler one and for a second try after a stop, and only ends
   * a run that never gets there. It is not a target: the score never reads the time.
   */
  timeLimit: 60,
  /**
   * Safe speed over the climb, km/h: above what any start from rest reaches in the 50 m to the
   * top (about 39 km/h at full throttle with TCS off), or rolling back the 50 m to the foot, so
   * prevention gives every run its full marks and does not reward a slower climb (W17).
   */
  safeSpeedKmh: 50,
} as const;

function topMarker(scenario: Readonly<Scenario>): Marker {
  const m = scenario.markers.find((x) => x.id === HILL_START_TOP_MARKER);
  if (m === undefined) throw new Error(`training area has no marker "${HILL_START_TOP_MARKER}"`);
  return m;
}

/** The drill 4 scenario: the training area with drill 4's start, run rules and scoring hooks. */
export function hillStartScenario(): Scenario {
  const c = HILL_START_CALIBRATION;
  const scenario = trainingAreaScenario(TRAINING_STARTS.drill4);
  const top = topMarker(scenario);
  const foot = scenario.markers.find((m) => m.id === HILL_START_FOOT_MARKER);
  if (foot === undefined)
    throw new Error(`training area has no marker "${HILL_START_FOOT_MARKER}"`);
  return {
    ...scenario,
    id: HILL_START_ID,
    kind: 'drill',
    run: {
      timeLimit: c.timeLimit,
      endConditions: [
        { kind: 'collision', outcome: 'failed' },
        { kind: 'leftRoad', outcome: 'failed' },
        { kind: 'crossedLine', marker: HILL_START_TOP_MARKER, outcome: 'completed' },
      ],
    },
    scoring: {
      safeSpeed: kmhToMetresPerSecond(c.safeSpeedKmh),
      // The whole climb, from its foot: a car that rolls back from the start is still in it.
      safeSpeedZone: { road: TRAINING_ROAD, stationStart: foot.station, stationEnd: top.station },
      techniqueChecks: ['gentleThrottle'],
      referenceTraceId: null,
    },
  };
}

/** Drill 4 as the drill registry lists it (`DRILL_SOURCES`, ./drills.ts). */
export function hillStartDrillSource(): DrillSource {
  // The defaults of the scoring (`ScoreOptions`): one check, W12's weights, no stopping distance.
  return { scenario: hillStartScenario(), titleKey: 'hillStart' };
}
