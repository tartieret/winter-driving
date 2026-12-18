/**
 * The car body's response to a contact with a static obstacle (docs/spec.md, section 6.3): one
 * impulse per contact, with simple restitution and Coulomb friction, and a push out of any
 * penetration. Pure TypeScript: the worker finds the contacts with Rapier
 * (src/worker/world/carCollisions.ts) and hands them over through `Vehicle.applyContact`, so the
 * vehicle model never sees Rapier.
 *
 * The impulse is the textbook rigid-body contact impulse (for example Mirtich, "Impulse-based
 * Dynamic Simulation of Rigid Body Systems", 1996, chapter 3, in its simplest form):
 *
 * - Normal: with the point's closing speed vn = v_p·n < 0 (v_p = v + ω × r, the velocity of the
 *   contact point; n from the obstacle toward the car), jn = -(1 + e)·vn / k(n), where
 *   k(u) = 1/m + (r × u)·I⁻¹·(r × u) (+ 1/m_obstacle for an obstacle that moves).
 * - Friction: after the normal impulse, the impulse that would stop the point's sliding along the
 *   surface, capped at μ·jn (Coulomb).
 *
 * The obstacle never moves in the model: a light obstacle (a cone) only lowers the impulse through
 * its mass, and the worker takes it out of the world after the hit. The impulse acts at once, so it
 * does not appear in `RigidBody.acceleration` (the force-based acceleration the aids read).
 *
 * Nothing allocates, reads a clock or draws a random number.
 */

import type { RigidBody } from './body';
import { worldToVehicleVector } from './frames';
import { crossVec3, vec3 } from './math';
import type { Vec3 } from './types';

/** A contact between the car's body and an obstacle, world frame. */
export interface BodyContact {
  /** Contact point on the car's body, m, world frame. */
  point: Vec3;
  /** Unit normal from the obstacle toward the car, world frame. */
  normal: Vec3;
  /** Penetration depth along the normal, m (0 when the shapes only touch or are within the margin). */
  depth: number;
  /** Mass of the obstacle, kg; `Infinity` for one that does not move (a guard rail, a stopped car). */
  obstacleMass: number;
}

/** How the body bounces and slides on an obstacle. Calibration values (owner-review R22). */
export interface ContactResponse {
  /** Coefficient of restitution e, 0..1, dimensionless. */
  restitution: number;
  /** Coulomb friction coefficient μ between the body and the obstacle, dimensionless. */
  friction: number;
  /**
   * Closing speed below which the contact does not bounce (e = 0), m/s, so a car resting or
   * scraping against a rail does not chatter.
   */
  restitutionThreshold: number;
}

/**
 * The sedan's body against a guard rail, a stopped car or a cone (estimate, calibration;
 * owner-review R22):
 * - e = 0.2: a car hitting a rigid barrier rebounds at a small fraction of its impact speed; its
 *   crumple zone takes most of the energy.
 * - μ = 0.3: painted sheet steel sliding on a steel rail or a painted body, low end of the 0.3 to
 *   0.5 usual for metal sliding on metal or concrete.
 * - No bounce under 1 m/s closing speed.
 */
export const BODY_CONTACT: Readonly<ContactResponse> = {
  restitution: 0.2,
  friction: 0.3,
  restitutionThreshold: 1,
};

/** What one contact did to the body. */
export interface ContactResult {
  /** Closing speed of the contact point along the normal before the impulse, m/s (≥ 0). */
  closingSpeed: number;
  /** Normal impulse, N·s (≥ 0). */
  normalImpulse: number;
  /** Friction impulse, N·s (≥ 0), along the surface against the sliding. */
  frictionImpulse: number;
}

export function contactResult(): ContactResult {
  return { closingSpeed: 0, normalImpulse: 0, frictionImpulse: 0 };
}

// Scratch, reused by every call (the physics runs in one thread).
const r = vec3();
const rBody = vec3();
const uBody = vec3();
const rxu = vec3();
const vPoint = vec3();
const tangent = vec3();
const impulse = vec3();

