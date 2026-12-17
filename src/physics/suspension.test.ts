import { describe, expect, it } from 'vitest';
import { RigidBody } from './body';
import {
  eulerFromOrientation,
  orientationFromEuler,
  vehicleToWorldPosition,
  vehicleToWorldVector,
} from './frames';
import { FlatGround, PlaneGround, type GroundQuery } from './ground';
import { copyQuat, lengthVec3, vec3 } from './math';
import { MIN_CONTACT_COSINE, Suspension } from './suspension';
import type { Vec3 } from './types';
import { GRAVITY } from './units';
import { deriveChassis, type Chassis, type VehicleParams } from './vehicles/params';
import { SEDAN, SEDAN_CHASSIS } from './vehicles/sedan';

const DT = 0.001; // production step, s (spec 5)

interface Car {
  body: RigidBody;
  suspension: Suspension;
  chassis: Chassis;
  params: VehicleParams;
}

/** The car at rest on flat ground: level, centre of gravity at its static height. */
function makeCar(overrides: Partial<VehicleParams> = {}): Car {
  const params = { ...SEDAN, ...overrides };
  const chassis = deriveChassis(params);
  const body = new RigidBody(params.mass, chassis.inertia);
  body.position.y = params.cgHeight;
  return { body, suspension: new Suspension(chassis), chassis, params };
}

/** One step: suspension, optional extra forces, integration. */
function step(car: Car, ground: GroundQuery, extra?: (car: Car) => void): void {
  car.body.clearForces();
  car.suspension.update(car.body, ground);
  extra?.(car);
  car.body.integrate(DT);
}

function run(car: Car, ground: GroundQuery, seconds: number, extra?: (car: Car) => void): void {
  const n = Math.round(seconds / DT);
  for (let i = 0; i < n; i++) step(car, ground, extra);
}

const loads = (car: Car) => car.suspension.corners.map((c) => c.load);

/**
 * Applies a horizontal force at each contact point (ground level), as tires would, totalling
 * mass·acceleration along a vehicle-frame horizontal direction. Each corner takes its static share
 * of the weight, so the forces put no yaw moment on the body.
 */
function groundForce(accelVehicle: Vec3): (car: Car) => void {
  const f = vec3();
  return (car) => {
    // Direction in the world, flattened to the ground plane.
    vehicleToWorldVector(car.body.orientation, accelVehicle, f);
    f.y = 0;
    const len = lengthVec3(f);
    const total = car.params.mass * lengthVec3(accelVehicle);
    car.suspension.corners.forEach((c, i) => {
      const share = car.chassis.corners[i as 0].staticLoad / (car.params.mass * GRAVITY);
      const per = (total * share) / len;
      car.body.addForceAtPoint({ x: f.x * per, y: 0, z: f.z * per }, c.contactPoint);
    });
  };
}

describe('derived chassis', () => {
  it('places the axles from the 61 % front share', () => {
    expect(SEDAN_CHASSIS.cgToFrontAxle).toBeCloseTo(2.7 * 0.39, 12);
    expect(SEDAN_CHASSIS.cgToRearAxle).toBeCloseTo(2.7 * 0.61, 12);
  });

  it('sizes springs and dampers from the axle frequency and damping ratio', () => {
    const [fl, , rl] = SEDAN_CHASSIS.corners;
    const mFront = (1450 * 0.61) / 2;
    const mRear = (1450 * 0.39) / 2;
    expect(Math.sqrt(fl.springRate / mFront) / (2 * Math.PI)).toBeCloseTo(1.4, 12);
    expect(Math.sqrt(rl.springRate / mRear) / (2 * Math.PI)).toBeCloseTo(1.6, 12);
    expect(fl.damperRate / (2 * Math.sqrt(fl.springRate * mFront))).toBeCloseTo(0.3, 12);
    expect(rl.damperRate / (2 * Math.sqrt(rl.springRate * mRear))).toBeCloseTo(0.3, 12);
    // Static compression leaves bump travel.
    expect(fl.staticCompression).toBeLessThan(fl.bumpStopCompression);
    expect(rl.staticCompression).toBeLessThan(rl.bumpStopCompression);
  });

  it('splits the roll stiffness 60 % front with springs plus anti-roll bars', () => {
    const [fl, , rl] = SEDAN_CHASSIS.corners;
    const front = SEDAN_CHASSIS.springRollStiffnessFront + fl.antiRollBarRate * 1.57 ** 2;
    const rear = SEDAN_CHASSIS.springRollStiffnessRear + rl.antiRollBarRate * 1.56 ** 2;
    expect(front / (front + rear)).toBeCloseTo(0.6, 12);
    expect(front + rear).toBeCloseTo(SEDAN.rollStiffness, 6);
    expect(fl.antiRollBarRate).toBeGreaterThan(0);
    expect(rl.antiRollBarRate).toBeGreaterThan(0);
  });

  it('refuses a roll stiffness the springs alone exceed', () => {
    expect(() => deriveChassis({ ...SEDAN, rollStiffness: 50_000 })).toThrow(/roll stiffness/);
  });
});

