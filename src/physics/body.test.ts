import { describe, expect, it } from 'vitest';
import { RigidBody } from './body';
import { angularVelocityVehicleToWorld, orientationFromEuler } from './frames';
import { lengthVec3, vec3 } from './math';
import type { Vec3 } from './types';
import { GRAVITY } from './units';

const DT = 0.001;
const I: Vec3 = { x: 550, y: 2200, z: 2400 };

describe('RigidBody', () => {
  it('falls under gravity alone: v = g·t, x ≈ g·t²/2 (semi-implicit Euler)', () => {
    const b = new RigidBody(1000, I);
    b.position.y = 10;
    for (let i = 0; i < 1000; i++) {
      b.clearForces();
      b.integrate(DT);
    }
    expect(b.velocity.y).toBeCloseTo(-GRAVITY, 9);
    // Semi-implicit Euler leads the exact drop by g·t·dt/2.
    expect(b.position.y).toBeCloseTo(10 - GRAVITY / 2 - (GRAVITY * DT) / 2, 9);
    expect(b.acceleration.y).toBeCloseTo(-GRAVITY, 12);
  });

  it('turns a force at a point into force plus moment r × F', () => {
    const b = new RigidBody(1000, I);
    b.position.x = 1;
    b.addForceAtPoint({ x: 0, y: 10, z: 0 }, { x: 3, y: 0, z: 0 });
    expect(b.force).toEqual({ x: 0, y: 10, z: 0 });
    expect(b.torque).toEqual({ x: 0, y: 0, z: 20 });
    b.clearForces();
    expect(lengthVec3(b.force) + lengthVec3(b.torque)).toBe(0);
  });

  it('gives a body-frame angular acceleration τ/I about each vehicle axis', () => {
    // A world torque about world +Y is a yaw torque (vehicle z) at the identity orientation.
    const b = new RigidBody(1000, I);
    b.addTorque({ x: 0, y: 240, z: 0 });
    b.integrate(DT);
    expect(b.angularVelocity.z).toBeCloseTo((240 / I.z) * DT, 15);
    // World +X is vehicle -y at the identity: a nose-up torque, negative ISO pitch.
    const c = new RigidBody(1000, I);
    c.addTorque({ x: 250, y: 0, z: 0 });
    c.integrate(DT);
    expect(c.angularVelocity.y).toBeCloseTo((-250 / I.y) * DT, 15);
  });

  it('turns the orientation with the angular velocity and keeps it a unit quaternion', () => {
    const b = new RigidBody(1000, I);
    b.angularVelocity.z = 1; // 1 rad/s yaw, left
    for (let i = 0; i < 1000; i++) {
      b.clearForces();
      b.integrate(DT);
    }
    const expected = orientationFromEuler(1, 0, 0);
    expect(b.orientation.x).toBeCloseTo(expected.x, 9);
    expect(b.orientation.y).toBeCloseTo(expected.y, 9);
    expect(b.orientation.z).toBeCloseTo(expected.z, 9);
    expect(b.orientation.w).toBeCloseTo(expected.w, 9);
  });

  it('conserves angular momentum and energy when tumbling freely', () => {
    const b = new RigidBody(1000, I);
    orientationFromEuler(0.3, -0.2, 0.4, b.orientation);
    // Spin about all three axes, so every gyroscopic term of ω × (I·ω) is active. Pitch is the
    // intermediate axis here (550 < 2200 < 2400), so its small part exchanges with the others.
    b.angularVelocity.x = 0.8;
    b.angularVelocity.y = 0.05;
    b.angularVelocity.z = 0.6;
    const momentum = () => {
      const w = b.angularVelocity;
      return angularVelocityVehicleToWorld(
        b.orientation,
        { x: I.x * w.x, y: I.y * w.y, z: I.z * w.z },
        vec3(),
      );
    };
    const energy = () => {
      const w = b.angularVelocity;
      return 0.5 * (I.x * w.x * w.x + I.y * w.y * w.y + I.z * w.z * w.z);
    };
    const h0 = momentum();
    const e0 = energy();
    for (let i = 0; i < 5000; i++) {
      b.clearForces();
      b.integrate(DT);
    }
    const h1 = momentum();
    expect(Math.hypot(h1.x - h0.x, h1.y - h0.y, h1.z - h0.z) / lengthVec3(h0)).toBeLessThan(0.01);
    expect(Math.abs(energy() / e0 - 1)).toBeLessThan(0.01);
    const q = b.orientation;
    expect(Math.hypot(q.x, q.y, q.z, q.w)).toBeCloseTo(1, 12);
  });
});
