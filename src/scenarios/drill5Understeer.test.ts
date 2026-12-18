import { describe, expect, it } from 'vitest';
import { drillPrompt } from '../coach/feedback';
import { DRILL_FAILED_TOTAL_CAP } from '../coach/score';
import { COACH_MESSAGE_SOURCES } from '../coach/sources';
import { PLANNED_DRILLS } from '../app/drills';
import { GRAVITY } from '../physics/units';
import { STRINGS } from '../ui/strings';
import {
  UNDERSTEER_CALIBRATION,
  UNDERSTEER_ENTRY_MARKER,
  UNDERSTEER_FINISH_MARKER,
  UNDERSTEER_ID,
  understeerScenario,
  understeerScoreOptions,
} from './drill5Understeer';
import { DRILLS } from './drills';
import { buildRoadGeometry, sampleRoad } from './geometry';
import { SNOWBANK_PROFILE } from './terrain';
import {
  markerRoadHeading,
  TRAINING_CURVE_RADIUS,
  TRAINING_STARTS,
  TRAINING_STATIONS,
  trainingAreaScenario,
} from './trainingArea';
import type { Marker } from './types';
import { validateScenario } from './validate';

const scenario = understeerScenario();
const marker = (id: string) => scenario.markers.find((m) => m.id === id) as Marker;