describe('body and suspension at rest', () => {
  it('carries 61 % of the weight on the front axle within 1 %', () => {
    const car = makeCar();
    const ground = new FlatGround();
    run(car, ground, 3);
    const [fl, fr, rl, rr] = loads(car) as [number, number, number, number];
    const total = fl + fr + rl + rr;
    expect(total).toBeCloseTo(SEDAN.mass * GRAVITY, 3);
    expect(Math.abs((fl + fr) / total - 0.61)).toBeLessThan(0.61 * 0.01);
    expect(fl).toBeCloseTo(fr, 6);
    expect(rl).toBeCloseTo(rr, 6);
  });

  it('stays put on flat ground with no drift', () => {
    const car = makeCar();
    run(car, new FlatGround(), 10);
    expect(Math.abs(car.body.position.x)).toBeLessThan(1e-9);
    expect(Math.abs(car.body.position.y - SEDAN.cgHeight)).toBeLessThan(1e-6);
    expect(Math.abs(car.body.position.z)).toBeLessThan(1e-9);
    expect(lengthVec3(car.body.velocity)).toBeLessThan(1e-9);
    expect(lengthVec3(car.body.angularVelocity)).toBeLessThan(1e-9);
  });

  it('settles back to rest after a drop with some roll and pitch', () => {
    const car = makeCar();
    car.body.position.y += 0.05;
    orientationFromEuler(0.3, 0.02, -0.03, car.body.orientation);
    run(car, new FlatGround(), 8);
    const e = eulerFromOrientation(car.body.orientation);
    expect(lengthVec3(car.body.velocity)).toBeLessThan(1e-4);
    expect(lengthVec3(car.body.angularVelocity)).toBeLessThan(1e-4);
    expect(Math.abs(car.body.position.y - SEDAN.cgHeight)).toBeLessThan(1e-4);
    expect(Math.abs(e.pitch)).toBeLessThan(1e-5);
    expect(Math.abs(e.roll)).toBeLessThan(1e-5);
    expect(e.heading).toBeCloseTo(0.3, 3); // nothing turns it in yaw
    // On level ground the road pushes straight up: no sideways creep.
    expect(Math.hypot(car.body.position.x, car.body.position.z)).toBeLessThan(1e-9);
  });

  it('lifts a wheel off the ground with Fz = 0, never negative', () => {
    const car = makeCar();
    car.body.position.y += 0.4; // dropped from 40 cm: all four rays miss at first
    let minLoad = Infinity;
    let sawAirborne = false;
    run(car, new FlatGround(), 2, (c) => {
      for (const corner of c.suspension.corners) {
        minLoad = Math.min(minLoad, corner.load);
        if (!corner.inContact) {
          sawAirborne = true;
          expect(corner.load).toBe(0);
          expect(corner.compression).toBe(0);
        }
      }
    });
    expect(sawAirborne).toBe(true);
    expect(minLoad).toBe(0);
  });
});