/**
 * Applies one contact to the body: pushes it out of any penetration with an immovable obstacle,
 * then, if the contact point is closing on the obstacle, the normal and friction impulses.
 *
 * @param body the car's body (its velocity and angular velocity change in place)
 * @param contact the contact, world frame
 * @param response restitution and friction (`BODY_CONTACT` for the sedan)
 */
export function applyContactImpulse(
  body: RigidBody,
  contact: Readonly<BodyContact>,
  response: Readonly<ContactResponse>,
  out: ContactResult = contactResult(),
): ContactResult {
  const n = contact.normal;
  out.closingSpeed = 0;
  out.normalImpulse = 0;
  out.frictionImpulse = 0;

  // Non-penetration: an obstacle that does not move pushes the body out along the normal.
  if (contact.depth > 0 && contact.obstacleMass === Infinity) {
    body.position.x += n.x * contact.depth;
    body.position.y += n.y * contact.depth;
    body.position.z += n.z * contact.depth;
  }

  r.x = contact.point.x - body.position.x;
  r.y = contact.point.y - body.position.y;
  r.z = contact.point.z - body.position.z;
  const v = body.pointVelocityWorld(contact.point, vPoint);
  const vn = v.x * n.x + v.y * n.y + v.z * n.z;
  if (!(vn < 0)) return out;

  const inverseObstacleMass = 1 / contact.obstacleMass;
  const kn = effectiveInverseMass(body, n) + inverseObstacleMass;
  const e = -vn > response.restitutionThreshold ? response.restitution : 0;
  const jn = (-(1 + e) * vn) / kn;
  applyImpulse(body, n, jn);
  out.closingSpeed = -vn;
  out.normalImpulse = jn;

  // Friction against what is left of the sliding.
  body.pointVelocityWorld(contact.point, vPoint);
  const vn2 = v.x * n.x + v.y * n.y + v.z * n.z;
  tangent.x = v.x - vn2 * n.x;
  tangent.y = v.y - vn2 * n.y;
  tangent.z = v.z - vn2 * n.z;
  const slide = Math.hypot(tangent.x, tangent.y, tangent.z);
  if (slide > 0) {
    tangent.x /= -slide;
    tangent.y /= -slide;
    tangent.z /= -slide;
    const kt = effectiveInverseMass(body, tangent) + inverseObstacleMass;
    const jt = Math.min(response.friction * jn, slide / kt);
    applyImpulse(body, tangent, jt);
    out.frictionImpulse = jt;
  }
  return out;
}

/**
 * k(u) = 1/m + (r × u)·I⁻¹·(r × u) for the lever arm in `r` (world): the inverse of the mass the
 * contact point shows along the unit direction `u` (world).
 */
function effectiveInverseMass(body: RigidBody, u: Vec3): number {
  worldToVehicleVector(body.orientation, r, rBody);
  worldToVehicleVector(body.orientation, u, uBody);
  crossVec3(rBody, uBody, rxu);
  const I = body.inertia;
  return 1 / body.mass + (rxu.x * rxu.x) / I.x + (rxu.y * rxu.y) / I.y + (rxu.z * rxu.z) / I.z;
}

/** Applies the impulse j·u (N·s, world, unit `u`) at the lever arm in `r`. */
function applyImpulse(body: RigidBody, u: Vec3, j: number): void {
  body.velocity.x += (u.x * j) / body.mass;
  body.velocity.y += (u.y * j) / body.mass;
  body.velocity.z += (u.z * j) / body.mass;
  // Angular, in the body frame where the inertia is diagonal: Δω = I⁻¹·(r × J).
  impulse.x = u.x * j;
  impulse.y = u.y * j;
  impulse.z = u.z * j;
  worldToVehicleVector(body.orientation, r, rBody);
  worldToVehicleVector(body.orientation, impulse, uBody);
  crossVec3(rBody, uBody, rxu);
  const I = body.inertia;
  body.angularVelocity.x += rxu.x / I.x;
  body.angularVelocity.y += rxu.y / I.y;
  body.angularVelocity.z += rxu.z / I.z;
}
