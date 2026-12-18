import { describe, expect, it } from 'vitest';
import { drillPrompt } from '../coach/feedback';
import { DRILL_FAILED_TOTAL_CAP } from '../coach/score';
import { COACH_MESSAGE_SOURCES } from '../coach/sources';
import { PLANNED_DRILLS } from '../app/drills';
import { STRINGS } from '../ui/strings';
import {
  HILL_START_CALIBRATION,
  HILL_START_FOOT_MARKER,
  HILL_START_ID,
  HILL_START_TOP_MARKER,
  hillStartScenario,
} from './drill4HillStart';
import { DRILLS } from './drills';
import { buildRoadGeometry, sampleRoad } from './geometry';
import {
  TRAINING_GRADE,
  TRAINING_LANES,
  TRAINING_STARTS,
  TRAINING_STATIONS,
  trainingAreaScenario,
} from './trainingArea';
import type { Marker } from './types';
import { validateScenario } from './validate';

const scenario = hillStartScenario();
const marker = (id: string) => scenario.markers.find((m) => m.id === id) as Marker;

describe('drill 4, gentle start on a hill: the scenario', () => {
  it('is a valid drill, registered under its planned id and title (R28)', () => {
    expect(validateScenario(scenario).ok).toBe(true);
    expect(scenario.kind).toBe('drill');
    expect(PLANNED_DRILLS[3]).toEqual({ id: HILL_START_ID, titleKey: 'hillStart' });
    const entry = DRILLS.get(HILL_START_ID);
    expect(entry?.titleKey).toBe('hillStart');
    expect(entry?.scenario).toEqual(scenario);
    // The scoring defaults: no stopping distance, obstacle or weights of its own; the failed-run
    // cap of every drill (owner-review R51).
    expect(entry?.scoreOptions).toEqual({ failedTotalCap: DRILL_FAILED_TOTAL_CAP });
  });

  it('starts at rest in first gear in the right lane, halfway up the 8 % climb, TCS on and switchable', () => {
    expect(scenario.start).toEqual(TRAINING_STARTS.drill4);
    const start = scenario.start;
    expect(start.speed).toBe(0);
    expect(start.gear).toBe(1);
    expect(start.offset).toBe(TRAINING_LANES.hillRight);
    expect(start.aids).toEqual({ abs: true, tcs: true, esc: true });
    expect(start.driverMayChangeAids).toBe(true);
    // On the plane of the climb, with the plane continuing to the top of the climb.
    const geometry = buildRoadGeometry(scenario.roads[0] as (typeof scenario.roads)[number]);
    expect(start.station).toBeGreaterThan(TRAINING_STATIONS.climbStart + 20);
    expect(start.station).toBeLessThan(TRAINING_STATIONS.climbEnd - 20);
    for (let s = start.station - 10; s <= TRAINING_STATIONS.climbEnd - 20; s += 5) {
      const sample = sampleRoad(geometry, s);
      expect(sample.grade).toBeCloseTo(TRAINING_GRADE, 9);
      expect(sample.curvature).toBe(0);
    }
  });

  it('is the training area with its start and rules only: nothing acts on the car', () => {
    const area = trainingAreaScenario(TRAINING_STARTS.drill4);
    expect(scenario.roads).toEqual(area.roads);
    expect(scenario.terrain).toEqual(area.terrain);
    expect(scenario.surfacePatches).toEqual(area.surfacePatches);
    expect(scenario.objects).toEqual(area.objects);
    expect(scenario.markers).toEqual(area.markers);
    expect(scenario.start).toEqual(area.start);
  });

  it('completes at the top of the climb, whatever the time; a hit or leaving the road fails', () => {
    expect(scenario.run.timeLimit).toBe(HILL_START_CALIBRATION.timeLimit);
    expect(scenario.run.endConditions).toEqual([
      { kind: 'collision', outcome: 'failed' },
      { kind: 'leftRoad', outcome: 'failed' },
      { kind: 'crossedLine', marker: HILL_START_TOP_MARKER, outcome: 'completed' },
    ]);
    expect(marker(HILL_START_TOP_MARKER).station).toBe(TRAINING_STATIONS.climbEnd);
  });

  it('scores gentle throttle only; prevention cannot reward a slow climb (W17)', () => {
    expect(scenario.scoring?.techniqueChecks).toEqual(['gentleThrottle']);
    expect(scenario.scoring?.safeSpeed).toBeCloseTo(50 / 3.6, 9);
    expect(scenario.scoring?.safeSpeedZone).toEqual({
      road: scenario.start.road,
      stationStart: marker(HILL_START_FOOT_MARKER).station,
      stationEnd: marker(HILL_START_TOP_MARKER).station,
    });
    // From rest, even at a constant 1.5 m/s² (more than the car gains at full throttle on the
    // grade, tests/validation/hillStart.test.ts), the top is reached under the safe speed.
    const climb = marker(HILL_START_TOP_MARKER).station - scenario.start.station;
    expect(Math.sqrt(2 * 1.5 * climb)).toBeLessThan(scenario.scoring?.safeSpeed ?? 0);
    // Rolling back to the foot with no drive or brake: at most g·sin θ ≈ 0.78 m/s².
    const back = scenario.start.station - marker(HILL_START_FOOT_MARKER).station;
    expect(Math.sqrt(2 * 9.81 * TRAINING_GRADE * back)).toBeLessThan(
      scenario.scoring?.safeSpeed ?? 0,
    );
  });
});

describe('drill 4, gentle start on a hill: coaching', () => {
  it('shows the merged drill 4 prompt: accelerate gently', () => {
    expect(drillPrompt('drill', 'hillStart')).toEqual(STRINGS.coach.drills.hillStart);
    expect(STRINGS.coach.drills.hillStart.cue).toMatch(/accelerate gently/i);
  });

  it('cites a source for every message a drill 4 run can show (spec 8.5)', () => {
    const keys = [
      'drills.hillStart.brief',
      'drills.hillStart.cue',
      ...(scenario.scoring?.techniqueChecks ?? []).map((id) => `checks.${id}`),
      'events.frontSkid',
      'events.rearSkid',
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
  });
});
