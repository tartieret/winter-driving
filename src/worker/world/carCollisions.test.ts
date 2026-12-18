import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDriverAids } from '../../physics/aids/driverAids';
import { vehicleToWorldPosition } from '../../physics/frames';
import type { DriverInput, Vec3, VehicleState } from '../../physics/types';
import { kmhToMetresPerSecond as kmhToMs } from '../../physics/units';
import { stepVehicle, VEHICLE_STEP, type Vehicle } from '../../physics/vehicle';
import { SEDAN, SEDAN_BODY_BOX } from '../../physics/vehicles/sedan';
import { tinyScenario } from '../../scenarios/examples/tiny';
import type { Road, Scenario, ScenarioObject, StartState } from '../../scenarios/types';
import { validateScenario } from '../../scenarios/validate';
import { placeVehicle } from '../placement';
import { CONTACT_MARGIN, type CollisionEvent } from './carCollisions';
import { CONE_SIZE, GUARD_RAIL_SIZE, STOPPED_CAR_SIZE } from './objects';
import { createRapierWorld, loadRapier, type RapierWorld } from './rapierWorld';

const NEUTRAL: DriverInput = {
  steer: 0,
  throttle: 0,
  brake: 0,
  handbrake: false,
  aids: { abs: true, tcs: true, esc: true },
};

/** A straight 200 m road from the origin toward world -Z (heading 0), with `objects` on it. */
function straightScenario(objects: ScenarioObject[], surface: Road['surface'] = 'dryAsphalt') {
  const road: Road = {
    id: 'main',
    start: { position: { x: 0, y: 0, z: 0 }, heading: 0 },
    segments: [{ kind: 'straight', length: 200, grade: 0, bank: 0, width: 7 }],
    surface,
  };
  const scenario: Scenario = {
    ...tinyScenario,
    roads: [road],
    terrain: { seed: 7, extent: 30, snowbankHeight: 0.6, surface: 'packedSnow', bridges: [] },
    surfacePatches: [],
    objects,
    scenery: { shaded: [] },
  };
  const result = validateScenario(scenario);
  if (!result.ok) throw new Error(JSON.stringify(result.errors));
  return scenario;
}

function start(speed: number, offset = 0, relativeHeading = 0): StartState {
  return { ...tinyScenario.start, station: 5, offset, relativeHeading, speed };
}

interface Run {
  world: RapierWorld;
  vehicle: Vehicle;
  events: CollisionEvent[];
  /** Copies of the state after every step. */
  states: VehicleState[];
}

const worlds: RapierWorld[] = [];

async function setUp(scenario: Scenario, startState: StartState): Promise<Run> {
  const world = await createRapierWorld(scenario);
  worlds.push(world);
  const vehicle = placeVehicle(
    SEDAN,
    startState,
    world.geometries,
    world.ground,
    createDriverAids(SEDAN),
  );
  world.collisions.reset(vehicle);
  return { world, vehicle, events: [], states: [] };
}

/** Steps the car as the worker loop does: vehicle step, then the body's collisions. */
function drive(run: Run, seconds: number, input: DriverInput = NEUTRAL): void {
  const steps = Math.round(seconds / VEHICLE_STEP);
  for (let i = 0; i < steps; i++) {
    stepVehicle(run.vehicle, input, VEHICLE_STEP, run.world.ground);
    run.world.collisions.resolve(run.vehicle, (e) => run.events.push(e));
    run.states.push(structuredClone(run.vehicle.state));
  }
}

/** A bottom corner of the body box (the sills, below the top of every object), world frame. */
function boxPoint(state: VehicleState, forward: number, left: number): Vec3 {
  const c = SEDAN_BODY_BOX.centre;
  const h = SEDAN_BODY_BOX.halfExtents;
  return vehicleToWorldPosition(state.position, state.orientation, {
    x: c.x + forward * h.x,
    y: c.y + left * h.y,
    z: c.z - h.z,
  });
}

beforeAll(async () => {
  await loadRapier();
});

afterAll(() => {
  for (const w of worlds) w.free();
});

