import { describe, expect, it } from 'vitest';
import { wrapAngle } from '../physics/frames';
import { buildRoadGeometry, sampleRoad, stationAt, surfaceAt } from './geometry';
import {
  DRY_STRIP,
  markerRoadHeading,
  TRAINING_AREA_ID,
  TRAINING_CURVE_RADIUS,
  TRAINING_GRADE,
  TRAINING_ROAD,
  TRAINING_STARTS,
  TRAINING_STATIONS,
  TRAINING_WIDTHS,
  trainingAreaScenario,
  type TrainingStartKey,
} from './trainingArea';
import { roadLength, type Scenario } from './types';
import { formatScenarioErrors, validateScenario } from './validate';

const START_KEYS = Object.keys(TRAINING_STARTS) as TrainingStartKey[];

function geometryOf(scenario: Scenario) {
  return buildRoadGeometry(scenario.roads[0] as Scenario['roads'][number]);
}

describe('training area data', () => {
  it('is a valid free-drive scenario on one packed-snow road', () => {
    const scenario = trainingAreaScenario();
    const result = validateScenario(scenario);
    expect(result.ok, result.ok ? '' : formatScenarioErrors(result.errors)).toBe(true);
    expect(scenario.id).toBe(TRAINING_AREA_ID);
    expect(scenario.kind).toBe('freeDrive');
    expect(scenario.roads.map((r) => r.id)).toEqual([TRAINING_ROAD]);
    expect(scenario.roads[0]?.surface).toBe('packedSnow');
    expect(scenario.terrain.surface).toBe('packedSnow');
  });

  it('has one surface patch, the dry strip on the pad (spec 6.2)', () => {
    const { surfacePatches } = trainingAreaScenario();
    expect(surfacePatches).toEqual([{ road: TRAINING_ROAD, ...DRY_STRIP, surface: 'dryAsphalt' }]);
    expect(DRY_STRIP.stationStart).toBeGreaterThanOrEqual(TRAINING_STATIONS.padStart);
    expect(DRY_STRIP.stationEnd).toBeLessThanOrEqual(TRAINING_STATIONS.padEnd);
  });

  it('closes the loop: the end meets the start, in position, height and heading', () => {
    const scenario = trainingAreaScenario();
    const geometry = geometryOf(scenario);
    expect(geometry.length).toBeCloseTo(TRAINING_STATIONS.loopEnd, 9);
    expect(roadLength(scenario.roads[0] as Scenario['roads'][number])).toBeCloseTo(
      geometry.length,
      9,
    );
    const start = sampleRoad(geometry, 0);
    const end = sampleRoad(geometry, geometry.length);
    expect(
      Math.hypot(end.position.x - start.position.x, end.position.z - start.position.z),
    ).toBeLessThan(0.01);
    expect(Math.abs(end.position.y - start.position.y)).toBeLessThan(1e-9);
    expect(end.heading - start.heading).toBeCloseTo(2 * Math.PI, 9);
    expect(end.width).toBe(start.width);
  });

  it('keeps the two legs apart: no part of the loop overlaps another', () => {
    // Every centreline point, every 5 m, is farther than both half-widths plus 50 m from any point
    // of the loop more than 400 m of station away (the far leg).
    const geometry = geometryOf(trainingAreaScenario());
    const length = geometry.length;
    const points: { s: number; x: number; z: number; half: number }[] = [];
    for (let s = 0; s < length; s += 5) {
      const p = sampleRoad(geometry, s);
      points.push({ s, x: p.position.x, z: p.position.z, half: p.width / 2 });
    }
    let closest = Infinity;
    for (const a of points) {
      for (const b of points) {
        const ds = Math.abs(a.s - b.s);
        if (Math.min(ds, length - ds) < 400) continue;
        closest = Math.min(closest, Math.hypot(a.x - b.x, a.z - b.z) - a.half - b.half);
      }
    }
    expect(closest).toBeGreaterThan(50);
  });
});

