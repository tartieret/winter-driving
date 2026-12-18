/**
 * The training area (issue #36; docs/spec.md, section 6.2) driven through its Rapier world, as the
 * worker drives it (./harness/scenarioDrive.ts): the car can drive every part, and the parts the
 * drills rely on behave as the validation worlds the targets were checked on.
 *
 * - **Every part:** a closed-loop test driver laps the whole loop at 40 km/h with all aids on,
 *   through the pad, the lane change around the cones, both 100 m curves, up and down the hill and
 *   across the loop's seam. With the run rules' "left the road" and "collision" conditions on, the
 *   run never ends, every wheel stays on the ground, and the car crosses every line on its way.
 * - **Pad, V3** (spec 11; Auto Bild 2024 winter tire test, snow 50 to 0 km/h in 29.1 to 30.9 m;
 *   ICBC: at least twice the normal braking distance): the two drill 1 runs, each braking with ABS
 *   at its stop line from 50 km/h, stop in 27 to 33 m on the snow lane (V2), and the snow distance
 *   is 2 to 3.5 times the dry one.
 * - **Hill, V10 and V12** (spec 11; concept drill 4): from drill 4's start, in the middle of the
 *   8 % climb, the car braked at 0.5 settles at the pitch it has on the validation grade, moves off
 *   uphill with gentle throttle (0.3) and TCS on, and holds still with the brake at 0.5 for 60 s
 *   (V12: drift under 1 cm, speed under 1 mm/s, every step).
 * - **Curve, V6 to V9 circle** (spec 11): at drill 6's speed on the first arc, the car needs the
 *   lateral acceleration and the steering it needs on the validation circle at the same speed; at
 *   drill 5's start speed (75 km/h, 0.44 g needed, above V6's 0.40 g ceiling) held on the first
 *   curve, the front axle saturates (first, V7), so drill 5 produces understeer with any
 *   calibration that passes V6.
 */

import { describe, expect, it } from 'vitest';
import { createDriverAids } from '../../src/physics/aids/driverAids';
import type { AidSwitches, DriverInput, Vec3, VehicleState } from '../../src/physics/types';
import { GRAVITY } from '../../src/physics/units';
import { SEDAN } from '../../src/physics/vehicles/sedan';
import { buildRoadGeometry, sampleRoad, stationAt } from '../../src/scenarios/geometry';
import {
  TRAINING_CURVE_RADIUS,
  TRAINING_LANES,
  TRAINING_STARTS,
  TRAINING_STATIONS,
  trainingAreaScenario,
  type TrainingStartKey,
} from '../../src/scenarios/trainingArea';
import type { Scenario, StartState } from '../../src/scenarios/types';
import {
  AIDS_ON,
  circlePad,
  grade,
  holdSpeed,
  type InputSource,
  pathDriver,
  RoadPath,
  driveScenario,
  runManoeuvre,
  timeline,
} from './harness';

/** The area with the car at `start`, ending on "left the road" or a collision. */
function guarded(start: StartState): Scenario {
  const scenario = trainingAreaScenario(start);
  scenario.run.endConditions = [
    { kind: 'leftRoad', outcome: 'failed' },
    { kind: 'collision', outcome: 'failed' },
  ];
  return scenario;
}

const geometry = buildRoadGeometry(trainingAreaScenario().roads[0] as Scenario['roads'][number]);
const S = TRAINING_STATIONS;

/** Hermite smoothstep from 0 at a to 1 at b. */
function smooth(x: number, a: number, b: number): number {
  const u = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return u * u * (3 - 2 * u);
}

