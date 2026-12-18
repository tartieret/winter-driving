import { describe, expect, it } from 'vitest';
import { feedbackLines, drillPrompt } from '../coach/feedback';
import { COACH_MESSAGE_SOURCES } from '../coach/sources';
import { PLANNED_DRILLS } from '../app/drills';
import { STRINGS } from '../ui/strings';
import {
  ABS_STOP_BRAKE_MARKER,
  ABS_STOP_CALIBRATION,
  ABS_STOP_CLEAR_MARKER,
  ABS_STOP_ID,
  absStopScenario,
  absStopScoreOptions,
} from './drill2AbsStop';
import { DRILLS } from './drills';
import { buildRoadGeometry, sampleRoad } from './geometry';
import {
  LANE_OBSTACLE_DISTANCE,
  TRAINING_LANES,
  TRAINING_STARTS,
  TRAINING_WIDTHS,
  trainingAreaScenario,
} from './trainingArea';
import type { Marker } from './types';
import { validateScenario } from './validate';

const scenario = absStopScenario();
const marker = (id: string) => scenario.markers.find((m) => m.id === id) as Marker;

describe('drill 2, ABS emergency stop: the scenario', () => {
  it('is a valid drill, registered under its planned id and title (R28)', () => {
    expect(validateScenario(scenario).ok).toBe(true);
    expect(scenario.kind).toBe('drill');
    expect(PLANNED_DRILLS[1]).toEqual({ id: ABS_STOP_ID, titleKey: 'absStop' });
    const entry = DRILLS.get(ABS_STOP_ID);
    expect(entry?.titleKey).toBe('absStop');
    expect(entry?.scenario).toEqual(scenario);
  });

  it('starts at 50 km/h in the right lane, 30 m before the braking line, ABS on and fixed', () => {
    const start = scenario.start;
    expect(start.speed * 3.6).toBeCloseTo(50, 9);
    expect(start.offset).toBe(TRAINING_LANES.laneRight);
    expect(start.relativeHeading).toBe(0);
    expect(marker(ABS_STOP_BRAKE_MARKER).station - start.station).toBe(
      ABS_STOP_CALIBRATION.startDistance,
    );
    expect(start.aids).toEqual({ abs: true, tcs: true, esc: true });
    expect(start.driverMayChangeAids).toBe(false);
    // The same start as the area's drill 2 start, moved along the lane only.
    expect({ ...start, station: 0 }).toEqual({ ...TRAINING_STARTS.drill2, station: 0 });
  });

  it('makes the obstacle from geometry and timing only, not by changing the car', () => {
    // Everything the physics reads is the training area's: roads, terrain, surfaces, objects.
    const area = trainingAreaScenario();
    expect(scenario.roads).toEqual(area.roads);
    expect(scenario.terrain).toEqual(area.terrain);
    expect(scenario.surfacePatches).toEqual(area.surfacePatches);
    expect(scenario.objects).toEqual(area.objects);
    // Markers differ only by the drill's prompt at the braking line.
    expect(scenario.markers.map((m) => ({ ...m, prompt: null }))).toEqual(area.markers);
    // The cones close the right lane, LANE_OBSTACLE_DISTANCE past the painted braking line, and
    // leave the left lane open.
    const brake = marker(ABS_STOP_BRAKE_MARKER);
    expect(brake.visible).toBe(true);
    const cones = scenario.objects.filter(
      (o) => o.kind === 'cone' && o.station === brake.station + LANE_OBSTACLE_DISTANCE,
    );
    expect(cones.length).toBeGreaterThanOrEqual(3);
    for (const cone of cones) {
      expect(cone.kind === 'cone' && cone.offset).toBeLessThan(0);
    }
    // Straight, level road from the start to past the cones (the lane-change lane).
    const geometry = buildRoadGeometry(scenario.roads[0] as (typeof scenario.roads)[number]);
    for (let s = scenario.start.station; s <= marker(ABS_STOP_CLEAR_MARKER).station; s += 5) {
      const sample = sampleRoad(geometry, s);
      expect(sample.curvature).toBe(0);
      expect(sample.width).toBeCloseTo(TRAINING_WIDTHS.lane, 9);
    }
  });

  it('completes only on a stop, never on a line; a hit, leaving the road or driving on fails', () => {
    expect(scenario.run.timeLimit).toBe(ABS_STOP_CALIBRATION.timeLimit);
    expect(scenario.run.endConditions).toEqual([
      { kind: 'collision', outcome: 'failed' },
      { kind: 'leftRoad', outcome: 'failed' },
      {
        kind: 'stopped',
        speedThreshold: ABS_STOP_CALIBRATION.stoppedSpeed,
        holdTime: ABS_STOP_CALIBRATION.stoppedHold,
        outcome: 'completed',
      },
      { kind: 'crossedLine', marker: ABS_STOP_CLEAR_MARKER, outcome: 'failed' },
    ]);
    // R29: a line crossed tail first still counts, so no line completes the drill.
    expect(
      scenario.run.endConditions.filter(
        (c) => c.kind === 'crossedLine' && c.outcome === 'completed',
      ),
    ).toEqual([]);
  });

  it('scores the three checks drill 2 teaches, pumping weighted double, on the approach to the cones', () => {
    expect(scenario.scoring?.techniqueChecks).toEqual([
      'pressAndHoldWithAbs',
      'noAbsPumping',
      'steerAroundObstacle',
    ]);
    expect(scenario.scoring?.safeSpeed).toBe(scenario.start.speed);
    expect(scenario.scoring?.safeSpeedZone).toEqual({
      road: scenario.start.road,
      stationStart: scenario.start.station,
      stationEnd: marker(ABS_STOP_BRAKE_MARKER).station,
    });
    const options = absStopScoreOptions(scenario);
    expect(options.techniqueWeights).toEqual({ noAbsPumping: 2 });
    expect(options.stoppingDistanceReference).toBe(33);
    expect(options.stoppingDistanceReferenceSpeed).toBeCloseTo(50 / 3.6, 9);
    expect(options.obstacleZone).toEqual({
      road: scenario.start.road,
      stationStart: scenario.start.station,
      stationEnd:
        marker(ABS_STOP_BRAKE_MARKER).station +
        LANE_OBSTACLE_DISTANCE +
        ABS_STOP_CALIBRATION.obstacleZonePastCones,
    });
  });
});

