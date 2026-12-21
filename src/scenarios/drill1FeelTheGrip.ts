/**
 * Drill 1, feel the grip (concept, drill 1; issue #37; owner-review R38): the same stop from the
 * same speed, first on the dry strip of the training area, then on the packed snow beside it, so
 * the driver sees the snow stop take two to three times the distance (spec 11, V3).
 *
 * The drill is two parts of one scenario (`DrillSource.parts`, ./drills.ts): the car starts at
 * 50 km/h, 60 m before the stop line of its lane, aids on and fixed (`TRAINING_STARTS.drill1Dry`
 * and `drill1Snow`). The driver keeps the speed and brakes at the line; a part completes when the
 * car has stopped. Each part is scored as its own run (spec 8.4), with the validation upper bound
 * of its surface as the reference stopping distance, and the drill's score is the mean of the two.
 *
 * Product Rule 1: the drill sets the speed, the surface and the lines. Nothing here acts on the
 * car; the stopping distances are the tire model's.
 */

import { kmhToMetresPerSecond } from '../physics/units';
import type { DrillSource } from './drills';
import { TRAINING_ROAD, TRAINING_STARTS, trainingAreaScenario } from './trainingArea';
import type { Scenario } from './types';

/** Scenario id of drill 1 (owner-review R28, `PLANNED_DRILLS`). */
export const FEEL_THE_GRIP_ID = 'drill-1-feel-the-grip';

/** Speed the drill starts at and the driver keeps to the line, km/h (V3: 50 km/h). */
export const FEEL_THE_GRIP_SPEED_KMH = 50;

/**
 * Reference stopping distances from 50 km/h, m: the upper bound of each surface's validation
 * target (spec 11). Dry: V1 (42 to 48 m from 100 km/h; Auto Bild 2024), scaled to 50 km/h by the
 * square of the speed (constant deceleration), so 12 m. Packed snow: V2, 33 m (same test).
 * A stop within the reference earns the stopping part of the outcome in full (src/coach/score.ts).
 */
export const FEEL_THE_GRIP_REFERENCE_STOP = {
  dry: 48 * (FEEL_THE_GRIP_SPEED_KMH / 100) ** 2,
  snow: 33,
} as const;

/** Ids of the stop lines where the driver brakes: the dry part's, then the snow part's. */
export const FEEL_THE_GRIP_STOP_MARKERS: readonly string[] = ['pad-brake-dry', 'pad-brake-snow'];

/** Time limit of each part, s: the run-up (about 4.3 s), the stop and the wait, with room. */
const TIME_LIMIT = 30;

/** Drill 1's scenario: the training area with the dry part's start, run rules and scoring. */
export function feelTheGripScenario(): Scenario {
  const scenario = trainingAreaScenario(TRAINING_STARTS.drill1Dry);
  const start = TRAINING_STARTS.drill1Dry;
  const line = scenario.markers.find((m) => m.id === 'pad-brake-dry');
  if (line === undefined) throw new Error('the training area has no drill 1 stop line');
  // The drill's cue (STRINGS.coach.drills.feelTheGrip.cue, "Brake now") at both stop lines: the
  // dry part's and, beside it, the snow part's (issue #163).
  const markers = scenario.markers.map((m) =>
    FEEL_THE_GRIP_STOP_MARKERS.includes(m.id) ? { ...m, prompt: 'feelTheGrip' } : m,
  );
  return {
    ...scenario,
    id: FEEL_THE_GRIP_ID,
    kind: 'drill',
    markers,
    run: {
      timeLimit: TIME_LIMIT,
      endConditions: [
        // The car stopped (from the run's speed: it starts moving, so this cannot end it at once).
        { kind: 'stopped', speedThreshold: 0.2, holdTime: 1, outcome: 'completed' },
        // A car that never brakes runs off the end of the pad's lanes.
        { kind: 'leftRoad', outcome: 'failed' },
        { kind: 'collision', outcome: 'failed' },
      ],
    },
    scoring: {
      // Keep the drill's speed to the line: the comparison is from the same speed (V3).
      safeSpeed: kmhToMetresPerSecond(FEEL_THE_GRIP_SPEED_KMH),
      safeSpeedZone: { road: TRAINING_ROAD, stationStart: start.station, stationEnd: line.station },
      // R2: drill 1 scores progressive braking. Gentle throttle (R2 lists it for drill 1 too) is
      // left out: the car starts at speed, so a driver who never touches the throttle would score
      // 0 on it (an action check), and TCS hides a floored pedal (issue #115, item 2).
      techniqueChecks: ['progressiveBraking'],
    },
  };
}

/** Drill 1 as the registry lists it: the dry part, then the snow part. */
export const FEEL_THE_GRIP: DrillSource = {
  scenario: feelTheGripScenario(),
  titleKey: 'feelTheGrip',
  parts: [
    {
      id: 'dry',
      start: TRAINING_STARTS.drill1Dry,
      stoppingDistanceReference: FEEL_THE_GRIP_REFERENCE_STOP.dry,
      stopLine: 'pad-brake-dry',
    },
    {
      id: 'snow',
      start: TRAINING_STARTS.drill1Snow,
      stoppingDistanceReference: FEEL_THE_GRIP_REFERENCE_STOP.snow,
      stopLine: 'pad-brake-snow',
    },
  ],
  scoreOptions: {
    calibration: {
      // A wheel is locked when it turns at a tenth of the road speed or less (slip ratio -0.9 or
      // below), as the braking validation reads a locked wheel (tests/validation/braking.test.ts).
      // The default (-0.5) reads ABS at work as a lock at low speed on snow: ABS lets the slip
      // ratio reach about -0.7 between 3 and 5 m/s (its reference speed runs low on snow), so a
      // correct ABS stop lost up to a quarter of the check. Drill 1 runs with ABS on, so a lock
      // here means a wheel that really stopped turning. Issue #127 (ABS slip on snow) is where the
      // lock threshold becomes shared again, once ABS holds the slip near the peak.
      wheelLockSlip: 0.9,
    },
  },
};
