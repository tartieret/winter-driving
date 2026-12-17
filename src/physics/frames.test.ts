import { describe, expect, it } from 'vitest';
import {
  angularVelocityVehicleToWorld,
  angularVelocityWorldToVehicle,
  eulerFromOrientation,
  orientationFromAxes,
  orientationFromEuler,
  pointVelocity,
  vehicleToWheelVector,
  vehicleToWorldPosition,
  vehicleToWorldVector,
  wheelCentreVelocity,
  wheelToVehicleVector,
  worldToVehiclePosition,
  worldToVehicleVector,
  wrapAngle,
} from './frames';
import { lengthVec3, normalizeQuat, quat, vec3 } from './math';
import type { Quat, Vec3 } from './types';
import { VEHICLE_AXES_AT_IDENTITY } from './types';

/** Mulberry32: a tiny seeded generator, so the random cases are the same on every run. */
function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const CASES = 500;
const TOL = 1e-12;

function between(rand: () => number, lo: number, hi: number): number {
  return lo + (hi - lo) * rand();
}

function randomVec(rand: () => number, scale = 50): Vec3 {
  return vec3(
    between(rand, -scale, scale),
    between(rand, -scale, scale),
    between(rand, -scale, scale),
  );
}

function randomQuat(rand: () => number): Quat {
  return normalizeQuat(
    quat(between(rand, -1, 1), between(rand, -1, 1), between(rand, -1, 1), between(rand, -1, 1)),
  );
}

function expectVecClose(actual: Vec3, expected: Vec3, tol = TOL): void {
  expect(actual.x).toBeCloseTo(expected.x, -Math.log10(tol));
  expect(actual.y).toBeCloseTo(expected.y, -Math.log10(tol));
  expect(actual.z).toBeCloseTo(expected.z, -Math.log10(tol));
}

/** Same rotation: q and -q are equal rotations. */
function expectSameRotation(actual: Quat, expected: Quat, tol = 1e-12): void {
  const dot =
    actual.x * expected.x + actual.y * expected.y + actual.z * expected.z + actual.w * expected.w;
  expect(Math.abs(dot)).toBeGreaterThan(1 - tol);
}

/**
 * Three.js `Quaternion.setFromEuler` for order 'YXZ', written out from its published formula so the
 * test does not import Three.js (src/physics must not).
 */
function threeQuatFromEulerYXZ(ex: number, ey: number, ez: number): Quat {
  const c1 = Math.cos(ex / 2);
  const c2 = Math.cos(ey / 2);
  const c3 = Math.cos(ez / 2);
  const s1 = Math.sin(ex / 2);
  const s2 = Math.sin(ey / 2);
  const s3 = Math.sin(ez / 2);
  return {
    x: s1 * c2 * c3 + c1 * s2 * s3,
    y: c1 * s2 * c3 - s1 * c2 * s3,
    z: c1 * c2 * s3 - s1 * s2 * c3,
    w: c1 * c2 * c3 + s1 * s2 * s3,
  };
}

const IDENTITY = quat();
const FORWARD = vec3(1, 0, 0);
const LEFT = vec3(0, 1, 0);
const UP = vec3(0, 0, 1);

describe('vehicle axes at rest', () => {
  it('match VEHICLE_AXES_AT_IDENTITY', () => {
    expectVecClose(vehicleToWorldVector(IDENTITY, FORWARD), VEHICLE_AXES_AT_IDENTITY.forward);
    expectVecClose(vehicleToWorldVector(IDENTITY, LEFT), VEHICLE_AXES_AT_IDENTITY.left);
    expectVecClose(vehicleToWorldVector(IDENTITY, UP), VEHICLE_AXES_AT_IDENTITY.up);
  });

  it('read back from world', () => {
    expectVecClose(worldToVehicleVector(IDENTITY, vec3(0, 0, -1)), FORWARD);
    expectVecClose(worldToVehicleVector(IDENTITY, vec3(-1, 0, 0)), LEFT);
    expectVecClose(worldToVehicleVector(IDENTITY, vec3(0, 1, 0)), UP);
  });
});

