import { describe, expect, it } from 'vitest';
import type { VehicleState } from '../physics/types';
import { createVehicleState, VEHICLE_STEP } from '../physics/vehicle';
import { SEDAN } from '../physics/vehicles/sedan';
import { tinyScenario } from '../scenarios/examples/tiny';
import { buildRoadGeometry, roadSurfacePoint, sampleRoad } from '../scenarios/geometry';
import type { EndCondition, Road, Scenario, ScoringHooks } from '../scenarios/types';
import { ScenarioRunMonitor } from './runRules';
import type { CollisionEvent } from './world/carCollisions';

/**
 * A straight 100 m road, 7 m wide, from the origin facing world -Z: station s is at z = -s and
 * offset o (+ left) at x = -o. One marker at station 50 over the right lane.
 */
function straightScenario(
  endConditions: EndCondition[],
  timeLimit: number | null = null,
): Scenario {
  const s = structuredClone(tinyScenario);
  (s.roads[0] as Road).segments = [{ kind: 'straight', length: 100, grade: 0, bank: 0, width: 7 }];
  s.surfacePatches = [];
  s.objects = [];
  s.markers = [
    {
      id: 'line',
      road: 'main',
      station: 50,
      offsetMin: -3.5,
      offsetMax: 0,
      visible: true,
      prompt: null,
    },
  ];
  s.scenery = { shaded: [] };
  (s.scoring as ScoringHooks).safeSpeedZone = { road: 'main', stationStart: 10, stationEnd: 20 };
  s.run = { timeLimit, endConditions };
  return s;
}

function monitorFor(scenario: Scenario): ScenarioRunMonitor {
  return new ScenarioRunMonitor(scenario, {
    geometries: scenario.roads.map(buildRoadGeometry),
    vehicle: SEDAN,
  });
}

/** A state at a station and offset of the straight road, heading along it plus `relativeHeading`. */
function stateAt(
  step: number,
  station: number,
  offset: number,
  speed = 10,
  relativeHeading = 0,
): VehicleState {
  const state = createVehicleState();
  state.step = step;
  state.time = step * VEHICLE_STEP;
  state.position = { x: -offset, y: 0.5, z: -station };
  state.heading = relativeHeading;
  state.speed = speed;
  return state;
}

const collisionEvent = (step: number, objectIndex = 0): CollisionEvent => ({
  time: step * VEHICLE_STEP,
  step,
  position: { x: 0, y: 0, z: 0 },
  normal: { x: 0, y: 0, z: 1 },
  speed: 10,
  impactSpeed: 10,
  object: 'cone',
  objectIndex,
});

