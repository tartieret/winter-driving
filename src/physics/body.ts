/**
 * The sprung body: a 6-degree-of-freedom rigid body (docs/spec.md, sections 4.1 and 5; W3).
 *
 * State:
 * - `position` (centre of gravity) and `velocity`, world frame, m and m/s.
 * - `orientation`, the world-frame quaternion of ./types (rotates the car from its rest pose).
 * - `angularVelocity`, rad/s, in the **vehicle (body) frame** (x roll, y pitch, z yaw, ISO 8855).
 *   The inertia tensor is diagonal and constant there, so Euler's equations stay simple.
 *
 * Forces and torques are accumulated in the world frame between `clearForces` and `integrate`.
 * `integrate` adds gravity (9.81 m/s² along world -Y) and steps with semi-implicit Euler: velocities
 * first, then positions with the new velocities; the orientation is advanced by the exact rotation
 * of the new angular velocity over the step and renormalised.
 *
 * The step allocates nothing.
 */

import { angularVelocityVehicleToWorld, worldToVehicleVector } from './frames';
import { multiplyQuat, normalizeQuat, quat, quatFromAxisAngle, vec3 } from './math';
import type { Quat, Vec3 } from './types';
import { GRAVITY } from './units';

export class RigidBody {
  /** Centre of gravity, m, world frame. */
  readonly position: Vec3 = vec3();
  /** Centre of gravity velocity, m/s, world frame. */
  readonly velocity: Vec3 = vec3();
  /** Orientation, world frame (see ./types). */
  readonly orientation: Quat = quat();
  /** Angular velocity, rad/s, vehicle frame (x roll, y pitch, z yaw). */
  readonly angularVelocity: Vec3 = vec3();
  /** Acceleration of the centre of gravity over the last step, m/s², world frame. */
  readonly acceleration: Vec3 = vec3();

  /** Accumulated force, N, world frame (gravity excluded). */
  readonly force: Vec3 = vec3();
  /** Accumulated torque about the centre of gravity, N·m, world frame. */
  readonly torque: Vec3 = vec3();

  private readonly torqueBody = vec3();
  private readonly omegaWorld = vec3();
  private readonly spin = quat();

  /**
   * @param mass kg
   * @param inertia principal inertias about the vehicle axes (x roll, y pitch, z yaw), kg·m²
   */
  constructor(
    readonly mass: number,
    readonly inertia: Readonly<Vec3>,
  ) {}

  clearForces(): void {
    this.force.x = 0;
    this.force.y = 0;
    this.force.z = 0;
    this.torque.x = 0;
    this.torque.y = 0;
    this.torque.z = 0;
  }

  /** Adds a force through the centre of gravity, N, world frame. */
  addForce(forceWorld: Vec3): void {
    this.force.x += forceWorld.x;
    this.force.y += forceWorld.y;
    this.force.z += forceWorld.z;
  }

  /** Adds a torque about the centre of gravity, N·m, world frame. */
  addTorque(torqueWorld: Vec3): void {
    this.torque.x += torqueWorld.x;
    this.torque.y += torqueWorld.y;
    this.torque.z += torqueWorld.z;
  }

  /**
   * Adds a force applied at a point: the force, and its moment (r × F) about the centre of gravity.
   *
   * @param forceWorld N, world frame
   * @param pointWorld point of application, m, world frame
   */
  addForceAtPoint(forceWorld: Vec3, pointWorld: Vec3): void {
    const rx = pointWorld.x - this.position.x;
    const ry = pointWorld.y - this.position.y;
    const rz = pointWorld.z - this.position.z;
    this.force.x += forceWorld.x;
    this.force.y += forceWorld.y;
    this.force.z += forceWorld.z;
    this.torque.x += ry * forceWorld.z - rz * forceWorld.y;
    this.torque.y += rz * forceWorld.x - rx * forceWorld.z;
    this.torque.z += rx * forceWorld.y - ry * forceWorld.x;
  }

  /** Velocity of a point of the body, m/s, world frame: v + ω × r. */
  pointVelocityWorld(pointWorld: Vec3, out: Vec3 = vec3()): Vec3 {
    const w = angularVelocityVehicleToWorld(
      this.orientation,
      this.angularVelocity,
      this.omegaWorld,
    );
    const rx = pointWorld.x - this.position.x;
    const ry = pointWorld.y - this.position.y;
    const rz = pointWorld.z - this.position.z;
    out.x = this.velocity.x + (w.y * rz - w.z * ry);
    out.y = this.velocity.y + (w.z * rx - w.x * rz);
    out.z = this.velocity.z + (w.x * ry - w.y * rx);
    return out;
  }

  /** Advances the body by `dt` seconds with the accumulated forces plus gravity. */
  integrate(dt: number): void {
    // Linear: semi-implicit Euler.
    const ax = this.force.x / this.mass;
    const ay = this.force.y / this.mass - GRAVITY;
    const az = this.force.z / this.mass;
    this.acceleration.x = ax;
    this.acceleration.y = ay;
    this.acceleration.z = az;
    this.velocity.x += ax * dt;
    this.velocity.y += ay * dt;
    this.velocity.z += az * dt;
    this.position.x += this.velocity.x * dt;
    this.position.y += this.velocity.y * dt;
    this.position.z += this.velocity.z * dt;

    // Angular, in the body frame: I·dω/dt = τ - ω × (I·ω).
    const I = this.inertia;
    const t = worldToVehicleVector(this.orientation, this.torque, this.torqueBody);
    const w = this.angularVelocity;
    const hx = I.x * w.x;
    const hy = I.y * w.y;
    const hz = I.z * w.z;
    const gx = w.y * hz - w.z * hy;
    const gy = w.z * hx - w.x * hz;
    const gz = w.x * hy - w.y * hx;
    w.x += ((t.x - gx) / I.x) * dt;
    w.y += ((t.y - gy) / I.y) * dt;
    w.z += ((t.z - gz) / I.z) * dt;

    // Orientation: rotate by the new world angular velocity over the step, q ← exp(ω_w·dt)·q.
    const ww = angularVelocityVehicleToWorld(this.orientation, w, this.omegaWorld);
    const rate = Math.hypot(ww.x, ww.y, ww.z);
    if (rate > 0) {
      ww.x /= rate;
      ww.y /= rate;
      ww.z /= rate;
      quatFromAxisAngle(ww, rate * dt, this.spin);
      multiplyQuat(this.spin, this.orientation, this.orientation);
    }
    normalizeQuat(this.orientation, this.orientation);
  }
}