describe('on a grade', () => {
  it('carries m·g·cos θ on the suspension and, with no tire forces yet, slides at g·sin θ', () => {
    const grade = 0.1; // 10 %, climbing toward the car's nose
    const theta = Math.atan(grade);
    const car = makeCar();
    // Nose up along the slope (negative ISO pitch), centre of gravity at its height along the normal.
    orientationFromEuler(0, -theta, 0, car.body.orientation);
    car.body.position.y = SEDAN.cgHeight / Math.cos(theta);
    run(car, PlaneGround.withGrade(grade), 3);
    const total = loads(car).reduce((s, x) => s + x, 0);
    expect(total / (SEDAN.mass * GRAVITY * Math.cos(theta))).toBeCloseTo(1, 3);
    // Down the slope is world +Z (and down).
    const a = car.body.acceleration;
    expect(Math.hypot(a.y, a.z) / (GRAVITY * Math.sin(theta))).toBeCloseTo(1, 3);
    expect(a.z).toBeGreaterThan(0);
    expect(Math.abs(car.body.position.x)).toBeLessThan(1e-9);
  });
});

describe('grazing hits', () => {
  /**
   * A plane through a point 0.3 m straight below the front-left hardpoint of a level car, its normal
   * tilted from vertical by `tilt` toward the car's left (world -X).
   */
  function steepFace(car: Car, tilt: number): PlaneGround {
    const hp = vehicleToWorldPosition(
      car.body.position,
      car.body.orientation,
      car.chassis.corners[0].hardpoint,
      vec3(),
    );
    return new PlaneGround(
      { x: hp.x, y: hp.y - 0.3, z: hp.z },
      { x: -Math.sin(tilt), y: Math.cos(tilt), z: 0 },
    );
  }

  it('ignores a face too steep for the suspension (up·n below the threshold)', () => {
    const car = makeCar();
    car.body.velocity.x = 3; // moving into the face: v·n ≠ 0
    const tilt = (80 * Math.PI) / 180; // cosine 0.17
    expect(Math.cos(tilt)).toBeLessThan(MIN_CONTACT_COSINE);
    car.body.clearForces();
    car.suspension.update(car.body, steepFace(car, tilt));
    const fl = car.suspension.corners[0];
    expect(fl.inContact).toBe(false);
    expect(fl.load).toBe(0);
    expect(fl.compressionRate).toBe(0);
  });

  it('keeps a steep but drivable face, with a bounded compression rate', () => {
    const car = makeCar();
    car.body.velocity.x = 3;
    const tilt = (60 * Math.PI) / 180; // cosine 0.5
    car.body.clearForces();
    car.suspension.update(car.body, steepFace(car, tilt));
    const fl = car.suspension.corners[0];
    expect(fl.inContact).toBe(true);
    expect(fl.compression).toBeCloseTo(car.chassis.corners[0].maxLength - 0.3, 12);
    // dx/dt = -(v·n)/(up·n) = -(3·(-sin 60°))/cos 60°.
    expect(fl.compressionRate).toBeCloseTo((3 * Math.sin(tilt)) / Math.cos(tilt), 9);
    expect(Number.isFinite(fl.load)).toBe(true);
  });
});