describe('ScenarioRunMonitor: end conditions', () => {
  it('stopped: only once the car has reached the threshold, after the hold time in steps', () => {
    const m = monitorFor(
      straightScenario([
        { kind: 'stopped', speedThreshold: 0.5, holdTime: 0.01, outcome: 'completed' },
      ]),
    );
    // At rest from the start: never armed.
    for (let k = 1; k <= 50; k++) expect(m.check(stateAt(k, 5, -1.75, 0))).toBeNull();
    expect(m.check(stateAt(51, 5, -1.75, 0.5))).toBeNull();
    // Ten steps below the threshold (holdTime 0.01 s): the tenth ends the run.
    for (let k = 52; k < 61; k++) expect(m.check(stateAt(k, 5, -1.75, 0.49))).toBeNull();
    expect(m.check(stateAt(61, 5, -1.75, 0.49))).toBe('stopped');
    expect(m.takeEvents()).toEqual([{ kind: 'endCondition', time: 61 * VEHICLE_STEP, value: 0 }]);
  });

  it('stopped: speeding up again restarts the hold', () => {
    const m = monitorFor(
      straightScenario([
        { kind: 'stopped', speedThreshold: 0.5, holdTime: 0.005, outcome: 'completed' },
      ]),
    );
    expect(m.check(stateAt(1, 5, -1.75, 1))).toBeNull();
    for (let k = 2; k <= 5; k++) expect(m.check(stateAt(k, 5, -1.75, 0.1))).toBeNull();
    expect(m.check(stateAt(6, 5, -1.75, 0.6))).toBeNull();
    for (let k = 7; k <= 10; k++) expect(m.check(stateAt(k, 5, -1.75, 0.1))).toBeNull();
    expect(m.check(stateAt(11, 5, -1.75, 0.1))).toBe('stopped');
  });

  it('crossedLine: forward across the station, within the offsets, with a markerCrossed event', () => {
    const m = monitorFor(
      straightScenario([{ kind: 'crossedLine', marker: 'line', outcome: 'completed' }]),
    );
    expect(m.check(stateAt(1, 49.98, -1.75))).toBeNull();
    expect(m.check(stateAt(2, 49.99, -1.75))).toBeNull();
    expect(m.check(stateAt(3, 50.01, -1.75))).toBe('crossedLine');
    expect(m.takeEvents()).toEqual([
      { kind: 'markerCrossed', time: 3 * VEHICLE_STEP, value: 0 },
      { kind: 'endCondition', time: 3 * VEHICLE_STEP, value: 0 },
    ]);
  });

  it('crossedLine: not outside the marker offsets, not backwards, not on a jump', () => {
    const left = monitorFor(
      straightScenario([{ kind: 'crossedLine', marker: 'line', outcome: 'completed' }]),
    );
    expect(left.check(stateAt(1, 49.99, 1.75))).toBeNull();
    expect(left.check(stateAt(2, 50.01, 1.75))).toBeNull();
    expect(left.takeEvents()).toEqual([]);

    const back = monitorFor(
      straightScenario([{ kind: 'crossedLine', marker: 'line', outcome: 'completed' }]),
    );
    expect(back.check(stateAt(1, 50.01, -1.75))).toBeNull();
    expect(back.check(stateAt(2, 49.99, -1.75))).toBeNull();

    // The first located step has no previous station: nothing to cross from.
    const first = monitorFor(
      straightScenario([{ kind: 'crossedLine', marker: 'line', outcome: 'completed' }]),
    );
    expect(first.check(stateAt(1, 50.01, -1.75))).toBeNull();

    const jump = monitorFor(
      straightScenario([{ kind: 'crossedLine', marker: 'line', outcome: 'completed' }]),
    );
    expect(jump.check(stateAt(1, 49, -1.75))).toBeNull();
    expect(jump.check(stateAt(2, 51, -1.75))).toBeNull();
  });

  it('crossedLine with a heading tolerance: not for a car sliding over tail first (R29)', () => {
    const tolerance = Math.PI / 4;
    const lineWith = (relativeHeading: number) => {
      const m = monitorFor(
        straightScenario([
          {
            kind: 'crossedLine',
            marker: 'line',
            outcome: 'completed',
            headingTolerance: tolerance,
          },
        ]),
      );
      expect(m.check(stateAt(1, 49.99, -1.75, 10, relativeHeading))).toBeNull();
      const end = m.check(stateAt(2, 50.01, -1.75, 10, relativeHeading));
      return { end, events: m.takeEvents().map((e) => e.kind) };
    };
    // Heading along the road, or turned by less than the tolerance either way: the line counts.
    expect(lineWith(0).end).toBe('crossedLine');
    expect(lineWith(0.7).end).toBe('crossedLine');
    expect(lineWith(-0.7).end).toBe('crossedLine');
    // Sideways or tail first (headings past ±π wrap): still a crossing, not the end condition.
    for (const heading of [0.9, -Math.PI / 2, Math.PI, 3 * Math.PI]) {
      expect(lineWith(heading)).toEqual({ end: null, events: ['markerCrossed'] });
    }
    // Without a tolerance, any heading counts (as before).
    const any = monitorFor(
      straightScenario([{ kind: 'crossedLine', marker: 'line', outcome: 'completed' }]),
    );
    expect(any.check(stateAt(1, 49.99, -1.75, 10, Math.PI))).toBeNull();
    expect(any.check(stateAt(2, 50.01, -1.75, 10, Math.PI))).toBe('crossedLine');
  });

  it('crossedLine: counts a crossing during the first step from the placed start state', () => {
    const scenario = straightScenario([
      { kind: 'crossedLine', marker: 'line', outcome: 'completed' },
    ]);
    const m = new ScenarioRunMonitor(scenario, {
      geometries: scenario.roads.map(buildRoadGeometry),
      vehicle: SEDAN,
      start: stateAt(0, 49.97, -1.75),
    });
    expect(m.check(stateAt(1, 50.01, -1.75))).toBe('crossedLine');
  });

  it('counts a line once while the car settles on it, again after it went back 1 m', () => {
    const m = monitorFor(straightScenario([]));
    const stations = [49.999, 50.0005, 49.9995, 50.0005, 49.9995, 50.001, 49.5, 48.9, 49.5, 50.2];
    stations.forEach((station, k) => m.check(stateAt(k + 1, station, -1.75, 0.01)));
    expect(m.takeEvents()).toEqual([
      { kind: 'markerCrossed', time: 2 * VEHICLE_STEP, value: 0 },
      { kind: 'markerCrossed', time: 10 * VEHICLE_STEP, value: 0 },
    ]);
  });

  it('crossedLine: a line at the very end of the road, crossed off the paving', () => {
    const scenario = straightScenario([
      { kind: 'crossedLine', marker: 'line', outcome: 'completed' },
    ]);
    (scenario.markers[0] as { station: number }).station = 100;
    const m = monitorFor(scenario);
    // From the first search (step 1) the car drives on; the line is crossed between searches.
    for (let k = 1; k <= 5; k++) expect(m.check(stateAt(k, 99.94 + 0.01 * k, -1.75))).toBeNull();
    expect(m.check(stateAt(6, 100.01, -1.75))).toBe('crossedLine');
  });

  it('does not re-arm a line on a jump of the nearest road point', () => {
    const m = monitorFor(straightScenario([]));
    const stations = [49.99, 50.01, 48.5, 49.5, 50.2];
    stations.forEach((station, k) => m.check(stateAt(k + 1, station, -1.75)));
    expect(m.takeEvents()).toEqual([{ kind: 'markerCrossed', time: 2 * VEHICLE_STEP, value: 0 }]);
  });

  it('counts a marker exactly at the start station on the first step away from it', () => {
    const scenario = straightScenario([
      { kind: 'crossedLine', marker: 'line', outcome: 'completed' },
    ]);
    const m = new ScenarioRunMonitor(scenario, {
      geometries: scenario.roads.map(buildRoadGeometry),
      vehicle: SEDAN,
      start: stateAt(0, 50, -1.75),
    });
    expect(m.check(stateAt(1, 50.01, -1.75))).toBe('crossedLine');
  });

  it('leftRoad: waits while the car is lost on a road, then searches the whole road', () => {
    const m = monitorFor(straightScenario([{ kind: 'leftRoad', outcome: 'failed' }]));
    expect(m.check(stateAt(1, 20, -1.75))).toBeNull();
    // 30 m further in one step (not a real move): the local search loses the car, and the run
    // goes on until the whole road is searched again, 20 steps after the first search.
    for (let k = 2; k < 21; k++) expect(m.check(stateAt(k, 50, -10))).toBeNull();
    expect(m.check(stateAt(21, 50, -10))).toBe('leftRoad');
  });

  it('reports marker crossings even when no end condition names the marker', () => {
    const m = monitorFor(straightScenario([]));
    m.check(stateAt(1, 49.99, -3));
    m.check(stateAt(2, 50.01, -3));
    expect(m.takeEvents()).toEqual([{ kind: 'markerCrossed', time: 2 * VEHICLE_STEP, value: 0 }]);
  });

  it('leftRoad: only when every wheel is beyond the edges', () => {
    const m = monitorFor(straightScenario([{ kind: 'leftRoad', outcome: 'failed' }]));
    const half = 3.5;
    const halfTrack = SEDAN.trackFront / 2;
    // Centre of gravity just past the edge: the inner wheels are still on the road.
    expect(m.check(stateAt(1, 50, -half - halfTrack + 0.05))).toBeNull();
    // Every wheel past the right edge: once the centre of gravity is off the paving the rule waits
    // for the next search of the whole road (at most 20 steps).
    let ended: number | null = null;
    for (let k = 2; k <= 21 && ended === null; k++) {
      if (m.check(stateAt(k, 50, -half - halfTrack - 0.05)) === 'leftRoad') ended = k;
    }
    expect(ended).toBe(21);
  });

  it("leftRoad with wheels 'any' and an edge margin: one wheel that far past the edge (R42)", () => {
    const condition: EndCondition = {
      kind: 'leftRoad',
      outcome: 'failed',
      wheels: 'any',
      edgeMargin: 0.4,
    };
    const half = 3.5;
    const halfTrack = SEDAN.trackFront / 2;
    // The car's centre of gravity on the paving, its right wheels past the edge by less than the
    // margin, then by more: the run ends at once (the centre of gravity is still on the paving).
    const m = monitorFor(straightScenario([condition]));
    expect(m.check(stateAt(1, 50, -half + halfTrack - 0.35))).toBeNull();
    expect(m.check(stateAt(2, 50, -half + halfTrack - 0.45))).toBe('leftRoad');
    // On the left side and past the road's end alike.
    const left = monitorFor(straightScenario([condition]));
    expect(left.check(stateAt(1, 50, half - halfTrack + 0.45))).toBe('leftRoad');
    const a = SEDAN.wheelbase * (1 - SEDAN.frontLoadShare);
    const end = monitorFor(straightScenario([condition]));
    expect(end.check(stateAt(1, 100 - a + 0.35, 0))).toBeNull();
    expect(end.check(stateAt(2, 100 - a + 0.45, 0))).toBe('leftRoad');
    // Without the options the same car is on the road: the rule is unchanged for older data.
    const all = monitorFor(straightScenario([{ kind: 'leftRoad', outcome: 'failed' }]));
    expect(all.check(stateAt(1, 50, -half + halfTrack - 0.45))).toBeNull();
    // Every wheel past the edge but within the margin is still on the road with wheels 'all'.
    const wide = monitorFor(
      straightScenario([{ kind: 'leftRoad', outcome: 'failed', edgeMargin: 0.4 }]),
    );
    for (let k = 1; k <= 21; k++) {
      expect(wide.check(stateAt(k, 50, -half - halfTrack - 0.35))).toBeNull();
    }
  });

  it('leftRoad: follows a car that slides across from one leg of a hairpin to the other', () => {
    // Out 50 m along world -Z, a 10 m radius half-turn to the left, 50 m back: two legs 20 m apart
    // whose 18 m wide pavings leave a 2 m gap, narrower than the car's wheelbase.
    const scenario = straightScenario([{ kind: 'leftRoad', outcome: 'failed' }]);
    (scenario.roads[0] as Road).segments = [
      { kind: 'straight', length: 50, grade: 0, bank: 0, width: 18 },
      { kind: 'arc', length: Math.PI * 10, grade: 0, bank: 0, width: 18, radius: 10 },
      { kind: 'straight', length: 50, grade: 0, bank: 0, width: 18 },
    ];
    scenario.markers = [];
    const m = monitorFor(scenario);
    // At station 25 of the first leg, facing across toward the second leg, moving 5 cm a step.
    for (let k = 1; k <= 400; k++) {
      const state = stateAt(k, 25, 0.05 * k, 1, Math.PI / 2);
      expect(m.check(state)).toBeNull();
    }
  });

  it('leftRoad: a car across the edge keeps a wheel on the road; beyond the end is off the road', () => {
    const m = monitorFor(straightScenario([{ kind: 'leftRoad', outcome: 'failed' }]));
    // Facing 90 degrees to the right, centre of gravity 1 m past the edge: the front wheels are
    // off the road, the rear ones still on it.
    expect(m.check(stateAt(1, 50, -4.5, 5, -Math.PI / 2))).toBeNull();
    const a = SEDAN.wheelbase * (1 - SEDAN.frontLoadShare);
    // Past the road's end by more than the distance to the front axle.
    const past = monitorFor(straightScenario([{ kind: 'leftRoad', outcome: 'failed' }]));
    expect(past.check(stateAt(1, 100 + a + 0.05 + SEDAN.wheelbase, -1.75))).toBe('leftRoad');
    expect(past.takeEvents().map((e) => e.kind)).toEqual(['endCondition']);
  });

  it('collision: on the step after a collision event, with its collision event', () => {
    const m = monitorFor(straightScenario([{ kind: 'collision', outcome: 'failed' }]));
    expect(m.check(stateAt(1, 10, -1.75))).toBeNull();
    m.collision(collisionEvent(2, 0));
    expect(m.check(stateAt(2, 10, -1.75))).toBe('collision');
    expect(m.takeEvents()).toEqual([
      { kind: 'collision', time: 2 * VEHICLE_STEP, value: 0 },
      { kind: 'endCondition', time: 2 * VEHICLE_STEP, value: 0 },
    ]);
  });

  it('time limit: at the step it is reached, without an endCondition event', () => {
    const m = monitorFor(straightScenario([], 0.005));
    for (let k = 1; k < 5; k++) expect(m.check(stateAt(k, 10, -1.75, 0))).toBeNull();
    expect(m.check(stateAt(5, 10, -1.75, 0))).toBe('timeLimit');
    expect(m.takeEvents()).toEqual([]);
  });

  it('the first condition in list order wins, and the end conditions before the time limit', () => {
    const m = monitorFor(
      straightScenario(
        [
          { kind: 'collision', outcome: 'failed' },
          { kind: 'crossedLine', marker: 'line', outcome: 'completed' },
        ],
        0.002,
      ),
    );
    expect(m.check(stateAt(1, 49.99, -1.75))).toBeNull();
    m.collision(collisionEvent(2));
    expect(m.check(stateAt(2, 50.01, -1.75))).toBe('collision');
    expect(m.takeEvents().at(-1)).toEqual({ kind: 'endCondition', time: 0.002, value: 0 });
  });

  it('follows the car around a curve (the tiny road) without a false crossing', () => {
    const scenario = structuredClone(tinyScenario);
    scenario.objects = [];
    scenario.run.endConditions = [
      { kind: 'crossedLine', marker: 'finish', outcome: 'completed' },
      { kind: 'leftRoad', outcome: 'failed' },
    ];
    scenario.run.timeLimit = null;
    const geometry = buildRoadGeometry(scenario.roads[0] as Road);
    const m = monitorFor(scenario);
    let ended: string | null = null;
    let step = 0;
    // Along the right lane at 20 m/s, sampled every step from station 5 to 185.
    for (let s = 5; s <= 185 && ended === null; s += 0.02) {
      step++;
      const sample = sampleRoad(geometry, s);
      const point = roadSurfacePoint(sample, -1.75);
      const state = createVehicleState();
      state.step = step;
      state.time = step * VEHICLE_STEP;
      state.position = { ...point };
      state.heading = sample.heading;
      state.speed = 20;
      ended = m.check(state);
      if (ended !== null) expect(s).toBeCloseTo(180, 1);
    }
    expect(ended).toBe('crossedLine');
    const events = m.takeEvents();
    expect(events.map((e) => e.kind)).toEqual(['markerCrossed', 'markerCrossed', 'endCondition']);
    // The braking line at station 50 (index 0), then the finish (index 1).
    expect(events.map((e) => e.value)).toEqual([0, 1, 0]);
  });

  it('never changes the state it checks', () => {
    const m = monitorFor(
      straightScenario(
        [
          { kind: 'stopped', speedThreshold: 0.5, holdTime: 0, outcome: 'completed' },
          { kind: 'crossedLine', marker: 'line', outcome: 'completed' },
          { kind: 'leftRoad', outcome: 'failed' },
          { kind: 'collision', outcome: 'failed' },
        ],
        1,
      ),
    );
    for (let k = 1; k <= 20; k++) {
      const state = stateAt(k, 49.9 + k * 0.01, -1.75, 10, 0.01 * k);
      const before = structuredClone(state);
      m.check(state);
      expect(state).toEqual(before);
    }
  });
});
