import { describe, expect, it } from 'vitest';
import { createVehicleState, VEHICLE_STEP } from '../../../src/physics/vehicle';
import { SEDAN } from '../../../src/physics/vehicles/sedan';
import type { VehicleState } from '../../../src/physics/types';
import { pathDriver } from './driver';
import {
  AIDS_ON,
  speedAtMost,
  steerForRoadWheelAngle,
  steerForSteeringWheelDeg,
  timeline,
} from './inputs';
import { headingChange, maxAbs } from './metrics';
import { neutralInput, runManoeuvre } from './runner';
import type { CirclePath } from './worlds';
import { circlePad, flatPad, grade, headingForward, LinePath } from './worlds';

/** A bare state at time t with a given speed, for driving the timeline by hand. */
function stateAt(t: number, speed = 0): VehicleState {
  const s = createVehicleState();
  s.time = t;
  s.speed = speed;
  return s;
}

describe('input timeline', () => {
  it('ramps each channel from its value at the phase start to the target', () => {
    const tl = timeline([
      { at: 1, set: { throttle: 1 }, ramp: 2 },
      { at: 2, set: { throttle: 0, brake: 0.6 }, ramp: 0.5 },
    ]);
    tl.reset();
    const out = neutralInput();
    const sample = (t: number) => {
      tl.sample(stateAt(t), out);
      return { ...out };
    };
    expect(sample(0)).toMatchObject({ throttle: 0, brake: 0 });
    expect(sample(1).throttle).toBeCloseTo(0, 12);
    expect(sample(1.5).throttle).toBeCloseTo(0.25, 12);
    // Phase 2 starts at 2 s from the 0.5 the first ramp had reached.
    expect(sample(2).throttle).toBeCloseTo(0.5, 12);
    expect(sample(2.25)).toMatchObject({ throttle: 0.25, brake: 0.3 });
    expect(sample(3)).toMatchObject({ throttle: 0, brake: 0.6 });
  });

  it('starts a phase on a condition, in order, and remembers when', () => {
    const tl = timeline(
      [
        { label: 'brake', when: speedAtMost(10), set: { brake: 1 } },
        { label: 'release', at: 0, when: speedAtMost(0.01), set: { brake: 0 }, handbrake: true },
      ],
      AIDS_ON,
    );
    tl.reset();
    const out = neutralInput();
    tl.sample(stateAt(0, 5), out); // phase 1 starts; phase 2 is checked only after it
    expect(out.brake).toBe(1);
    expect(tl.startTime('brake')).toBe(0);
    expect(tl.startTime('release')).toBeUndefined();
    tl.reset();
    tl.sample(stateAt(0, 12), out);
    expect(out).toMatchObject({ brake: 0, handbrake: false, aids: AIDS_ON });
    tl.sample(stateAt(0.4, 9.9), out);
    expect(out.brake).toBe(1);
    expect(tl.startTime('brake')).toBe(0.4);
    tl.sample(stateAt(3, 0), out);
    expect(out).toMatchObject({ brake: 0, handbrake: true });
    expect(tl.startTime('release')).toBe(3);
  });

  it('converts steering wheel and road-wheel angles to the normalised steer', () => {
    // Full lock: 35° at the road wheels, 525° at the steering wheel (spec 4.4).
    expect(steerForSteeringWheelDeg(525)).toBeCloseTo(1, 12);
    expect(steerForSteeringWheelDeg(-90)).toBeCloseTo(-90 / 525, 12);
    expect(steerForRoadWheelAngle(SEDAN.maxRoadWheelAngle / 2)).toBeCloseTo(0.5, 12);
  });
});

describe('test worlds', () => {
  it('puts the car on the circle, tangent to it, with no error', () => {
    for (const direction of ['left', 'right'] as const) {
      const world = circlePad('packedSnow', 100, direction);
      const path = world.path as CirclePath;
      const e = path.error(world.start.position, world.start.heading, {
        offsetRight: 0,
        headingError: 0,
        curvature: 0,
      });
      expect(e.offsetRight).toBeCloseTo(0, 12);
      expect(e.headingError).toBeCloseTo(0, 12);
      expect(e.curvature).toBeCloseTo(direction === 'left' ? 0.01 : -0.01, 12);
    }
  });

  it('signs the path errors so that + asks for left steering', () => {
    const path = circlePad('dryAsphalt').path as CirclePath; // left circle, centre at x = -100
    const e = { offsetRight: 0, headingError: 0, curvature: 0 };
    // 1 m outside a left circle (world +X at the start) is 1 m right of the path.
    path.error({ x: 1, y: 0, z: 0 }, 0, e);
    expect(e.offsetRight).toBeCloseTo(1, 12);
    // Heading 0.1 rad to the right of the tangent: the path is to the left.
    path.error({ x: 0, y: 0, z: 0 }, -0.1, e);
    expect(e.headingError).toBeCloseTo(0.1, 12);
    // A quarter of the way round (heading +90°, at x = -100, z = -100) the car is on the path.
    path.error({ x: -100, y: 0, z: -100 }, Math.PI / 2, e);
    expect(e.offsetRight).toBeCloseTo(0, 9);
    expect(e.headingError).toBeCloseTo(0, 12);

    const line = new LinePath({ x: 0, y: 0, z: 0 }, 0);
    const left = headingForward(Math.PI / 2);
    line.error({ x: 2 * left.x, y: 0, z: 2 * left.z }, 0, e);
    expect(e.offsetRight).toBeCloseTo(-2, 12);
  });

  it('settles the car on the 8 % grade facing uphill', () => {
    const run = runManoeuvre({
      world: grade('packedSnow'),
      input: timeline([], { abs: false, tcs: false, esc: false }),
      startBrake: 0.5,
      duration: 0,
    });
    expect(run.steps).toBe(0);
    expect(run.trace.t).toEqual([0]);
    // Nose up by the grade (ISO 8855 pitch: + nose down).
    expect(run.vehicle.state.pitch).toBeCloseTo(-Math.atan(0.08), 2);
  });
});