describe('round trips', () => {
  it('vectors: world to vehicle and back, both ways', () => {
    const rand = seededRandom(1);
    for (let i = 0; i < CASES; i++) {
      const q = randomQuat(rand);
      const v = randomVec(rand);
      expectVecClose(vehicleToWorldVector(q, worldToVehicleVector(q, v)), v, 1e-11);
      expectVecClose(worldToVehicleVector(q, vehicleToWorldVector(q, v)), v, 1e-11);
      expect(lengthVec3(vehicleToWorldVector(q, v))).toBeCloseTo(lengthVec3(v), 11);
    }
  });

  it('angular velocities: world to vehicle and back', () => {
    const rand = seededRandom(2);
    for (let i = 0; i < CASES; i++) {
      const q = randomQuat(rand);
      const w = randomVec(rand, 5);
      expectVecClose(angularVelocityVehicleToWorld(q, angularVelocityWorldToVehicle(q, w)), w);
    }
  });

  it('positions: world to vehicle and back, both ways', () => {
    const rand = seededRandom(3);
    for (let i = 0; i < CASES; i++) {
      const position = randomVec(rand, 500);
      const q = randomQuat(rand);
      const p = randomVec(rand, 500);
      expectVecClose(
        vehicleToWorldPosition(position, q, worldToVehiclePosition(position, q, p)),
        p,
        1e-9,
      );
      expectVecClose(
        worldToVehiclePosition(position, q, vehicleToWorldPosition(position, q, p)),
        p,
        1e-9,
      );
    }
  });

  it('orientations: quaternion to Euler and back gives the same rotation', () => {
    const rand = seededRandom(4);
    for (let i = 0; i < CASES; i++) {
      const q = randomQuat(rand);
      const e = eulerFromOrientation(q);
      expectSameRotation(orientationFromEuler(e.heading, e.pitch, e.roll), q);
    }
  });

  it('Euler angles: to quaternion and back gives the same angles', () => {
    const rand = seededRandom(5);
    for (let i = 0; i < CASES; i++) {
      const heading = between(rand, -Math.PI, Math.PI);
      const pitch = between(rand, -1.5, 1.5); // away from ±π/2, where heading and roll merge
      const roll = between(rand, -Math.PI, Math.PI);
      const e = eulerFromOrientation(orientationFromEuler(heading, pitch, roll));
      expect(e.heading).toBeCloseTo(heading, 10);
      expect(e.pitch).toBeCloseTo(pitch, 10);
      expect(e.roll).toBeCloseTo(roll, 10);
    }
  });

  it('wheel frame: vehicle to wheel and back', () => {
    const rand = seededRandom(6);
    for (let i = 0; i < CASES; i++) {
      const steer = between(rand, -0.7, 0.7);
      const v = randomVec(rand);
      expectVecClose(wheelToVehicleVector(steer, vehicleToWheelVector(steer, v)), v, 1e-11);
    }
  });

  it('allows out to alias the input', () => {
    const q = orientationFromEuler(0.3, -0.1, 0.2);
    const v = vec3(1, 2, 3);
    const expected = vehicleToWorldVector(q, v);
    expectVecClose(vehicleToWorldVector(q, v, v), expected);
  });
});

