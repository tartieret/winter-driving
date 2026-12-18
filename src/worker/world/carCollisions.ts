/**
 * The car body's collisions with a scenario's objects (docs/spec.md, section 6.3): cones, stopped
 * cars and guard rails.
 *
 * The car's body is a Rapier kinematic body carrying its collision box (`BodyBox`, the sedan's
 * `SEDAN_BODY_BOX`). After every vehicle step, `resolve`:
 *
 * 1. **Sweeps** the box from where the last step left it to where this step put it (at the new
 *    orientation) with a Rapier shape cast against the objects. If it meets one on the way, the
 *    part of the motion after the time of impact that goes into the object (along its normal) is
 *    taken back (`Vehicle.displaceBody`): the box stops `CONTACT_MARGIN` short of the object and
 *    keeps its motion along the object's surface. At 100 km/h the car moves 28 mm per 1 ms step and the thinnest
 *    object, a guard rail, is 200 mm thick, but the sweep catches it whatever the speed: the box
 *    never passes through an object.
 * 2. **Finds the contacts**, only when the sweep came within the margin of an object: the
 *    kinematic body is put at the vehicle's pose and Rapier's world steps once, so its narrow phase
 *    gives the contact manifold with each object within twice the margin (several points where a
 *    face meets a face). Each manifold becomes one contact at the centre of its points, with its
 *    normal and deepest penetration, in collider order. The world holds only fixed colliders and
 *    this one kinematic body, so the step moves nothing else and applies no force.
 * 3. **Applies** each contact to the vehicle model as an impulse with restitution and friction,
 *    and a push out of any penetration (`Vehicle.applyContact`, src/physics/collision.ts). Rapier
 *    computes no force on the car: the vehicle model does the physics (W4).
 * 4. **Reports** each object the body starts touching as a `CollisionEvent`: a guard rail counts
 *    as one object however many pieces the body slides along, and touching an object again within
 *    `COLLISION_RELEASE_TIME` of the last touch is the same collision.
 * 5. Moves the kinematic body to the vehicle's final pose.
 *
 * A cone is light (`CONE_MASS`): the car knocks it away with a small impulse and the cone leaves the
 * world until the run is reset. A stopped car and a guard rail do not move.
 *
 * Deterministic: the same world, start and steps give the same contacts in the same order.
 */

import RAPIER from '@dimforge/rapier3d-compat';
import type { Collider, Cuboid, RigidBody as RapierBody, World } from '@dimforge/rapier3d-compat';
import { BODY_CONTACT, contactResult, type BodyContact } from '../../physics/collision';
import { vehicleToWorldPosition } from '../../physics/frames';
import { copyVec3, rotateVec3, vec3 } from '../../physics/math';
import type { Vec3 } from '../../physics/types';
import { VEHICLE_STEP, type Vehicle } from '../../physics/vehicle';
import type { BodyBox } from '../../physics/vehicles/params';
import type { ScenarioObject } from '../../scenarios/types';
import { collisionGroups, GROUP_CAR, GROUP_OBJECT } from './groups';

/**
 * Contact margin, m: the sweep stops the body this far short of an object, and contacts are taken
 * up to twice this far apart, so a body that touches in single precision is never missed.
 */
export const CONTACT_MARGIN = 0.005;

/**
 * Time without touching an object after which touching it again is a new collision, s
 * (calibration, owner-review R22): a body grinding along a guard rail leaves it and comes back
 * many times, which is one collision.
 */
export const COLLISION_RELEASE_TIME = 0.5;

/** One object's collider, with what the collision response and the event need. */
export interface CollisionObject {
  collider: Collider;
  /** The object's kind (`ScenarioObject.kind`). */
  kind: ScenarioObject['kind'];
  /** The object's index in `Scenario.objects`. */
  index: number;
  /** Mass the body meets, kg (`objectMass`, ./objects.ts); `Infinity` for an object that holds. */
  mass: number;
}

/** The car's body started touching an object (for the scenario runtime, #35). */
export interface CollisionEvent {
  /** Simulation time of the step, s. */
  time: number;
  /** Physics step. */
  step: number;
  /** Contact point on the car's body, m, world frame. */
  position: Vec3;
  /** Unit normal from the object toward the car, world frame. */
  normal: Vec3;
  /** The car's speed just before the contact, m/s. */
  speed: number;
  /** Closing speed of the contact point along the normal before the contact, m/s (≥ 0). */
  impactSpeed: number;
  /** What the car hit. */
  object: ScenarioObject['kind'];
  /** Index of the object in `Scenario.objects`. */
  objectIndex: number;
}