describe('a car at 100 km/h into a stopped car across the road', () => {
  // The stopped car's side faces the driver: a wall 4.8 m wide and 1.45 m high.
  const wallStation = 60;
  const wallFaceZ = -(wallStation - STOPPED_CAR_SIZE.width / 2);
  const across: ScenarioObject = {
    kind: 'stoppedCar',
    road: 'main',
    station: wallStation,
    offset: 0,
    relativeHeading: Math.PI / 2,
  };

  it('stops at the wall without passing through it, at any step', async () => {
    const run = await setUp(straightScenario([across]), start(kmhToMs(100)));
    drive(run, 4);
    let deepest = Infinity;
    for (const s of run.states) {
      for (const left of [-1, 1]) deepest = Math.min(deepest, boxPoint(s, 1, left).z);
    }
    // The nose reaches the wall's face (within the margin) and never goes past it.
    expect(deepest).toBeGreaterThan(wallFaceZ - 1e-3);
    expect(deepest).toBeLessThan(wallFaceZ + 2 * CONTACT_MARGIN);
    // The car rebounds, then never moves toward the wall again at more than a crawl.
    const hit = run.states.findIndex((s) => s.collision);
    expect(hit).toBeGreaterThan(0);
    const after = run.states[hit] as VehicleState;
    expect(after.velocityWorld.z).toBeGreaterThan(0);
    expect(after.velocityWorld.z).toBeLessThan(kmhToMs(100) * 0.25);
    for (const s of run.states.slice(hit)) expect(s.velocityWorld.z).toBeGreaterThan(-0.5);
  });

  it('reports one collision event with its time, position, speed, normal and object', async () => {
    const run = await setUp(straightScenario([across]), start(kmhToMs(100)));
    drive(run, 4);
    expect(run.events).toHaveLength(1);
    const e = run.events[0] as CollisionEvent;
    const hit = run.states.findIndex((s) => s.collision);
    const atHit = run.states[hit] as VehicleState;
    const before = run.states[hit - 1] as VehicleState;
    expect(e.step).toBe(atHit.step);
    expect(e.time).toBe(atHit.time);
    expect(e.object).toBe('stoppedCar');
    expect(e.objectIndex).toBe(0);
    // On the wall's face, at the car's width, between the sills and the wall's top.
    expect(e.position.z).toBeCloseTo(wallFaceZ, 1);
    expect(Math.abs(e.position.x)).toBeLessThanOrEqual(SEDAN_BODY_BOX.halfExtents.y + 1e-3);
    expect(e.position.y).toBeGreaterThan(0.2);
    expect(e.position.y).toBeLessThan(STOPPED_CAR_SIZE.height + 1e-3);
    expect(e.normal.z).toBeCloseTo(1, 3);
    // Speed just before the hit: 100 km/h less the drag and rolling resistance of the run-up.
    expect(e.speed).toBeCloseTo(before.speed, 2);
    expect(e.speed).toBeGreaterThan(kmhToMs(95));
    expect(e.impactSpeed).toBeGreaterThan(kmhToMs(95));
    expect(e.impactSpeed).toBeLessThanOrEqual(e.speed + 1e-9);
  });

  it('gives the same trajectory and events in two runs (determinism)', async () => {
    const a = await setUp(straightScenario([across]), start(kmhToMs(100)));
    const b = await setUp(straightScenario([across]), start(kmhToMs(100)));
    drive(a, 3);
    drive(b, 3);
    expect(b.events).toEqual(a.events);
    expect(b.states).toEqual(a.states);
  });
});

describe('the sweep', () => {
  it('catches a guard rail the body would jump over in one step, whatever the speed', async () => {
    // A rail across the road would be a wall; here the body is moved 1.5 m sideways in one step
    // (1500 m/s) through a 0.2 m rail beside it.
    const rail: ScenarioObject = {
      kind: 'guardRail',
      road: 'main',
      stationStart: 0,
      stationEnd: 30,
      offset: -2,
    };
    const run = await setUp(straightScenario([rail]), start(0, 0));
    const faceX = 2 - GUARD_RAIL_SIZE.thickness / 2;
    expect(boxPoint(run.vehicle.state, 1, -1).x).toBeLessThan(faceX);
    run.vehicle.displaceBody({ x: 1.5, y: 0, z: 0 });
    run.vehicle.body.velocity.x = 1500;
    const touched = run.world.collisions.resolve(run.vehicle, (e) => run.events.push(e));
    expect(touched).toBe(true);
    expect(run.events).toHaveLength(1);
    const side = boxPoint(run.vehicle.state, 1, -1).x;
    expect(side).toBeLessThan(faceX + 1e-3);
    expect(side).toBeGreaterThan(faceX - 2 * CONTACT_MARGIN);
    expect(run.vehicle.state.velocityWorld.x).toBeLessThanOrEqual(0);
  });
});