describe('heading, pitch and roll', () => {
  it('a non-identity heading: π/2 faces world -X, the left side faces world +Z', () => {
    const q = orientationFromEuler(Math.PI / 2, 0, 0);
    expectVecClose(vehicleToWorldVector(q, FORWARD), vec3(-1, 0, 0));
    expectVecClose(vehicleToWorldVector(q, LEFT), vec3(0, 0, 1));
    expectVecClose(vehicleToWorldVector(q, UP), vec3(0, 1, 0));
    expect(eulerFromOrientation(q).heading).toBeCloseTo(Math.PI / 2, 12);
  });

  it('positions with a heading: a point 2 m ahead of a car at (10, 0, 5) facing -X', () => {
    const q = orientationFromEuler(Math.PI / 2, 0, 0);
    const position = vec3(10, 0, 5);
    expectVecClose(vehicleToWorldPosition(position, q, vec3(2, 0, 0)), vec3(8, 0, 5));
    expectVecClose(worldToVehiclePosition(position, q, vec3(8, 0, 5)), vec3(2, 0, 0));
  });

  it('positive pitch puts the nose down, positive roll puts the right side down', () => {
    const pitched = orientationFromEuler(0, 0.2, 0);
    expect(vehicleToWorldVector(pitched, FORWARD).y).toBeCloseTo(-Math.sin(0.2), 12);
    const rolled = orientationFromEuler(0, 0, 0.2);
    expect(vehicleToWorldVector(rolled, LEFT).y).toBeCloseTo(Math.sin(0.2), 12);
  });

  it('heading then pitch: facing -X and pitched nose down by θ', () => {
    const theta = 0.3;
    const q = orientationFromEuler(Math.PI / 2, theta, 0);
    expectVecClose(vehicleToWorldVector(q, FORWARD), vec3(-Math.cos(theta), -Math.sin(theta), 0));
  });

  it('heading is wrapped to (-π, π]', () => {
    expect(eulerFromOrientation(orientationFromEuler(Math.PI, 0, 0)).heading).toBeCloseTo(
      Math.PI,
      12,
    );
    expect(eulerFromOrientation(orientationFromEuler(-Math.PI, 0, 0)).heading).toBeCloseTo(
      Math.PI,
      12,
    );
    expect(wrapAngle(-Math.PI)).toBe(Math.PI);
    expect(wrapAngle(Math.PI)).toBe(Math.PI);
    expect(wrapAngle(3 * Math.PI)).toBeCloseTo(Math.PI, 12);
    expect(wrapAngle(0)).toBe(0);
    expect(wrapAngle(-0.5)).toBe(-0.5);
    expect(wrapAngle(7)).toBeCloseTo(7 - 2 * Math.PI, 12);
  });

  it('single axes match the Three.js hint, numbers derived by hand', () => {
    const h = Math.SQRT1_2;
    // heading π/2: a quarter turn about world +Y.
    expectSameRotation(orientationFromEuler(Math.PI / 2, 0, 0), { x: 0, y: h, z: 0, w: h });
    // pitch π/2 (nose down): e.x = -π/2, a quarter turn about world -X.
    expectSameRotation(orientationFromEuler(0, Math.PI / 2, 0), { x: -h, y: 0, z: 0, w: h });
    // roll π/2 (right side down): e.z = -π/2, a quarter turn about world -Z.
    expectSameRotation(orientationFromEuler(0, 0, Math.PI / 2), { x: 0, y: 0, z: -h, w: h });
  });

  it("matches Three.js Euler 'YXZ' with heading = e.y, pitch = -e.x, roll = -e.z", () => {
    const rand = seededRandom(7);
    for (let i = 0; i < CASES; i++) {
      const heading = between(rand, -Math.PI, Math.PI);
      const pitch = between(rand, -1.5, 1.5);
      const roll = between(rand, -Math.PI, Math.PI);
      expectSameRotation(
        orientationFromEuler(heading, pitch, roll),
        threeQuatFromEulerYXZ(-pitch, heading, -roll),
      );
    }
  });
});

describe('angular velocity', () => {
  it('a yaw rate about world +Y is a positive vehicle z rate (to the left)', () => {
    const q = orientationFromEuler(1.1, 0, 0);
    expectVecClose(angularVelocityWorldToVehicle(q, vec3(0, 0.5, 0)), vec3(0, 0, 0.5));
  });
});