describe('load transfer under a constant acceleration', () => {
  const m = SEDAN.mass;
  const h = SEDAN.cgHeight;
  const L = SEDAN.wheelbase;
  const mgh = m * GRAVITY * h;

  it('moves load to the rear under acceleration, as m·a·h/L (within 5 %)', () => {
    const a = 3; // m/s², forward
    const car = makeCar();
    run(car, new FlatGround(), 5, groundForce({ x: a, y: 0, z: 0 }));
    const [fl, fr, rl, rr] = loads(car) as [number, number, number, number];
    const front0 = 2 * SEDAN_CHASSIS.corners[0].staticLoad;
    const rear0 = 2 * SEDAN_CHASSIS.corners[2].staticLoad;
    // Steady state: ΔW = m·a·h/L, plus the share the body's own pitch adds (the centre of gravity
    // moving over the axles), m·g·h·θ, with the pitch stiffness of springs in series.
    const kf = 2 * SEDAN_CHASSIS.corners[0].springRate;
    const kr = 2 * SEDAN_CHASSIS.corners[2].springRate;
    const pitchStiffness = (kf * kr * L * L) / (kf + kr);
    const expected = ((m * a * h) / L) * (pitchStiffness / (pitchStiffness - mgh));
    expect(Math.abs((rl + rr - rear0) / expected - 1)).toBeLessThan(0.05);
    expect(Math.abs((front0 - fl - fr) / expected - 1)).toBeLessThan(0.05);
    // The rigid-body formula alone is within 5 % too.
    expect(Math.abs((rl + rr - rear0) / ((m * a * h) / L) - 1)).toBeLessThan(0.05);
  });

  it('moves load to the front under braking', () => {
    const a = 5; // m/s², rearward
    const car = makeCar();
    run(car, new FlatGround(), 5, groundForce({ x: -a, y: 0, z: 0 }));
    const [fl, fr] = loads(car) as [number, number, number, number];
    const front0 = 2 * SEDAN_CHASSIS.corners[0].staticLoad;
    expect(Math.abs((fl + fr - front0) / ((m * a * h) / L) - 1)).toBeLessThan(0.05);
    // Nose down: ISO pitch is positive.
    expect(eulerFromOrientation(car.body.orientation).pitch).toBeGreaterThan(0);
  });

  it('moves load to the outer wheels per axle by the roll stiffness split (within 5 %)', () => {
    const a = 3; // m/s², to the left: a left turn, the right wheels are outside
    const car = makeCar();
    run(car, new FlatGround(), 5, groundForce({ x: 0, y: a, z: 0 }));
    const [fl, fr, rl, rr] = loads(car) as [number, number, number, number];
    const [cfl, , crl] = SEDAN_CHASSIS.corners;
    const K = SEDAN.rollStiffness;
    const Kf = SEDAN_CHASSIS.springRollStiffnessFront + cfl.antiRollBarRate * SEDAN.trackFront ** 2;
    const Kr = SEDAN_CHASSIS.springRollStiffnessRear + crl.antiRollBarRate * SEDAN.trackRear ** 2;
    // Milliken, Race Car Vehicle Dynamics (18.4), roll centres at the ground:
    // ΔW_axle = m·a·h·K_axle / ((K - m·g·h)·t_axle), per wheel.
    const expectedFront = (m * a * h * Kf) / ((K - mgh) * SEDAN.trackFront);
    const expectedRear = (m * a * h * Kr) / ((K - mgh) * SEDAN.trackRear);
    expect(Math.abs((fr - fl) / 2 / expectedFront - 1)).toBeLessThan(0.05);
    expect(Math.abs((rr - rl) / 2 / expectedRear - 1)).toBeLessThan(0.05);
    // Right side down: ISO roll is positive.
    expect(eulerFromOrientation(car.body.orientation).roll).toBeGreaterThan(0);
    // The front axle takes 60 % of the roll moment.
    const momentFront = ((fr - fl) / 2) * SEDAN.trackFront;
    const momentRear = ((rr - rl) / 2) * SEDAN.trackRear;
    expect(momentFront / (momentFront + momentRear)).toBeCloseTo(0.6, 2);
  });
});

/** Undamped frequency of a corner's compression, Hz, from its upward mean crossings. */
function measureFrequency(car: Car, corner: number, seconds: number): number {
  const ground = new FlatGround();
  const samples: number[] = [];
  run(car, ground, seconds, (c) => samples.push(c.suspension.corners[corner as 0].compression));
  const mean = samples.reduce((s, x) => s + x, 0) / samples.length;
  const crossings: number[] = [];
  for (let i = 1; i < samples.length; i++) {
    const a = (samples[i - 1] as number) - mean;
    const b = (samples[i] as number) - mean;
    if (a < 0 && b >= 0) crossings.push((i - 1 + a / (a - b)) * DT);
  }
  const first = crossings[0] as number;
  const last = crossings[crossings.length - 1] as number;
  return (crossings.length - 1) / (last - first);
}