describe('a glancing contact with a guard rail', () => {
  // The rail along the right edge of the paved road, its face 3.3 m right of the centreline.
  const railOffset = -3.4;
  const railFaceX = -railOffset - GUARD_RAIL_SIZE.thickness / 2;
  const rail: ScenarioObject = {
    kind: 'guardRail',
    road: 'main',
    stationStart: 10,
    stationEnd: 190,
    offset: railOffset,
  };

  it('redirects the car along the rail instead of stopping it', async () => {
    // 80 km/h, 5° to the right of the road, hands off the wheel.
    const angle = (5 * Math.PI) / 180;
    const run = await setUp(straightScenario([rail]), start(kmhToMs(80), 0, -angle));
    drive(run, 3);
    // The corner strikes, the rear swings in; later, hands still off, the car drifts back onto
    // the rail and touches it again.
    expect(run.events.length).toBeGreaterThan(0);
    expect(run.events.every((ev) => ev.object === 'guardRail')).toBe(true);
    const e = run.events[0] as CollisionEvent;
    expect(e.normal.x).toBeLessThan(-0.99);
    // The closing speed is the sideways part of the motion, a fraction of the speed.
    expect(e.impactSpeed).toBeLessThan(e.speed * 0.25);
    const hit = run.states.findIndex((s) => s.collision);
    const before = run.states[hit - 1] as VehicleState;
    let widest = -Infinity;
    for (const s of run.states) {
      for (const fwd of [-1, 1]) widest = Math.max(widest, boxPoint(s, fwd, -1).x);
    }
    // Never through the rail.
    expect(widest).toBeLessThan(railFaceX + 1e-3);
    // Still going, along the rail: most of the speed kept, no longer closing on it.
    const end = run.states.at(-1) as VehicleState;
    expect(end.speed).toBeGreaterThan(before.speed * 0.7);
    expect(-end.velocityWorld.z).toBeGreaterThan(before.speed * 0.7);
    expect(end.velocityWorld.x).toBeLessThan(0.3);
  });
});

describe('a cone', () => {
  const cone: ScenarioObject = { kind: 'cone', road: 'main', station: 40, offset: 0 };

  it('is knocked away at 50 km/h: an event, a small loss of speed, then gone until a reset', async () => {
    const run = await setUp(straightScenario([cone]), start(kmhToMs(50)));
    drive(run, 3);
    expect(run.events).toHaveLength(1);
    const e = run.events[0] as CollisionEvent;
    expect(e.object).toBe('cone');
    expect(e.position.y).toBeLessThan(CONE_SIZE.height + 1e-3);
    const hit = run.states.findIndex((s) => s.collision);
    const before = run.states[hit - 1] as VehicleState;
    const after = run.states[hit] as VehicleState;
    expect(after.speed).toBeLessThan(before.speed);
    expect(after.speed).toBeGreaterThan(before.speed * 0.98);
    // One step of contact: the car drives on through where the cone stood.
    expect(run.states.filter((s) => s.collision)).toHaveLength(1);
    expect(-(run.states.at(-1) as VehicleState).position.z).toBeGreaterThan(40 + 3);

    // A reset puts the cone back: the same run hits it again, at the same step.
    const again = placeVehicle(
      SEDAN,
      start(kmhToMs(50)),
      run.world.geometries,
      run.world.ground,
      createDriverAids(SEDAN),
    );
    run.world.collisions.reset(again);
    const second: Run = { ...run, vehicle: again, events: [], states: [] };
    drive(second, 3);
    expect(second.events).toEqual(run.events);
  });
});
