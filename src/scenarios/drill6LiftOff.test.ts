import { describe, expect, it } from 'vitest';
import { PLANNED_DRILLS } from '../app/drills';
import { drillPrompt, markerPromptText } from '../coach/feedback';
import { DRILL_FAILED_TOTAL_CAP } from '../coach/score';
import { COACH_MESSAGE_SOURCES } from '../coach/sources';
import { STRINGS } from '../ui/strings';
import {
  LIFT_OFF_BRAKE_MARKER,
  LIFT_OFF_CALIBRATION,
  LIFT_OFF_EXIT_MARKER,
  LIFT_OFF_ID,
  LIFT_OFF_PROMPTS,
  LIFT_OFF_RECOVER_MARKER,
  liftOffScenario,
  liftOffScoreOptions,
} from './drill6LiftOff';
import { DRILLS } from './drills';
import { buildRoadGeometry, sampleRoad } from './geometry';
import { SNOWBANK_PROFILE } from './terrain';
import {
  TRAINING_CURVE_RADIUS,
  TRAINING_STARTS,
  TRAINING_STATIONS,
  trainingAreaScenario,
} from './trainingArea';
import type { Marker } from './types';
import { validateScenario } from './validate';

const scenario = liftOffScenario();
const marker = (id: string) => scenario.markers.find((m) => m.id === id) as Marker;
const GRAVITY = 9.81;

describe('drill 6, lift-off in a curve: the scenario', () => {
  it('is a valid drill, registered under its planned id and title (R28)', () => {
    expect(validateScenario(scenario).ok).toBe(true);
    expect(scenario.kind).toBe('drill');
    expect(PLANNED_DRILLS[5]).toEqual({ id: LIFT_OFF_ID, titleKey: 'liftOff' });
    const entry = DRILLS.get(LIFT_OFF_ID);
    expect(entry?.titleKey).toBe('liftOff');
    expect(entry?.scenario).toEqual(scenario);
    expect(entry?.scoreOptions).toEqual({
      failedTotalCap: DRILL_FAILED_TOTAL_CAP,
      ...liftOffScoreOptions(),
    });
  });

  it("starts at R31's drill 6 place and aids, near the curve's limit on packed snow", () => {
    const start = scenario.start;
    expect({ ...start, speed: 0 }).toEqual({ ...TRAINING_STARTS.drill6, speed: 0 });
    expect(start.speed).toBeCloseTo(LIFT_OFF_CALIBRATION.startSpeedKmh / 3.6, 9);
    // ESC off and fixed, ABS and TCS on (R31).
    expect(start.aids).toEqual({ abs: true, tcs: true, esc: false });
    expect(start.driverMayChangeAids).toBe(false);
    // About 0.30 g on the 100 m arc: V6's lower bound of the limit on packed snow (0.30 to 0.40 g).
    const lateralG = start.speed ** 2 / TRAINING_CURVE_RADIUS / GRAVITY;
    expect(lateralG).toBeGreaterThan(0.29);
    expect(lateralG).toBeLessThan(0.31);
  });

  it('is the training area with its start, two cue lines and rules only: nothing acts on the car', () => {
    const area = trainingAreaScenario(scenario.start);
    expect(scenario.roads).toEqual(area.roads);
    expect(scenario.terrain).toEqual(area.terrain);
    expect(scenario.surfacePatches).toEqual(area.surfacePatches);
    expect(scenario.objects).toEqual(area.objects);
    expect(scenario.start).toEqual(area.start);
    // The area's markers, plus the two invisible cue lines.
    const added = scenario.markers.filter((m) => !area.markers.some((a) => a.id === m.id));
    expect(scenario.markers.slice(0, area.markers.length)).toEqual(area.markers);
    expect(added.map((m) => m.id)).toEqual([LIFT_OFF_BRAKE_MARKER, LIFT_OFF_RECOVER_MARKER]);
    for (const m of added) expect(m.visible).toBe(false);
  });

  it('puts the brake cue on the arc, and the drill cue after it, never at the same line', () => {
    const geometry = buildRoadGeometry(scenario.roads[0] as (typeof scenario.roads)[number]);
    const brake = marker(LIFT_OFF_BRAKE_MARKER);
    const recover = marker(LIFT_OFF_RECOVER_MARKER);
    expect(brake.prompt).toBe(LIFT_OFF_PROMPTS.brake);
    expect(recover.prompt).toBe(LIFT_OFF_PROMPTS.recover);
    expect(brake.station).toBe(
      TRAINING_STATIONS.curve1ArcStart + LIFT_OFF_CALIBRATION.brakeIntoArc,
    );
    expect(recover.station - brake.station).toBe(LIFT_OFF_CALIBRATION.recoverAfterBrake);
    for (const m of [brake, recover]) {
      expect(m.station).toBeLessThan(TRAINING_STATIONS.curve1ArcEnd);
      expect(sampleRoad(geometry, m.station).curvature).toBeCloseTo(1 / TRAINING_CURVE_RADIUS, 9);
    }
  });

  it('completes at the end of the arc; a hit, a wheel on the snowbank, stopping or the time limit fail', () => {
    expect(scenario.run.timeLimit).toBe(LIFT_OFF_CALIBRATION.timeLimit);
    // Issue #133: the rigid bank would carry a car that runs wide round the curve.
    expect(LIFT_OFF_CALIBRATION.bankMargin).toBe(SNOWBANK_PROFILE.riseStart);
    expect(scenario.run.endConditions).toEqual([
      { kind: 'collision', outcome: 'failed' },
      {
        kind: 'leftRoad',
        outcome: 'failed',
        wheels: 'any',
        edgeMargin: LIFT_OFF_CALIBRATION.bankMargin,
      },
      {
        kind: 'stopped',
        speedThreshold: LIFT_OFF_CALIBRATION.stoppedSpeed,
        holdTime: LIFT_OFF_CALIBRATION.stoppedHold,
        outcome: 'failed',
      },
      { kind: 'crossedLine', marker: LIFT_OFF_EXIT_MARKER, outcome: 'completed' },
    ]);
    expect(marker(LIFT_OFF_EXIT_MARKER).station).toBe(TRAINING_STATIONS.curve1ArcEnd);
    // R29: the exit line is far beyond the slide of a spun car (it fails once it stops).
    expect(
      marker(LIFT_OFF_EXIT_MARKER).station - marker(LIFT_OFF_BRAKE_MARKER).station,
    ).toBeGreaterThan(150);
  });

  it('scores the rear-wheel skid technique, the brake check double; prevention up to the cue', () => {
    expect(scenario.scoring?.techniqueChecks).toEqual([
      'easeOffInSkid',
      'brakeReleasedInRearSkid',
      'steerTowardIntendedPath',
    ]);
    expect(liftOffScoreOptions()).toEqual({ techniqueWeights: { brakeReleasedInRearSkid: 2 } });
    expect(scenario.scoring?.safeSpeed).toBe(scenario.start.speed);
    expect(scenario.scoring?.safeSpeedZone).toEqual({
      road: scenario.start.road,
      stationStart: scenario.start.station,
      stationEnd: marker(LIFT_OFF_BRAKE_MARKER).station,
    });
  });
});