/** What the worker loop needs of the body's collisions (`CarCollisions` with Rapier). */
export interface BodyCollisions {
  /** Starts a run: every object back in place, the body at the vehicle's pose, nothing touching. */
  reset(vehicle: Vehicle): void;
  /**
   * Resolves the body's contacts after a vehicle step (see the module doc), calling `onEvent` for
   * each object the body starts touching. Returns whether the body touched an object this step.
   */
  resolve(vehicle: Vehicle, onEvent: (event: CollisionEvent) => void): boolean;
}

export class CarCollisions implements BodyCollisions {
  private readonly body: RapierBody;
  private readonly box: Readonly<BodyBox>;
  /** The box in world axes at rest (Rapier's cuboid, rotated by the car's orientation). */
  private readonly shape: Cuboid;
  private readonly byHandle = new Map<number, CollisionObject>();
  private readonly queryGroups = collisionGroups(GROUP_CAR, GROUP_OBJECT);
  /** Cones knocked away this run (collider handles). */
  private readonly knocked = new Set<number>();
  /** Step of the last touch of each object (by index in `Scenario.objects`) this run. */
  private readonly lastTouch = new Map<number, number>();
  private readonly releaseSteps = Math.round(COLLISION_RELEASE_TIME / VEHICLE_STEP);
  private readonly candidates: Collider[] = [];
  private readonly collider: Collider;
  private readonly sum = vec3();
  private readonly scratch = vec3();
  /** Smallest distance of the last manifold read, m (negative: penetration). */
  private closest = 0;
  private readonly last = vec3();
  private readonly start = vec3();
  private readonly end = vec3();
  private readonly sweep = vec3();
  private readonly contact: BodyContact = {
    point: vec3(),
    normal: vec3(),
    depth: 0,
    obstacleMass: Infinity,
  };
  private readonly result = contactResult();
  private readonly notKnocked = (collider: Collider): boolean => !this.knocked.has(collider.handle);
  private readonly collect = (collider: Collider): void => {
    this.candidates.push(collider);
  };

  constructor(
    private readonly world: World,
    objects: readonly CollisionObject[],
    box: Readonly<BodyBox>,
  ) {
    this.box = box;
    for (const object of objects) this.byHandle.set(object.collider.handle, object);
    // Vehicle x (forward) is world -Z at rest, y (left) is -X, z (up) is +Y (src/physics/frames.ts).
    const h = box.halfExtents;
    this.shape = new RAPIER.Cuboid(h.y, h.z, h.x);
    this.body = world.createRigidBody(
      // Never asleep: Rapier's narrow phase skips the pairs of sleeping bodies.
      RAPIER.RigidBodyDesc.kinematicPositionBased().setCanSleep(false),
    );
    this.collider = world.createCollider(
      RAPIER.ColliderDesc.cuboid(h.y, h.z, h.x)
        .setTranslation(-box.centre.y, box.centre.z, -box.centre.x)
        .setCollisionGroups(collisionGroups(GROUP_CAR, GROUP_OBJECT))
        .setActiveCollisionTypes(
          RAPIER.ActiveCollisionTypes.DEFAULT | RAPIER.ActiveCollisionTypes.KINEMATIC_FIXED,
        ),
      this.body,
    );
    // Contacts are reported up to twice the margin apart (Rapier's default is 2 mm).
    world.integrationParameters.normalizedPredictionDistance = 2 * CONTACT_MARGIN;
  }

  reset(vehicle: Vehicle): void {
    this.knocked.clear();
    this.lastTouch.clear();
    copyVec3(vehicle.body.position, this.last);
    this.moveBody(vehicle);
  }

  resolve(vehicle: Vehicle, onEvent: (event: CollisionEvent) => void): boolean {
    const b = vehicle.body;
    const q = b.orientation;
    vehicleToWorldPosition(this.last, q, this.box.centre, this.start);
    vehicleToWorldPosition(b.position, q, this.box.centre, this.end);
    const sweep = this.sweep;
    sweep.x = this.end.x - this.start.x;
    sweep.y = this.end.y - this.start.y;
    sweep.z = this.end.z - this.start.z;
    const predicate = this.knocked.size > 0 ? this.notKnocked : undefined;
    const hit = this.world.castShape(
      this.start,
      q,
      sweep,
      this.shape,
      CONTACT_MARGIN,
      1,
      true,
      undefined,
      this.queryGroups,
      undefined,
      undefined,
      predicate,
    );
    let touched = false;
    if (hit) {
      // Take back the part of the motion after the time of impact that went into the object
      // (along its outward normal), and keep the part along its surface: the body stops at the
      // margin and still slides along a rail.
      const n = hit.normal1;
      const into = (1 - hit.time_of_impact) * (sweep.x * n.x + sweep.y * n.y + sweep.z * n.z);
      if (into < 0 && Math.abs(n.x * n.x + n.y * n.y + n.z * n.z - 1) < 1e-3) {
        sweep.x = -into * n.x;
        sweep.y = -into * n.y;
        sweep.z = -into * n.z;
        vehicle.displaceBody(sweep);
      }
      touched = this.applyContacts(vehicle, onEvent);
    }
    copyVec3(b.position, this.last);
    this.moveBody(vehicle);
    return touched;
  }

