import { describe, expect, it } from 'vitest';
import { PLANNED_DRILLS } from '../app/drills';
import { drillPrompt } from '../coach/feedback';
import { DRILL_FAILED_TOTAL_CAP, validateWeights } from '../coach/score';
import { COACH_MESSAGE_SOURCES } from '../coach/sources';
import { STRINGS } from '../ui/strings';
import {
  OVERCORRECTION_CALIBRATION,
  OVERCORRECTION_CUE_MARKER,
  OVERCORRECTION_FINISH_MARKER,
  OVERCORRECTION_ID,
  OVERCORRECTION_WEIGHTS,
  overcorrectionScenario,
  overcorrectionScoreOptions,
} from './drill7Overcorrection';
import { DRILLS } from './drills';
import { buildRoadGeometry, sampleRoad } from './geometry';
import { SNOWBANK_PROFILE } from './terrain';
import {
  LANE_OBSTACLE_DISTANCE,
  TRAINING_LANES,
  TRAINING_STARTS,
  TRAINING_STATIONS,
  TRAINING_WIDTHS,
  trainingAreaScenario,
} from './trainingArea';
import type { Marker } from './types';
import { validateScenario } from './validate';

const scenario = overcorrectionScenario();
const marker = (id: string) => scenario.markers.find((m) => m.id === id) as Marker;
const cones = marker(OVERCORRECTION_CUE_MARKER).station + LANE_OBSTACLE_DISTANCE;

describe('drill 7, overcorrection: the scenario', () => {
  it('is a valid drill, registered under its planned id and title (R28)', () => {
    expect(validateScenario(scenario).ok).toBe(true);
    expect(scenario.kind).toBe('drill');
    expect(PLANNED_DRILLS[6]).toEqual({ id: OVERCORRECTION_ID, titleKey: 'overcorrection' });
    const entry = DRILLS.get(OVERCORRECTION_ID);
    expect(entry?.titleKey).toBe('overcorrection');
    expect(entry?.scenario).toEqual(scenario);
    expect(entry?.scoreOptions).toEqual({
      failedTotalCap: DRILL_FAILED_TOTAL_CAP,
      ...overcorrectionScoreOptions(),
    });
  });

  it('starts at 70 km/h in the right lane of the lane-change lane, ESC off and fixed', () => {
    const start = scenario.start;
    expect(start).toEqual({
      ...TRAINING_STARTS.drill7,
      station: marker(OVERCORRECTION_CUE_MARKER).station - OVERCORRECTION_CALIBRATION.startDistance,
    });
    expect(start.speed).toBeCloseTo(70 / 3.6, 9);
    expect(start.offset).toBe(TRAINING_LANES.laneRight);
    expect(start.aids).toEqual({ abs: true, tcs: true, esc: false });
    expect(start.driverMayChangeAids).toBe(false);
    // Straight, level packed snow from the start to past the finish, away from the lane's joins.
    const geometry = buildRoadGeometry(scenario.roads[0] as (typeof scenario.roads)[number]);
    expect(start.station).toBeGreaterThan(TRAINING_STATIONS.laneStart + 20);
    const finish = marker(OVERCORRECTION_FINISH_MARKER).station;
    expect(finish).toBeLessThan(TRAINING_STATIONS.laneEnd - 20);
    for (let s = start.station; s <= finish; s += 5) {
      const sample = sampleRoad(geometry, s);
      expect(sample.curvature).toBe(0);
      expect(sample.grade).toBe(0);
      expect(sample.width).toBe(TRAINING_WIDTHS.lane);
    }
    expect(scenario.surfacePatches.every((p) => p.stationEnd < start.station)).toBe(true);
  });

  it('is the training area with its start, rules, cue and finish line only: nothing acts on the car', () => {
    const area = trainingAreaScenario(scenario.start);
    expect(scenario.roads).toEqual(area.roads);
    expect(scenario.terrain).toEqual(area.terrain);
    expect(scenario.surfacePatches).toEqual(area.surfacePatches);
    expect(scenario.objects).toEqual(area.objects);
    // The area's markers, the cue on the painted line, and the finish line added.
    const added = scenario.markers.filter((m) => !area.markers.some((a) => a.id === m.id));
    expect(added.map((m) => m.id)).toEqual([OVERCORRECTION_FINISH_MARKER]);
    for (const m of area.markers) {
      const own = marker(m.id);
      expect(own).toEqual(
        m.id === OVERCORRECTION_CUE_MARKER ? { ...m, prompt: 'overcorrection' } : m,
      );
    }
  });

  it('completes past the cones heading along the road; a hit or the snowbank fails', () => {
    expect(scenario.run.timeLimit).toBe(OVERCORRECTION_CALIBRATION.timeLimit);
    expect(scenario.run.endConditions).toEqual([
      { kind: 'collision', outcome: 'failed' },
      {
        kind: 'leftRoad',
        outcome: 'failed',
        wheels: 'any',
        edgeMargin: SNOWBANK_PROFILE.riseStart,
      },
      {
        kind: 'crossedLine',
        marker: OVERCORRECTION_FINISH_MARKER,
        outcome: 'completed',
        headingTolerance: OVERCORRECTION_CALIBRATION.finishHeadingTolerance,
      },
    ]);
    // A car that spun and slides over the finish tail first does not complete the run (R29).
    expect(OVERCORRECTION_CALIBRATION.finishHeadingTolerance).toBeLessThan(Math.PI / 2);
    const finish = marker(OVERCORRECTION_FINISH_MARKER);
    expect(finish.station).toBe(cones + OVERCORRECTION_CALIBRATION.finishPastCones);
    expect(finish.offsetMin).toBe(-TRAINING_WIDTHS.lane / 2);
    expect(finish.offsetMax).toBe(TRAINING_WIDTHS.lane / 2);
    // The cones close the right lane, the left one stays clear (R31).
    const conesAcross = scenario.objects.filter(
      (o) => o.kind === 'cone' && 'station' in o && Math.abs(o.station - cones) < 1e-9,
    );
    expect(conesAcross.length).toBeGreaterThan(0);
    for (const c of conesAcross) expect('offset' in c && c.offset < 0).toBe(true);
  });

  it('scores the rear-skid checks, the second skid weighted, prevention up to the cones', () => {
    expect(scenario.scoring?.techniqueChecks).toEqual([
      'easeOffInSkid',
      'steerTowardIntendedPath',
      'straightenAsCarRecovers',
    ]);
    expect(scenario.scoring?.safeSpeed).toBe(scenario.start.speed);
    expect(scenario.scoring?.safeSpeedZone).toEqual({
      road: scenario.start.road,
      stationStart: scenario.start.station,
      stationEnd: cones,
    });
    const options = overcorrectionScoreOptions();
    expect(() => validateWeights(OVERCORRECTION_WEIGHTS)).not.toThrow();
    expect(options.weights?.overcorrection).toBe(20);
    expect(options.techniqueWeights).toEqual({ straightenAsCarRecovers: 2 });
  });
});

