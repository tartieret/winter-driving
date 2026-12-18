import { describe, expect, it } from 'vitest';
import { RigidBody } from './body';
import { applyContactImpulse, BODY_CONTACT, type BodyContact } from './collision';
import { angularVelocityVehicleToWorld } from './frames';
import { vec3 } from './math';
import { FlatGround } from './ground';
import type { Vec3 } from './types';
import { createVehicle, settleVehicle } from './vehicle';
import { SEDAN } from './vehicles/sedan';

const I: Vec3 = { x: 550, y: 2200, z: 2400 };
const MASS = 1450;
const NO_FRICTION = { restitution: 0.2, friction: 0, restitutionThreshold: 1 };

/** A body at the origin, at the identity orientation (facing world -Z), moving at `v`. */
function body(v: Vec3): RigidBody {
  const b = new RigidBody(MASS, I);
  b.velocity.x = v.x;
  b.velocity.y = v.y;
  b.velocity.z = v.z;
  return b;
}

/** A wall ahead (world -Z): the normal points back toward the car, +Z. */
function wallAhead(point: Vec3, depth = 0, obstacleMass = Infinity): BodyContact {
  return { point, normal: { x: 0, y: 0, z: 1 }, depth, obstacleMass };
}

/** Kinetic energy, J: ½·m·v² + ½·ω·I·ω. */
function energy(b: RigidBody): number {
  const v = b.velocity;
  const w = b.angularVelocity;
  return (
    0.5 * b.mass * (v.x * v.x + v.y * v.y + v.z * v.z) +
    0.5 * (I.x * w.x * w.x + I.y * w.y * w.y + I.z * w.z * w.z)
  );
}