describe('training area: the car can drive every part (issue #36)', () => {
  it('laps the whole loop at 40 km/h on the paving, around the cones, without a collision', async () => {
    const markers = trainingAreaScenario().markers;
    const laneBrake = markers.find((m) => m.id === 'lane-brake')?.station ?? NaN;
    const right = -2;
    // Right of the centreline, except a lane change to the left lane around the cones that close
    // the right lane 35 m past the braking line.
    const offset = (s: number) =>
      right +
      (TRAINING_LANES.laneRight * -1 - right) *
        (smooth(s, laneBrake - 40, laneBrake) - smooth(s, laneBrake + 50, laneBrake + 110));
    const path = new RoadPath(geometry, offset);
    const target = 40 / 3.6;
    const input = pathDriver({ path, base: holdSpeed(() => target, AIDS_ON) });
    let distance = 0;
    let worstEdgeMargin = Infinity;
    let worstPathError = 0;
    let airborne = 0;
    let lastStation = 0;
    let passedSeam = false;
    const run = await driveScenario({
      scenario: guarded(TRAINING_STARTS.freeDrive),
      input,
      duration: 220,
      onStep: (state) => {
        distance += state.speed * 0.001;
        if (state.wheels.some((w) => !w.inContact)) airborne++;
        if (state.step % 10 !== 0) return;
        const at = stationAt(geometry, state.position);
        const sample = sampleRoad(geometry, at.station);
        // The car's half-width is 0.9 m: keep the body inside the paved edges.
        worstEdgeMargin = Math.min(worstEdgeMargin, sample.width / 2 - Math.abs(at.offset) - 0.9);
        // The test driver lags its path through the lane change and settles after it: judge it elsewhere.
        const changing = at.station > laneBrake - 40 && at.station < laneBrake + 150;
        if (distance > 30 && !changing)
          worstPathError = Math.max(worstPathError, Math.abs(at.offset - offset(at.station)));
        if (lastStation > S.loopEnd - 50 && at.station < 50) passedSeam = true;
        lastStation = at.station;
      },
      until: () => passedSeam && lastStation > 40,
    });
    expect(run.endReason).toBeNull();
    expect(run.objectsHit).toEqual([]);
    expect(passedSeam).toBe(true);
    expect(distance).toBeGreaterThan(S.loopEnd);
    expect(airborne).toBe(0);
    expect(worstEdgeMargin).toBeGreaterThan(0.5);
    expect(worstPathError).toBeLessThan(1);
    // Every line on the right side of the pad's centre and across the other parts, in order.
    expect(run.markersCrossed).toEqual([
      'pad-brake-snow',
      'lane-brake',
      'lane-clear',
      'curve-entry',
      'curve-exit',
      'climb-foot',
      'climb-top',
    ]);
  }, 60_000); // a full lap of about 160 s at the 1 ms step, through Rapier
});

interface Stop {
  /** Speed when the brake went on, m/s. */
  brakeSpeed: number;
  /** Distance from there to the stop, scaled to a brake speed of exactly 50 km/h, m. */
  distance: number;
  /** Surfaces under the wheels while braking. */
  surfaces: Set<string>;
}

/**
 * A drill 1 run: hold 50 km/h on the start's lane, then full brake with ABS from the stop line on,
 * steering held on the lane by the test driver.
 */
async function drill1Stop(key: TrainingStartKey, markerId: string): Promise<Stop> {
  const start = TRAINING_STARTS[key];
  const line = trainingAreaScenario().markers.find((m) => m.id === markerId)?.station ?? NaN;
  const path = new RoadPath(geometry, start.offset);
  const driver = pathDriver({ path, base: timeline([], AIDS_ON), speed: () => 50 / 3.6 });
  let braking = false;
  let from: Vec3 | null = null;
  let brakeSpeed = 0;
  const surfaces = new Set<string>();
  const input: InputSource = {
    reset: () => driver.reset(),
    sample(state: Readonly<VehicleState>, out: DriverInput) {
      driver.sample(state, out);
      if (!braking && path.station >= line) {
        braking = true;
        from = { ...state.position };
        brakeSpeed = state.speed;
      }
      if (braking) {
        out.throttle = 0;
        out.brake = 1;
        for (const w of state.wheels) surfaces.add(w.surface);
      }
    },
  };
  const run = await driveScenario({
    scenario: guarded(start),
    input,
    duration: 20,
    until: (state) => braking && state.speed < 0.05,
  });
  expect(run.endReason).toBeNull();
  const p = run.vehicle.state.position;
  const a = from as Vec3 | null;
  if (a === null) throw new Error('the car never reached the stop line');
  // The test driver's speed hold leaves the car within 1 km/h of 50 km/h at the line (checked
  // below): scale the distance to exactly 50 km/h (a stop at constant deceleration goes with v²).
  const scale = (50 / 3.6 / brakeSpeed) ** 2;
  return { brakeSpeed, distance: Math.hypot(p.x - a.x, p.z - a.z) * scale, surfaces };
}