describe('training area geometry matches the validation worlds', () => {
  const geometry = geometryOf(trainingAreaScenario());
  const s = TRAINING_STATIONS;

  it('curves: a 100 m radius on level ground over each arc (V6 to V9 circle)', () => {
    expect(TRAINING_CURVE_RADIUS).toBe(100);
    for (const [from, to] of [
      [s.curve1ArcStart, s.curve1ArcEnd],
      [s.curve2ArcStart, s.curve2ArcEnd],
    ] as const) {
      for (let station = from; station <= to; station += 10) {
        const p = sampleRoad(geometry, station);
        expect(1 / p.curvature).toBeCloseTo(TRAINING_CURVE_RADIUS, 9);
        // Level away from the blends at the arc's ends (the clothoids are level too).
        expect(p.grade).toBe(0);
        expect(p.bank).toBe(0);
      }
      // The arc turns the road by π less the two clothoids' 0.15 rad each.
      const turn = sampleRoad(geometry, to).heading - sampleRoad(geometry, from).heading;
      expect(turn).toBeCloseTo(Math.PI - 0.3, 9);
    }
  });

  it('hill: exactly 8 % over the middle 80 m of the climb (V10, V12)', () => {
    expect(TRAINING_GRADE).toBe(0.08);
    for (let station = s.climbStart + 10; station <= s.climbEnd - 10; station += 5) {
      const p = sampleRoad(geometry, station);
      expect(p.grade).toBe(TRAINING_GRADE);
      expect(p.curvature).toBe(0);
      expect(p.bank).toBe(0);
    }
    // Outside the blends, the profile is exactly the segments' (./geometry.ts): 8 m of rise.
    const y = (station: number) => sampleRoad(geometry, station).position.y;
    const climb = y(s.climbEnd + 10) - y(s.climbStart - 10);
    expect(climb).toBeCloseTo(8, 9);
    // The descent brings the road back to the pad's height.
    expect(sampleRoad(geometry, s.hillEnd).position.y).toBeCloseTo(0, 9);
  });

  it('pad and lane: straight and level, at their widths away from the joins', () => {
    for (const [from, to, width] of [
      [s.padStart + 10, s.padEnd - 10, TRAINING_WIDTHS.pad],
      [s.laneStart + 10, s.laneEnd - 10, TRAINING_WIDTHS.lane],
    ] as const) {
      for (let station = from; station <= to; station += 5) {
        const p = sampleRoad(geometry, station);
        expect(p.curvature).toBe(0);
        expect(p.grade).toBe(0);
        expect(p.position.y).toBe(0);
        expect(p.width).toBeCloseTo(width, 9);
      }
    }
  });
});