describe('drill 5, too fast into a curve: the scenario', () => {
  it('is a valid drill, registered under its planned id and title (R28)', () => {
    expect(validateScenario(scenario).ok).toBe(true);
    expect(scenario.kind).toBe('drill');
    expect(PLANNED_DRILLS[4]).toEqual({ id: UNDERSTEER_ID, titleKey: 'understeer' });
    const entry = DRILLS.get(UNDERSTEER_ID);
    expect(entry?.titleKey).toBe('understeer');
    expect(entry?.scenario).toEqual(scenario);
    expect(entry?.scoreOptions).toEqual({
      failedTotalCap: DRILL_FAILED_TOTAL_CAP,
      ...understeerScoreOptions(),
    });
  });

  it("starts at the training area's drill 5 start: 72 km/h before the first curve, aids on and fixed", () => {
    expect(scenario.start).toEqual(TRAINING_STARTS.drill5);
    expect(scenario.start.speed * 3.6).toBeCloseTo(72, 9);
    expect(scenario.start.station).toBeLessThan(TRAINING_STATIONS.curve1Start);
    expect(scenario.start.aids).toEqual({ abs: true, tcs: true, esc: true });
    expect(scenario.start.driverMayChangeAids).toBe(false);
    // The arc asks for more than packed snow holds (V6: at most 0.40 g on the 100 m radius).
    expect(scenario.start.speed ** 2 / TRAINING_CURVE_RADIUS / GRAVITY).toBeGreaterThan(0.4);
  });

  it('makes the skid from the entry speed only: road, surface and objects are the area’s', () => {
    // Everything the physics reads is the training area's (Product Rule 1).
    const area = trainingAreaScenario(TRAINING_STARTS.drill5);
    expect(scenario.roads).toEqual(area.roads);
    expect(scenario.terrain).toEqual(area.terrain);
    expect(scenario.surfacePatches).toEqual(area.surfacePatches);
    expect(scenario.objects).toEqual(area.objects);
    // Markers: the area's, the drill's prompt at the arc's start, and the finish line.
    const own = scenario.markers.filter((m) => m.id !== UNDERSTEER_FINISH_MARKER);
    expect(own.map((m) => ({ ...m, prompt: null }))).toEqual(area.markers);
    expect(marker(UNDERSTEER_ENTRY_MARKER).prompt).toBe('understeer');
    // Packed snow, level, from the start through the curve (no dry patch on the way).
    const road = scenario.roads[0] as (typeof scenario.roads)[number];
    expect(road.surface).toBe('packedSnow');
    for (const patch of scenario.surfacePatches) {
      expect(patch.stationEnd).toBeLessThan(scenario.start.station);
    }
    const geometry = buildRoadGeometry(road);
    for (let s = scenario.start.station; s <= TRAINING_STATIONS.curve1End; s += 5) {
      const sample = sampleRoad(geometry, s);
      expect(sample.grade).toBe(0);
      expect(sample.bank).toBe(0);
    }
  });

  it('completes on the finish line past the curve, heading along the road; a wheel on the bank fails', () => {
    const finish = marker(UNDERSTEER_FINISH_MARKER);
    expect(finish.station).toBe(
      TRAINING_STATIONS.curve1End + UNDERSTEER_CALIBRATION.finishPastCurve,
    );
    expect(scenario.run.timeLimit).toBe(UNDERSTEER_CALIBRATION.timeLimit);
    expect(scenario.run.endConditions).toEqual([
      { kind: 'collision', outcome: 'failed' },
      {
        kind: 'leftRoad',
        outcome: 'failed',
        wheels: 'any',
        edgeMargin: UNDERSTEER_CALIBRATION.bankMargin,
      },
      {
        kind: 'crossedLine',
        marker: UNDERSTEER_FINISH_MARKER,
        outcome: 'completed',
        headingTolerance: UNDERSTEER_CALIBRATION.finishHeadingTolerance,
      },
    ]);
    // A wheel fails the run where the snowbank starts to rise (the rigid bank would push a car
    // that runs wide back onto the road, issue #133).
    expect(UNDERSTEER_CALIBRATION.bankMargin).toBe(SNOWBANK_PROFILE.riseStart);
    // R29: the only completing condition carries a heading check (spin risk).
    expect(UNDERSTEER_CALIBRATION.finishHeadingTolerance).toBeLessThan(Math.PI / 2);
    // The line spans the whole road where it is, and the road there runs back the other way.
    const geometry = buildRoadGeometry(scenario.roads[0] as (typeof scenario.roads)[number]);
    const width = sampleRoad(geometry, finish.station).width;
    expect(finish.offsetMin).toBeCloseTo(-width / 2, 9);
    expect(finish.offsetMax).toBeCloseTo(width / 2, 9);
    expect(markerRoadHeading(scenario, UNDERSTEER_FINISH_MARKER)).toBeCloseTo(Math.PI, 6);
  });

  it('scores easing off and not adding lock, adding lock weighted double; prevention on the approach', () => {
    expect(scenario.scoring?.techniqueChecks).toEqual(['easeOffInSkid', 'noAddedLockInUndersteer']);
    expect(understeerScoreOptions()).toEqual({ techniqueWeights: { noAddedLockInUndersteer: 2 } });
    expect(scenario.scoring?.safeSpeed).toBe(scenario.start.speed);
    expect(scenario.scoring?.safeSpeedZone).toEqual({
      road: scenario.start.road,
      stationStart: scenario.start.station,
      stationEnd: marker(UNDERSTEER_ENTRY_MARKER).station,
    });
  });
});

describe('drill 5, too fast into a curve: coaching', () => {
  it('shows the merged drill 5 prompt, and its cue where the arc begins', () => {
    expect(drillPrompt('drill', 'understeer')).toEqual(STRINGS.coach.drills.understeer);
    expect(STRINGS.coach.drills.understeer.brief).toMatch(/do not add more steering/i);
    expect(STRINGS.coach.drills.understeer.cue).toMatch(/ease off/i);
  });

  it('cites a source for every message a drill 5 run can show (spec 8.5)', () => {
    const keys = [
      'drills.understeer.brief',
      'drills.understeer.cue',
      'events.frontSkid',
      'events.rearSkid',
      'events.recovered',
      'events.overcorrection',
      ...(scenario.scoring?.techniqueChecks ?? []).map((id) => `checks.${id}`),
      'components.prevention',
      'components.reactionTime',
      'components.smoothness',
      'components.failed',
      'allGood',
    ];
    for (const key of keys) {
      expect(COACH_MESSAGE_SOURCES[key]?.cites.length ?? 0, key).toBeGreaterThan(0);
    }
  });
});