describe('training area: the pad behaves as the validation pad (V2, V3)', () => {
  it('stops in 27 to 33 m on the snow lane and 2 to 3.5 times farther than on the dry strip', async () => {
    const dry = await drill1Stop('drill1Dry', 'pad-brake-dry');
    const snow = await drill1Stop('drill1Snow', 'pad-brake-snow');
    for (const stop of [dry, snow]) expect(Math.abs(stop.brakeSpeed * 3.6 - 50)).toBeLessThan(1);
    expect([...dry.surfaces]).toEqual(['dryAsphalt']);
    expect([...snow.surfaces]).toEqual(['packedSnow']);
    expect(snow.distance).toBeGreaterThanOrEqual(27);
    expect(snow.distance).toBeLessThanOrEqual(33);
    const ratio = snow.distance / dry.distance;
    expect(ratio).toBeGreaterThanOrEqual(2);
    expect(ratio).toBeLessThanOrEqual(3.5);
  });
});

describe('training area: the hill behaves as the validation grade (V10, V12)', () => {
  const start = TRAINING_STARTS.drill4;

  it('settles the car at the pitch it has on the 8 % validation grade', async () => {
    // Both braked at 0.5 for 2 s, so the body has settled on its springs before the comparison.
    const brake = () => timeline([{ at: 0, set: { brake: 0.5 } }], AIDS_ON);
    const onArea = await driveScenario({ scenario: guarded(start), input: brake(), duration: 2 });
    const onGrade = runManoeuvre({ world: grade('packedSnow'), input: brake(), duration: 2 });
    expect(Math.abs(onArea.vehicle.state.pitch - onGrade.vehicle.state.pitch)).toBeLessThan(1e-3);
    expect(Math.abs(onArea.vehicle.state.pitch)).toBeGreaterThan(0.07);
  });

  it('moves off uphill with gentle throttle and TCS on (V10)', async () => {
    const aids: AidSwitches = { abs: true, tcs: true, esc: true };
    const path = new RoadPath(geometry, start.offset);
    const run = await driveScenario({
      scenario: guarded(start),
      input: pathDriver({ path, base: timeline([{ at: 0, set: { throttle: 0.3 } }], aids) }),
      duration: 6,
    });
    expect(run.endReason).toBeNull();
    expect(path.station - start.station).toBeGreaterThan(5);
    expect(run.vehicle.state.velocity.x).toBeGreaterThan(1);
  });

  it('holds still with the brake at 0.5 for 60 s: drift under 1 cm, speed under 1 mm/s throughout (V12)', async () => {
    // As V12 (tests/validation/standstill.test.ts): settled with the brake held, every 1 ms step.
    const held = await holdOnHill(0.5, 60);
    expect(held.endReason).toBeNull();
    expect(held.steps).toBe(60_000);
    expect(held.maxDisplacement).toBeLessThan(0.01);
    expect(held.maxSpeed).toBeLessThan(0.001);
  }, 120_000);

  it('V12 companion: from the worker placement (brakes released at start), drifts under 1 cm', async () => {
    // The worker settles the car with the brakes released (src/worker/placement.ts), so it creeps
    // for the few milliseconds the brake pressure takes to build, then holds.
    const held = await holdOnHill(undefined, 10);
    expect(held.endReason).toBeNull();
    expect(held.maxDisplacement).toBeLessThan(0.01);
  });
});

/** Drill 4's start, brake 0.5 held for `duration` s: largest drift, m, and speed, m/s. */
async function holdOnHill(startBrake: number | undefined, duration: number) {
  let first: Vec3 | undefined;
  let maxDisplacement = 0;
  let maxSpeed = 0;
  const run = await driveScenario({
    scenario: guarded(TRAINING_STARTS.drill4),
    input: timeline([{ at: 0, set: { brake: 0.5 } }], AIDS_ON),
    duration,
    ...(startBrake === undefined ? {} : { startBrake }),
    onStep: (state) => {
      first ??= { ...state.position };
      const p = state.position;
      maxDisplacement = Math.max(
        maxDisplacement,
        Math.hypot(p.x - first.x, p.y - first.y, p.z - first.z),
      );
      maxSpeed = Math.max(maxSpeed, state.speed);
    },
  });
  return { ...run, maxDisplacement, maxSpeed };
}