describe('runner', () => {
  it('runs at the production step, records the start and stops on its condition', () => {
    const run = runManoeuvre({
      world: flatPad('dryAsphalt'),
      input: timeline([{ at: 0.2, set: { brake: 1 } }]),
      speed: 10,
      duration: 10,
      until: speedAtMost(0.01),
      recordEvery: 10,
    });
    const { trace } = run;
    expect(run.stopped).toBe(true);
    expect(trace.t[0]).toBe(0);
    expect(trace.speed[0]).toBeCloseTo(10, 9);
    expect((trace.t[1] as number) - (trace.t[0] as number)).toBeCloseTo(10 * VEHICLE_STEP, 9);
    expect(trace.t.at(-1)).toBeCloseTo(run.steps * VEHICLE_STEP, 9);
    expect(trace.speed.at(-1)).toBeLessThanOrEqual(0.01);
    // The brake is held from 0.2 s on: the sample at 0.2 s carries it.
    const i = trace.t.findIndex((s) => s >= 0.2 - 1e-9);
    expect(trace.brake[i - 1]).toBe(0);
    expect(trace.brake[i]).toBe(1);
  });

  it('gives the same trace for the same options (deterministic)', () => {
    const options = () => ({
      world: flatPad('packedSnow'),
      input: timeline([
        { at: 0.5, set: { steer: 0.2 }, ramp: 0.3 },
        { at: 2, set: { brake: 0.4 } },
      ]),
      speed: 15,
      duration: 4,
      probes: { flLoad: (s: Readonly<VehicleState>) => s.wheels[0].load },
    });
    const a = runManoeuvre(options()).trace;
    const b = runManoeuvre(options()).trace;
    expect(b).toEqual(a);
    expect(a.extra['flLoad']?.length).toBe(a.t.length);
    expect(headingChange(a)).toBeGreaterThan(0); // steered left, turned left
  });
});

describe('test driver (closed loop, tests only)', () => {
  it('holds the 100 m circle at a steady speed on snow', () => {
    // 12 m/s on 100 m is 0.15 g, well inside snow's grip: the driver keeps the car on the line.
    const world = circlePad('packedSnow');
    const path = world.path as CirclePath;
    const driver = pathDriver({ path, base: timeline([]), speed: () => 12 });
    const run = runManoeuvre({ world, input: driver, speed: 12, duration: 20, recordEvery: 10 });
    const { trace } = run;
    const radialError = trace.x.map(
      (x, i) => path.distance({ x, y: 0, z: trace.z[i] as number }) - path.radius,
    );
    expect(maxAbs(trace, radialError)).toBeLessThan(0.2);
    expect(maxAbs(trace, radialError, 10)).toBeLessThan(0.02);
    expect(trace.speed.at(-1)).toBeCloseTo(12, 1);
    // 20 s at 12 m/s on 100 m: 2.4 rad of heading.
    expect(headingChange(trace)).toBeCloseTo(2.4, 1);
  });

  it('lets go and holds the steering wheel once released', () => {
    const world = circlePad('dryAsphalt');
    const driver = pathDriver({
      path: world.path as CirclePath,
      base: timeline([{ at: 3, set: { throttle: 0 } }]),
      speed: () => 15,
      release: (s) => s.time >= 3 - 1e-9,
    });
    const run = runManoeuvre({ world, input: driver, speed: 15, duration: 5 });
    expect(driver.releasedAt).toBeCloseTo(3, 9);
    const { trace } = run;
    const i = trace.t.findIndex((s) => s >= 3 - 1e-9);
    const held = trace.steer[i] as number;
    expect(held).toBeGreaterThan(0);
    expect(trace.steer.slice(i).every((s) => s === held)).toBe(true);
    expect(trace.throttle.slice(i).every((s) => s === 0)).toBe(true);
  });

  it('with releaseRamp, moves the pedals from its last values to the base input over that time', () => {
    const world = circlePad('dryAsphalt');
    const driver = pathDriver({
      path: world.path as CirclePath,
      base: timeline([{ at: 3, set: { throttle: 0, brake: 0.3 } }]),
      speed: () => 15,
      release: (s) => s.time >= 3 - 1e-9,
      releaseRamp: 0.1,
    });
    const { trace } = runManoeuvre({ world, input: driver, speed: 15, duration: 3.3 });
    const i = trace.t.findIndex((s) => s >= 3 - 1e-9);
    const before = trace.throttle[i - 1] as number;
    expect(before).toBeGreaterThan(0.05);
    const half = trace.t.findIndex((s) => s >= 3.05 - 1e-9);
    expect(trace.throttle[half]).toBeCloseTo(before / 2, 2);
    expect(trace.brake[half]).toBeCloseTo(0.15, 2);
    const end = trace.t.findIndex((s) => s >= 3.101 - 1e-9);
    expect(trace.throttle.slice(end).every((s) => s === 0)).toBe(true);
    expect(trace.brake.slice(end).every((s) => s === 0.3)).toBe(true);
  });
});