describe('ride frequencies', () => {
  const L = SEDAN.wheelbase;
  const a = SEDAN_CHASSIS.cgToFrontAxle;
  const b = SEDAN_CHASSIS.cgToRearAxle;
  const lift = 0.02; // m

  it('rings the front axle at 1.4 Hz (within 10 %)', () => {
    const car = makeCar({ dampingRatioFront: 0, dampingRatioRear: 0 });
    // Front up by `lift`, rear where it was: heave lift·b/L, nose up (negative ISO pitch).
    car.body.position.y += (lift * b) / L;
    orientationFromEuler(0, -lift / L, 0, car.body.orientation);
    const f = measureFrequency(car, 0, 6);
    expect(Math.abs(f / 1.4 - 1)).toBeLessThan(0.1);
  });

  it('rings the rear axle at 1.6 Hz (within 10 %)', () => {
    const car = makeCar({ dampingRatioFront: 0, dampingRatioRear: 0 });
    car.body.position.y += (lift * a) / L;
    orientationFromEuler(0, lift / L, 0, car.body.orientation);
    const f = measureFrequency(car, 2, 6);
    expect(Math.abs(f / 1.6 - 1)).toBeLessThan(0.1);
  });

  it('rings at the damped frequency f·√(1 - ζ²) with ζ = 0.3 (within 10 %)', () => {
    const car = makeCar();
    car.body.position.y += (lift * b) / L;
    orientationFromEuler(0, -lift / L, 0, car.body.orientation);
    const f = measureFrequency(car, 0, 1.6);
    expect(Math.abs(f / (1.4 * Math.sqrt(1 - 0.09)) - 1)).toBeLessThan(0.1);
  });
});

describe('integration', () => {
  /** Kinetic, gravitational, spring, bump stop and anti-roll bar energy, J. */
  function energy(car: Car): number {
    const { body, chassis, suspension } = car;
    const I = chassis.inertia;
    const w = body.angularVelocity;
    let e =
      0.5 * body.mass * lengthVec3(body.velocity) ** 2 +
      0.5 * (I.x * w.x * w.x + I.y * w.y * w.y + I.z * w.z * w.z) +
      body.mass * GRAVITY * body.position.y;
    for (let i = 0; i < 4; i++) {
      const s = chassis.corners[i as 0];
      const x = suspension.corners[i as 0].compression;
      e += 0.5 * s.springRate * x * x;
      e += 0.5 * s.bumpStopRate * Math.max(0, x - s.bumpStopCompression) ** 2;
    }
    for (const i of [0, 2]) {
      const d =
        suspension.corners[i as 0].compression - suspension.corners[(i + 1) as 0].compression;
      e += 0.5 * chassis.corners[i as 0].antiRollBarRate * d * d;
    }
    return e;
  }

  it('does not gain energy with the dampers off (5 s at 1 ms)', () => {
    const car = makeCar({ dampingRatioFront: 0, dampingRatioRear: 0 });
    const ground = new FlatGround();
    car.body.position.y += 0.03;
    orientationFromEuler(0, 0.01, 0.02, car.body.orientation);
    car.body.angularVelocity.z = 0.5; // some yaw, to exercise the gyroscopic term
    car.suspension.measure(car.body, ground);
    const rest = makeCar();
    rest.suspension.measure(rest.body, ground);
    const e0 = energy(car);
    const eRest = energy(rest);
    let eMax = e0;
    run(car, ground, 5, (c) => {
      eMax = Math.max(eMax, energy(c));
    });
    // Energy above rest stays within 2 % of its starting value.
    expect((eMax - e0) / (e0 - eRest)).toBeLessThan(0.02);
  });

  it('gives the same trajectory for the same start, bit for bit', () => {
    const go = () => {
      const car = makeCar();
      car.body.position.y += 0.05;
      orientationFromEuler(0.1, 0.02, -0.03, car.body.orientation);
      run(car, new FlatGround(), 2, groundForce({ x: 2, y: 1.5, z: 0 }));
      return {
        p: { ...car.body.position },
        q: copyQuat(car.body.orientation),
        w: { ...car.body.angularVelocity },
        loads: loads(car),
      };
    };
    expect(go()).toEqual(go());
  });
});