describe('applyContactImpulse', () => {
  it('bounces a body square on at its centre of gravity at -e times its speed, without spin', () => {
    const b = body({ x: 0, y: 0, z: -27.8 });
    const r = applyContactImpulse(b, wallAhead({ x: 0, y: 0, z: -2 }), BODY_CONTACT);
    expect(r.closingSpeed).toBeCloseTo(27.8, 12);
    expect(r.normalImpulse).toBeCloseTo(MASS * 27.8 * 1.2, 6);
    expect(b.velocity.z).toBeCloseTo(27.8 * BODY_CONTACT.restitution, 9);
    expect(b.velocity.x).toBe(0);
    expect(b.velocity.y).toBe(0);
    expect(b.angularVelocity).toEqual({ x: 0, y: 0, z: 0 });
  });

  it('does not bounce below the restitution threshold, and does nothing when separating', () => {
    const slow = body({ x: 0, y: 0, z: -0.5 });
    applyContactImpulse(slow, wallAhead({ x: 0, y: 0, z: -2 }), BODY_CONTACT);
    expect(slow.velocity.z).toBeCloseTo(0, 12);
    const away = body({ x: 0, y: 0, z: 3 });
    const r = applyContactImpulse(away, wallAhead({ x: 0, y: 0, z: -2 }), BODY_CONTACT);
    expect(r.normalImpulse).toBe(0);
    expect(away.velocity.z).toBe(3);
  });

  it('stops the contact point, not the centre, off centre: it yaws the body and loses energy', () => {
    // Hitting with the front right corner (vehicle y = -0.9 is world +X at rest).
    const b = body({ x: 0, y: 0, z: -20 });
    const point = { x: 0.9, y: 0, z: -2 };
    const before = energy(b);
    applyContactImpulse(b, wallAhead(point), NO_FRICTION);
    // The corner rebounds at e times its closing speed.
    const v = b.pointVelocityWorld(point, vec3());
    expect(v.z).toBeCloseTo(20 * NO_FRICTION.restitution, 9);
    // The corner is held back while the left side goes on: the car yaws right (clockwise, -).
    expect(b.angularVelocity.z).toBeLessThan(0);
    // The centre keeps going forward a little: only part of the impulse stops it.
    expect(b.velocity.z).toBeLessThan(0);
    expect(energy(b)).toBeLessThan(before);
  });

  it('conserves the momentum normal to a frictionless contact: impulse = m·Δv', () => {
    const b = body({ x: 0, y: 0, z: -10 });
    const r = applyContactImpulse(b, wallAhead({ x: 0.5, y: 0.3, z: -2 }), NO_FRICTION);
    expect(b.velocity.z - -10).toBeCloseTo(r.normalImpulse / MASS, 12);
  });

  it('caps the friction at μ times the normal impulse while sliding (Coulomb)', () => {
    // Sliding fast along the wall (world -X) while closing on it slowly, at the CG height.
    const b = body({ x: -20, y: 0, z: -2 });
    const r = applyContactImpulse(b, wallAhead({ x: 0, y: 0, z: -1 }), BODY_CONTACT);
    expect(r.frictionImpulse).toBeCloseTo(BODY_CONTACT.friction * r.normalImpulse, 9);
    expect(b.velocity.x).toBeGreaterThan(-20);
    expect(b.velocity.x).toBeLessThan(-19);
  });

  it('stops the sliding, and no more, when the friction is enough (stick)', () => {
    const b = body({ x: -0.05, y: 0, z: -5 });
    const sticky = { restitution: 0, friction: 1, restitutionThreshold: 1 };
    const point = { x: 0, y: 0, z: -2 };
    const r = applyContactImpulse(b, wallAhead(point), sticky);
    expect(r.frictionImpulse).toBeLessThan(sticky.friction * r.normalImpulse);
    const v = b.pointVelocityWorld(point, vec3());
    expect(v.x).toBeCloseTo(0, 12);
    expect(v.z).toBeCloseTo(0, 12);
  });

  it('barely slows the car on a light obstacle: a 4.5 kg cone', () => {
    const b = body({ x: 0, y: 0, z: -13.9 });
    applyContactImpulse(b, wallAhead({ x: 0, y: 0, z: -2 }, 0.01, 4.5), BODY_CONTACT);
    // Two bodies along the line of centres: Δv = (1 + e)·m_c/(m + m_c)·v.
    expect(b.velocity.z).toBeCloseTo(-13.9 + (1.2 * 4.5 * 13.9) / (MASS + 4.5), 9);
    // A cone that moves pushes nothing out.
    expect(b.position.z).toBe(0);
  });

  it('pushes the body out of a penetration along the normal', () => {
    const b = body({ x: 0, y: 0, z: 0 });
    applyContactImpulse(b, wallAhead({ x: 0, y: 0, z: -2 }, 0.012), BODY_CONTACT);
    expect(b.position.z).toBeCloseTo(0.012, 15);
    expect(b.velocity.z).toBe(0);
  });
});

describe('Vehicle.applyContact', () => {
  it('refreshes the state and sets the collision flag when the body presses on the obstacle', () => {
    const car = createVehicle(SEDAN, { position: { x: 0, y: 1, z: 0 }, heading: 0, speed: 20 });
    settleVehicle(car, new FlatGround());
    expect(car.state.collision).toBe(false);
    const nose = { x: 0, y: car.body.position.y, z: car.body.position.z - 2 };
    // Moving away: nothing happens, no flag.
    car.applyContact({
      point: nose,
      normal: { x: 0, y: 0, z: -1 },
      depth: 0,
      obstacleMass: Infinity,
    });
    expect(car.state.collision).toBe(false);
    car.applyContact(wallAhead(nose));
    expect(car.state.collision).toBe(true);
    expect(car.state.velocity.x).toBeCloseTo(-20 * BODY_CONTACT.restitution, 6);
    expect(car.state.speed).toBeCloseTo(20 * BODY_CONTACT.restitution, 6);
    const w = angularVelocityVehicleToWorld(car.body.orientation, car.body.angularVelocity);
    expect(car.state.angularVelocityWorld).toEqual(w);
  });

  it('moves the body without changing its motion with displaceBody', () => {
    const car = createVehicle(SEDAN, { position: { x: 0, y: 1, z: 0 }, heading: 0, speed: 20 });
    settleVehicle(car, new FlatGround());
    const z = car.state.position.z;
    car.displaceBody({ x: 0, y: 0, z: 0.02 });
    expect(car.state.position.z).toBeCloseTo(z + 0.02, 12);
    expect(car.state.speed).toBeCloseTo(20, 9);
  });
});