describe('wheel frame', () => {
  it('v + ω × r: yawing left moves the front axle left, the rear axle right', () => {
    const v = vec3(10, 0, 0);
    const w = vec3(0, 0, 0.5);
    expectVecClose(pointVelocity(v, w, vec3(1.2, 0.8, 0)), vec3(10 - 0.4, 0.6, 0));
    expectVecClose(pointVelocity(v, w, vec3(-1.4, -0.8, 0)), vec3(10 + 0.4, -0.7, 0));
  });

  it('a wheel steered left sees the forward motion come from its right (Vy < 0)', () => {
    const delta = 0.1;
    const vw = wheelCentreVelocity(vec3(20, 0, 0), vec3(0, 0, 0), vec3(1.2, 0.8, -0.3), delta);
    expect(vw.x).toBeCloseTo(20 * Math.cos(delta), 12);
    expect(vw.y).toBeCloseTo(-20 * Math.sin(delta), 12);
    // Pacejka slip angle α = -Vy/|Vx| > 0: a positive (leftward) lateral force.
    expect(-vw.y / Math.abs(vw.x)).toBeGreaterThan(0);
  });

  it('a lateral wheel force turned by the steer angle has a leftward vehicle component', () => {
    const f = wheelToVehicleVector(0.2, vec3(0, 1000, 0));
    expect(f.y).toBeCloseTo(1000 * Math.cos(0.2), 9);
    expect(f.x).toBeCloseTo(-1000 * Math.sin(0.2), 9);
  });
});

describe('Done when: positive steer and yaw rate turn the car left in world coordinates', () => {
  it('a kinematic car facing -Z with positive steer drifts toward world -X', () => {
    const dt = 0.001;
    const wheelbase = 2.7; // m
    const speed = 10; // m/s
    const steer = 0.1; // rad, road-wheel angle, +left
    const yawRate = (speed * Math.tan(steer)) / wheelbase; // rad/s, kinematic bicycle
    expect(yawRate).toBeGreaterThan(0);

    const position = vec3(0, 0, 0);
    let heading = 0;
    const q = quat();
    const velocityWorld = vec3();
    for (let i = 0; i < 1000; i++) {
      orientationFromEuler(heading, 0, 0, q);
      vehicleToWorldVector(q, vec3(speed, 0, 0), velocityWorld);
      position.x += velocityWorld.x * dt;
      position.z += velocityWorld.z * dt;
      // The world-frame angular velocity of a positive vehicle yaw rate.
      const omegaWorld = angularVelocityVehicleToWorld(q, vec3(0, 0, yawRate));
      heading += omegaWorld.y * dt;
    }
    expect(heading).toBeGreaterThan(0);
    expect(position.z).toBeLessThan(0); // still going forward, along -Z
    expect(position.x).toBeLessThan(-0.5); // and turned to the left, toward -X
    // The end point lies in the car's left half-plane seen from the start.
    expect(worldToVehiclePosition(vec3(), IDENTITY, position).y).toBeGreaterThan(0);
  });
});

describe('orientationFromAxes', () => {
  it('matches orientationFromEuler for any heading, pitch and roll', () => {
    const rnd = seededRandom(14);
    for (let k = 0; k < 200; k++) {
      const heading = (rnd() * 2 - 1) * Math.PI;
      const pitch = (rnd() * 2 - 1) * 1.2;
      const roll = (rnd() * 2 - 1) * 1.2;
      const q = orientationFromEuler(heading, pitch, roll);
      const forward = vehicleToWorldVector(q, vec3(1, 0, 0));
      const up = vehicleToWorldVector(q, vec3(0, 0, 1));
      // A forward direction off the plane is projected onto it.
      const tilted = vec3(forward.x + 0.3 * up.x, forward.y + 0.3 * up.y, forward.z + 0.3 * up.z);
      const r = orientationFromAxes(tilted, vec3(2 * up.x, 2 * up.y, 2 * up.z));
      const sign = Math.sign(r.w * q.w + r.x * q.x + r.y * q.y + r.z * q.z);
      expect(r.x * sign).toBeCloseTo(q.x, 12);
      expect(r.y * sign).toBeCloseTo(q.y, 12);
      expect(r.z * sign).toBeCloseTo(q.z, 12);
      expect(r.w * sign).toBeCloseTo(q.w, 12);
    }
  });
});