describe('drill 2, ABS emergency stop: coaching', () => {
  it('shows the merged drill 2 prompt, and its cue at the braking line', () => {
    expect(drillPrompt('drill', 'absStop')).toEqual(STRINGS.coach.drills.absStop);
    expect(marker(ABS_STOP_BRAKE_MARKER).prompt).toBe('absStop');
    expect(STRINGS.coach.drills.absStop.cue).toMatch(/do not pump/i);
  });

  it('cites a source for every message a drill 2 run can show (spec 8.5)', () => {
    const keys = [
      'drills.absStop.brief',
      'drills.absStop.cue',
      'events.frontSkidAbsStop',
      'events.pumping',
      'events.recovered',
      ...(scenario.scoring?.techniqueChecks ?? []).map((id) => `checks.${id}`),
      'components.prevention',
      'components.reactionTime',
      'components.smoothness',
      'components.failed',
      'components.stoppingDistance',
      'allGood',
    ];
    for (const key of keys) {
      expect(COACH_MESSAGE_SOURCES[key]?.cites.length ?? 0, key).toBeGreaterThan(0);
    }
    // A pumping run's feedback names pumping, in the source's words.
    const lines = feedbackLines([{ kind: 'pumping', time: 1, step: 1000, reapplies: 2 }], null);
    expect(lines.map((l) => l.key)).toContain('events.pumping');
  });
});