  /** Steps 2 to 4 of the module doc, at the body's current pose. */
  private applyContacts(vehicle: Vehicle, onEvent: (event: CollisionEvent) => void): boolean {
    let touched = false;
    // Rapier's narrow phase, run on the kinematic body at the vehicle's pose, gives the contact
    // manifolds (several points for a face against a face).
    this.moveBody(vehicle);
    this.world.step();
    const candidates = this.candidates;
    candidates.length = 0;
    this.world.contactPairsWith(this.collider, this.collect);
    candidates.sort((a, c) => a.handle - c.handle);
    const speed = vehicle.state.speed;
    for (const other of candidates) {
      const object = this.byHandle.get(other.handle);
      if (!object || this.knocked.has(other.handle)) continue;
      if (!this.manifold(other)) continue;
      const contact = this.contact;
      contact.obstacleMass = object.mass;
      const result = vehicle.applyContact(contact, BODY_CONTACT, this.result);
      // Touching: pressed against it, or overlapping (not merely within the margin).
      if (!(result.normalImpulse > 0 || this.closest <= 0)) continue;
      touched = true;
      if (object.mass !== Infinity) this.knocked.add(other.handle);
      const step = vehicle.state.step;
      const last = this.lastTouch.get(object.index);
      this.lastTouch.set(object.index, step);
      // A body sliding or grinding along an object leaves it and comes back within a few steps:
      // that is still the same collision.
      if (last !== undefined && step - last <= this.releaseSteps) continue;
      onEvent({
        time: vehicle.state.time,
        step: vehicle.state.step,
        position: copyVec3(contact.point),
        normal: copyVec3(contact.normal),
        speed,
        impactSpeed: result.closingSpeed,
        object: object.kind,
        objectIndex: object.index,
      });
    }
    return touched;
  }

  /**
   * Reads the manifold between the body and `other` into `this.contact`: the centre of its points
   * within the prediction distance (the middle of the patch where a face meets a face), the
   * normal from the object toward the car, and the deepest penetration. False if no point is
   * within reach.
   */
  private manifold(other: Collider): boolean {
    let count = 0;
    let closest = Infinity;
    const sum = this.sum;
    sum.x = 0;
    sum.y = 0;
    sum.z = 0;
    const normal = this.contact.normal;
    this.world.contactPair(this.collider, other, (m, flipped) => {
      const n = m.normal(this.scratch);
      // The manifold's normal points out of its first shape: the car's box unless flipped.
      const sign = flipped ? 1 : -1;
      normal.x = sign * n.x;
      normal.y = sign * n.y;
      normal.z = sign * n.z;
      for (let i = 0; i < m.numContacts(); i++) {
        const distance = m.contactDist(i);
        if (distance > 2 * CONTACT_MARGIN) continue;
        const local = flipped
          ? m.localContactPoint2(i, this.scratch)
          : m.localContactPoint1(i, this.scratch);
        if (!local) continue;
        sum.x += local.x;
        sum.y += local.y;
        sum.z += local.z;
        count += 1;
        closest = Math.min(closest, distance);
      }
    });
    if (count === 0) return false;
    // From the box's own frame (centred on the box) to the world.
    sum.x /= count;
    sum.y /= count;
    sum.z /= count;
    const t = this.collider.translation();
    const point = rotateVec3(this.collider.rotation(), sum, this.contact.point);
    point.x += t.x;
    point.y += t.y;
    point.z += t.z;
    this.contact.depth = Math.max(0, -closest);
    this.closest = closest;
    return true;
  }

  /** Puts the kinematic body at the vehicle's pose. */
  private moveBody(vehicle: Vehicle): void {
    this.body.setTranslation(vehicle.body.position, false);
    this.body.setRotation(vehicle.body.orientation, false);
  }
}