describe('drill 6, lift-off in a curve: coaching', () => {
  it('shows the merged drill 6 prompt; the brake cue, then the drill cue', () => {
    const { brief, steps, cue } = STRINGS.coach.drills.liftOff;
    expect(drillPrompt('drill', 'liftOff')).toEqual({ brief, steps, cue });
    expect(brief).toMatch(/stability control is off/i);
    expect(brief).toMatch(/do not brake/i);
    expect(markerPromptText(LIFT_OFF_PROMPTS.brake)).toBe(STRINGS.coach.drills.liftOff.brakeCue);
    expect(markerPromptText(LIFT_OFF_PROMPTS.recover)).toBe(cue);
    expect(cue).toMatch(/do not brake/i);
    // The brake cue is the set-up only: it says nothing of the skid technique, and says it is
    // this drill's set-up, not advice to brake in a curve (ICBC p. 123).
    expect(STRINGS.coach.drills.liftOff.brakeCue).not.toMatch(/skid|slide|ease|steer/i);
    expect(STRINGS.coach.drills.liftOff.brakeCue).toMatch(/^for this drill only\b/i);
  });

  it('cites a source for every message a drill 6 run can show (spec 8.5)', () => {
    const keys = [
      'drills.liftOff.brief',
      'drills.liftOff.cue',
      'drills.liftOff.brakeCue',
      ...(scenario.scoring?.techniqueChecks ?? []).map((id) => `checks.${id}`),
      'events.frontSkid',
      'events.rearSkid',
      'events.recovered',
      'events.overcorrection',
      'components.prevention',
      'components.reactionTime',
      'components.smoothness',
      'components.failed',
      'allGood',
    ];
    for (const key of keys) {
      expect(COACH_MESSAGE_SOURCES[key]?.cites.length ?? 0, key).toBeGreaterThan(0);
    }
    expect(COACH_MESSAGE_SOURCES['drills.liftOff.brakeCue']?.ownWording).toBeDefined();
  });

  it('every marker prompt of every registered drill has a text (`markerPromptText`)', () => {
    for (const drill of DRILLS.drills) {
      for (const m of drill.scenario.markers) {
        if (m.prompt !== null) expect(markerPromptText(m.prompt), m.prompt).not.toBeNull();
      }
    }
  });
});