describe('training area: the curve behaves as the validation circle (V6 to V9)', () => {
  it('needs the same lateral acceleration and steering at drill 6 speed as the 100 m circle', async () => {
    const speed = TRAINING_STARTS.drill6.speed;
    const aids = TRAINING_STARTS.drill6.aids;
    // On the area: hold the speed and the centreline; average over 80 m of the arc's middle.
    const path = new RoadPath(geometry, 0);
    const area = { aLat: 0, wheel: 0, n: 0 };
    await driveScenario({
      scenario: guarded(TRAINING_STARTS.drill6),
      input: pathDriver({ path, base: timeline([], aids), speed: () => speed }),
      duration: 30,
      onStep: (state) => {
        if (path.station < S.curve1ArcStart + 100 || path.station > S.curve1ArcStart + 180) return;
        area.aLat += state.acceleration.y;
        area.wheel += state.roadWheelAngle;
        area.n++;
      },
      until: () => path.station > S.curve1ArcStart + 180,
    });
    // On the circle: the same speed, averaged over 5 s once the driver has settled (10 s).
    const world = circlePad('packedSnow', TRAINING_CURVE_RADIUS);
    const circle = runManoeuvre({
      world,
      input: pathDriver({
        path: world.path as NonNullable<typeof world.path>,
        base: timeline([], aids),
        speed: () => speed,
      }),
      speed,
      aids: createDriverAids(SEDAN),
      duration: 15,
    });
    const tr = circle.trace;
    const from = tr.t.findIndex((t) => t >= 10);
    const mean = (xs: readonly number[]) =>
      xs.slice(from).reduce((sum, x) => sum + x, 0) / (xs.length - from);
    const circleALat = mean(tr.aLat);
    const circleWheel = mean(tr.roadWheelAngle);

    expect(area.n).toBeGreaterThan(1000);
    const areaALat = area.aLat / area.n;
    const areaWheel = area.wheel / area.n;
    // v²/R at the drill's speed, about 0.24 g.
    expect(areaALat / (speed ** 2 / TRAINING_CURVE_RADIUS)).toBeCloseTo(1, 1);
    expect(areaALat / GRAVITY).toBeGreaterThan(0.2);
    expect(Math.abs(areaALat / circleALat - 1)).toBeLessThan(0.02);
    expect(Math.abs(areaWheel / circleWheel - 1)).toBeLessThan(0.05);
  });

  it('saturates the front axle first at drill 5 start speed held on the first curve (V6, V7)', async () => {
    // 75 km/h needs 0.44 g on the 100 m arc, above V6's 0.40 g ceiling on snow: with any
    // calibration that passes V6, the front cannot hold the curve at that speed (V7: front first).
    const start = TRAINING_STARTS.drill5;
    const speed = start.speed;
    expect(speed ** 2 / TRAINING_CURVE_RADIUS / GRAVITY).toBeGreaterThan(0.4);
    const path = new RoadPath(geometry, 0);
    let front: number | undefined;
    let rear: number | undefined;
    let t = 0;
    await driveScenario({
      scenario: trainingAreaScenario(start),
      input: pathDriver({ path, base: timeline([], start.aids), speed: () => speed }),
      duration: 20,
      onStep: (state) => {
        t += 0.001;
        if (path.station < S.curve1Start || path.station > S.curve1ArcEnd) return;
        if (front === undefined && state.frontFrictionUse >= 0.99) front = t;
        if (rear === undefined && state.rearFrictionUse >= 0.99) rear = t;
      },
      until: () => path.station > S.curve1ArcEnd || front !== undefined,
    });
    expect(front).toBeDefined();
    if (rear !== undefined) expect(front as number).toBeLessThan(rear);
  });
});