describe('training area starts', () => {
  const s = TRAINING_STATIONS;

  it('are plain data: they survive a JSON round trip unchanged', () => {
    expect(JSON.parse(JSON.stringify(TRAINING_STARTS))).toEqual(TRAINING_STARTS);
    for (const key of START_KEYS) expect(TRAINING_STARTS[key].road).toBe(TRAINING_ROAD);
  });

  it('each makes a valid scenario, with the car on the paving', () => {
    for (const key of START_KEYS) {
      const start = TRAINING_STARTS[key];
      const scenario = trainingAreaScenario(start);
      const result = validateScenario(scenario);
      expect(result.ok, `${key}: ${result.ok ? '' : formatScenarioErrors(result.errors)}`).toBe(
        true,
      );
      expect(scenario.start).toEqual(start);
      expect(scenario.start).not.toBe(start);
      // The car (1.8 m wide) is clear of the edges.
      const p = sampleRoad(geometryOf(scenario), start.station);
      expect(Math.abs(start.offset) + 0.9, key).toBeLessThan(p.width / 2);
    }
  });

  it('put each drill on its part of the area, on its surface (spec 6.2)', () => {
    const scenario = trainingAreaScenario();
    const road = scenario.roads[0] as Scenario['roads'][number];
    const surface = (key: TrainingStartKey) =>
      surfaceAt(
        road,
        scenario.surfacePatches,
        TRAINING_STARTS[key].station,
        TRAINING_STARTS[key].offset,
      );
    const within = (key: TrainingStartKey, from: number, to: number) => {
      expect(TRAINING_STARTS[key].station, key).toBeGreaterThanOrEqual(from);
      expect(TRAINING_STARTS[key].station, key).toBeLessThanOrEqual(to);
    };
    within('drill1Dry', s.padStart + 10, s.padEnd - 10);
    within('drill1Snow', s.padStart + 10, s.padEnd - 10);
    expect(surface('drill1Dry')).toBe('dryAsphalt');
    expect(surface('drill1Snow')).toBe('packedSnow');
    expect(TRAINING_STARTS.drill1Dry.speed).toBe(TRAINING_STARTS.drill1Snow.speed);
    within('drill2', s.laneStart + 10, s.laneEnd - 10);
    within('drill3', s.laneStart + 10, s.laneEnd - 10);
    expect(TRAINING_STARTS.drill2.aids.abs).toBe(true);
    expect(TRAINING_STARTS.drill3.aids.abs).toBe(false);
    within('drill4', s.climbStart + 10, s.climbEnd - 10);
    expect(TRAINING_STARTS.drill4.speed).toBe(0);
    for (const key of ['drill5', 'drill6', 'drill7'] as const) {
      within(key, s.laneStart + 10, s.curve1Start);
      expect(surface(key)).toBe('packedSnow');
    }
    expect(TRAINING_STARTS.drill6.aids.esc).toBe(false);
    expect(TRAINING_STARTS.drill7.aids.esc).toBe(false);
  });

  it('put each drill line ahead of its start, on the same lane', () => {
    const scenario = trainingAreaScenario();
    const at = (id: string) => scenario.markers.find((m) => m.id === id);
    const ahead = (key: TrainingStartKey, markerId: string) => {
      const m = at(markerId);
      const start = TRAINING_STARTS[key];
      expect(m, markerId).toBeDefined();
      expect(m?.station).toBeGreaterThan(start.station);
      expect(start.offset).toBeGreaterThan(m?.offsetMin ?? Infinity);
      expect(start.offset).toBeLessThan(m?.offsetMax ?? -Infinity);
    };
    ahead('drill1Dry', 'pad-brake-dry');
    ahead('drill1Snow', 'pad-brake-snow');
    ahead('drill2', 'lane-brake');
    ahead('drill2', 'lane-clear');
    ahead('drill5', 'curve-entry');
    ahead('drill6', 'curve-exit');
    ahead('drill4', 'climb-top');
  });
});

describe('markerRoadHeading', () => {
  it('gives the road heading at a marker: straight ahead on the pad, turned by the arc at its end', () => {
    const scenario = trainingAreaScenario();
    expect(markerRoadHeading(scenario, 'pad-brake-dry')).toBe(0);
    expect(
      wrapAngle(
        markerRoadHeading(scenario, 'curve-exit') - markerRoadHeading(scenario, 'curve-entry'),
      ),
    ).toBeCloseTo(Math.PI - 0.3, 9);
    expect(() => markerRoadHeading(scenario, 'nope')).toThrow(/no marker/);
  });

  it('is the heading stationAt sees at the marker', () => {
    const scenario = trainingAreaScenario();
    const geometry = geometryOf(scenario);
    const m = scenario.markers.find((x) => x.id === 'climb-top');
    const p = sampleRoad(geometry, m?.station ?? 0);
    const found = stationAt(geometry, p.position);
    expect(found.station).toBeCloseTo(m?.station ?? 0, 6);
    expect(markerRoadHeading(scenario, 'climb-top')).toBeCloseTo(p.heading, 12);
  });
});