describe('drill 7, overcorrection: coaching', () => {
  it('shows the merged drill 7 prompt: straighten the wheels as the car straightens', () => {
    expect(drillPrompt('drill', 'overcorrection')).toEqual(STRINGS.coach.drills.overcorrection);
    expect(STRINGS.coach.drills.overcorrection.cue).toMatch(/straighten the wheels/i);
    expect(STRINGS.coach.drills.overcorrection.brief).toMatch(/stability control is off/i);
  });

  it('cites a source for every message a drill 7 run can show (spec 8.5)', () => {
    const keys = [
      'drills.overcorrection.brief',
      'drills.overcorrection.cue',
      ...(scenario.scoring?.techniqueChecks ?? []).map((id) => `checks.${id}`),
      'events.frontSkid',
      'events.rearSkid',
      'events.overcorrection',
      'events.recovered',
      'components.prevention',
      'components.reactionTime',
      'components.smoothness',
      'components.failed',
      'allGood',
    ];
    for (const key of keys) {
      expect(COACH_MESSAGE_SOURCES[key]?.cites.length ?? 0, key).toBeGreaterThan(0);
    }
    // The cue and the straightening check cite Manitoba Public Insurance's skid control.
    for (const key of ['drills.overcorrection.cue', 'checks.straightenAsCarRecovers']) {
      expect(COACH_MESSAGE_SOURCES[key]?.cites.map((c) => c.source)).toContain('mpiSkid');
    }
  });
});
