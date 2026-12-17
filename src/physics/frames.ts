/**
 * The only place that converts between frames (docs/spec.md, section 3; W5). The frames and their
 * signs are pinned in ./types (header comment, `VEHICLE_AXES_AT_IDENTITY`, `heading`, `pitch`,
 * `roll`):
 *
 * - **World:** Three.js, right-handed, Y up.
 * - **Vehicle:** ISO 8855, x forward, y left, z up, origin at the centre of gravity.
 * - **Wheel:** vehicle axes turned by the road-wheel steer angle δ about vehicle z: x along the
 *   wheel's heading, y to its left.
 *
 * `orientation` rotates the car from its rest pose (facing world -Z) into the world. A vector given
 * in vehicle coordinates is first written in world axes at rest (vehicle x = world -Z, y = world
 * -X, z = world +Y), then rotated by `orientation`.
 *
 * Functions that return a vector or quaternion take an optional `out` argument (see ./math); `out`
 * may be the same object as an input.
 */

import { quat, rotateVec3, rotateVec3Inverse, vec3 } from './math';
import type { Quat, Vec3 } from './types';

/** Heading, pitch and roll of the ISO 8855 z-y-x sequence, rad (see `VehicleState`). */
export interface EulerAngles {
  /** Yaw ψ, 0 facing world -Z, + counter-clockwise from above, in (-π, π]. */
  heading: number;
  /** Pitch θ, + nose down, in [-π/2, π/2]. */
  pitch: number;
  /** Roll φ, + right side down, in (-π, π]. */
  roll: number;
}

/** Wraps an angle to (-π, π], rad. */
export function wrapAngle(angle: number): number {
  const twoPi = 2 * Math.PI;
  let a = angle - twoPi * Math.floor(angle / twoPi); // [0, 2π)
  if (a > Math.PI) a -= twoPi;
  return a;
}

// Fixed axis change between vehicle coordinates and world axes at rest (VEHICLE_AXES_AT_IDENTITY).

/** Vehicle coordinates to world axes at rest: world x = -y, world y = z, world z = -x. */
function vehicleToRestWorld(v: Vec3, out: Vec3): Vec3 {
  const x = -v.y;
  const y = v.z;
  const z = -v.x;
  out.x = x;
  out.y = y;
  out.z = z;
  return out;
}

/** World axes at rest to vehicle coordinates: x = -world z, y = -world x, z = world y. */
function restWorldToVehicle(w: Vec3, out: Vec3): Vec3 {
  const x = -w.z;
  const y = -w.x;
  const z = w.y;
  out.x = x;
  out.y = y;
  out.z = z;
  return out;
}

/**
 * A direction vector (velocity, force, angular velocity...) from vehicle to world coordinates.
 *
 * @param orientation body orientation, world frame
 * @param vVehicle vector in vehicle coordinates
 */
export function vehicleToWorldVector(orientation: Quat, vVehicle: Vec3, out: Vec3 = vec3()): Vec3 {
  vehicleToRestWorld(vVehicle, out);
  return rotateVec3(orientation, out, out);
}

/**
 * A direction vector from world to vehicle coordinates.
 *
 * @param orientation body orientation, world frame
 * @param vWorld vector in world coordinates
 */
export function worldToVehicleVector(orientation: Quat, vWorld: Vec3, out: Vec3 = vec3()): Vec3 {
  rotateVec3Inverse(orientation, vWorld, out);
  return restWorldToVehicle(out, out);
}

/**
 * Angular velocity, rad/s, from world to vehicle coordinates (x roll rate, y pitch rate, z yaw
 * rate, ISO 8855 signs). A proper rotation carries an angular velocity like any other vector.
 */
export function angularVelocityWorldToVehicle(
  orientation: Quat,
  omegaWorld: Vec3,
  out: Vec3 = vec3(),
): Vec3 {
  return worldToVehicleVector(orientation, omegaWorld, out);
}

/** Angular velocity, rad/s, from vehicle to world coordinates. */
export function angularVelocityVehicleToWorld(
  orientation: Quat,
  omegaVehicle: Vec3,
  out: Vec3 = vec3(),
): Vec3 {
  return vehicleToWorldVector(orientation, omegaVehicle, out);
}

/**
 * A point from vehicle coordinates (m, relative to the centre of gravity) to world coordinates.
 *
 * @param position centre of gravity, m, world frame
 * @param orientation body orientation, world frame
 * @param pVehicle point, m, vehicle frame
 */
export function vehicleToWorldPosition(
  position: Vec3,
  orientation: Quat,
  pVehicle: Vec3,
  out: Vec3 = vec3(),
): Vec3 {
  const px = position.x;
  const py = position.y;
  const pz = position.z;
  vehicleToWorldVector(orientation, pVehicle, out);
  out.x += px;
  out.y += py;
  out.z += pz;
  return out;
}

/**
 * A point from world coordinates to vehicle coordinates (m, relative to the centre of gravity).
 *
 * @param position centre of gravity, m, world frame
 * @param orientation body orientation, world frame
 * @param pWorld point, m, world frame
 */
export function worldToVehiclePosition(
  position: Vec3,
  orientation: Quat,
  pWorld: Vec3,
  out: Vec3 = vec3(),
): Vec3 {
  out.x = pWorld.x - position.x;
  out.y = pWorld.y - position.y;
  out.z = pWorld.z - position.z;
  return worldToVehicleVector(orientation, out, out);
}

/**
 * The body orientation (world frame) for heading ψ, pitch θ and roll φ of the ISO 8855 z-y-x
 * sequence: yaw about vehicle z, then pitch about the new y, then roll about the newest x.
 *
 * Equivalent to a Three.js Euler with order 'YXZ' and (x, y, z) = (-θ, ψ, -φ).
 */
export function orientationFromEuler(
  heading: number,
  pitch: number,
  roll: number,
  out: Quat = quat(),
): Quat {
  const cy = Math.cos(heading / 2);
  const sy = Math.sin(heading / 2);
  const cp = Math.cos(pitch / 2);
  const sp = Math.sin(pitch / 2);
  const cr = Math.cos(roll / 2);
  const sr = Math.sin(roll / 2);
  // Rz(ψ)·Ry(θ)·Rx(φ) in vehicle coordinates.
  const vx = sr * cp * cy - cr * sp * sy;
  const vy = cr * sp * cy + sr * cp * sy;
  const vz = cr * cp * sy - sr * sp * cy;
  const w = cr * cp * cy + sr * sp * sy;
  // The vector part is an axis: carry it into world axes at rest.
  out.x = -vy;
  out.y = vz;
  out.z = -vx;
  out.w = w;
  return out;
}

/**
 * The body orientation (world frame) whose vehicle z axis is `upWorld` and whose vehicle x axis is
 * `forwardWorld` made perpendicular to it: a car standing on a road of normal `upWorld`, facing
 * along `forwardWorld` as seen from above. Allocation-free.
 *
 * @param forwardWorld a direction, world frame, not parallel to `upWorld` (need not be unit)
 * @param upWorld the vehicle's up axis, world frame (need not be unit)
 */
export function orientationFromAxes(forwardWorld: Vec3, upWorld: Vec3, out: Quat = quat()): Quat {
  const nl = Math.hypot(upWorld.x, upWorld.y, upWorld.z);
  const nx = upWorld.x / nl;
  const ny = upWorld.y / nl;
  const nz = upWorld.z / nl;
  const d = forwardWorld.x * nx + forwardWorld.y * ny + forwardWorld.z * nz;
  let fx = forwardWorld.x - d * nx;
  let fy = forwardWorld.y - d * ny;
  let fz = forwardWorld.z - d * nz;
  const fl = Math.hypot(fx, fy, fz);
  fx /= fl;
  fy /= fl;
  fz /= fl;
  // left = up × forward
  const lx = ny * fz - nz * fy;
  const ly = nz * fx - nx * fz;
  const lz = nx * fy - ny * fx;
  // Rotation matrix from rest-pose world axes: columns R·x = -left, R·y = up, R·z = -forward
  // (VEHICLE_AXES_AT_IDENTITY), then the usual matrix-to-quaternion conversion.
  const m00 = -lx;
  const m10 = -ly;
  const m20 = -lz;
  const m01 = nx;
  const m11 = ny;
  const m21 = nz;
  const m02 = -fx;
  const m12 = -fy;
  const m22 = -fz;
  const trace = m00 + m11 + m22;
  if (trace > 0) {
    const s = 0.5 / Math.sqrt(trace + 1);
    out.w = 0.25 / s;
    out.x = (m21 - m12) * s;
    out.y = (m02 - m20) * s;
    out.z = (m10 - m01) * s;
  } else if (m00 > m11 && m00 > m22) {
    const s = 2 * Math.sqrt(1 + m00 - m11 - m22);
    out.w = (m21 - m12) / s;
    out.x = 0.25 * s;
    out.y = (m01 + m10) / s;
    out.z = (m02 + m20) / s;
  } else if (m11 > m22) {
    const s = 2 * Math.sqrt(1 + m11 - m00 - m22);
    out.w = (m02 - m20) / s;
    out.x = (m01 + m10) / s;
    out.y = 0.25 * s;
    out.z = (m12 + m21) / s;
  } else {
    const s = 2 * Math.sqrt(1 + m22 - m00 - m11);
    out.w = (m10 - m01) / s;
    out.x = (m02 + m20) / s;
    out.y = (m12 + m21) / s;
    out.z = 0.25 * s;
  }
  return out;
}

/**
 * Heading, pitch and roll of a body orientation (world frame), the inverse of
 * `orientationFromEuler`. At pitch ±π/2 (car pointing straight up or down) heading and roll are not
 * separable: the result is one valid pair.
 */
export function eulerFromOrientation(
  orientation: Quat,
  out: EulerAngles = { heading: 0, pitch: 0, roll: 0 },
): EulerAngles {
  // Orientation quaternion in vehicle coordinates.
  const x = -orientation.z;
  const y = -orientation.x;
  const z = orientation.y;
  const w = orientation.w;
  const sinPitch = Math.max(-1, Math.min(1, 2 * (w * y - z * x)));
  out.heading = wrapAngle(Math.atan2(2 * (w * z + x * y), 1 - 2 * (y * y + z * z)));
  out.pitch = Math.asin(sinPitch);
  out.roll = wrapAngle(Math.atan2(2 * (w * x + y * z), 1 - 2 * (x * x + y * y)));
  return out;
}

/**
 * Velocity of a point of the body, vehicle frame: v + ω × r.
 *
 * @param velocity centre of gravity velocity, m/s, vehicle frame
 * @param angularVelocity body angular velocity, rad/s, vehicle frame
 * @param r the point (a wheel centre), m, vehicle frame, relative to the centre of gravity
 */
export function pointVelocity(
  velocity: Vec3,
  angularVelocity: Vec3,
  r: Vec3,
  out: Vec3 = vec3(),
): Vec3 {
  const wx = angularVelocity.x;
  const wy = angularVelocity.y;
  const wz = angularVelocity.z;
  const x = velocity.x + (wy * r.z - wz * r.y);
  const y = velocity.y + (wz * r.x - wx * r.z);
  const z = velocity.z + (wx * r.y - wy * r.x);
  out.x = x;
  out.y = y;
  out.z = z;
  return out;
}

/**
 * A vector from vehicle to wheel coordinates: turned by -δ about z, so x is along the wheel's
 * heading and y to its left. z is unchanged.
 *
 * @param steerAngle road-wheel steer angle δ, rad, +left
 */
export function vehicleToWheelVector(steerAngle: number, vVehicle: Vec3, out: Vec3 = vec3()): Vec3 {
  const c = Math.cos(steerAngle);
  const s = Math.sin(steerAngle);
  const x = c * vVehicle.x + s * vVehicle.y;
  const y = -s * vVehicle.x + c * vVehicle.y;
  out.x = x;
  out.y = y;
  out.z = vVehicle.z;
  return out;
}

/**
 * A vector (a tire force) from wheel to vehicle coordinates: turned by +δ about z.
 *
 * @param steerAngle road-wheel steer angle δ, rad, +left
 */
export function wheelToVehicleVector(steerAngle: number, vWheel: Vec3, out: Vec3 = vec3()): Vec3 {
  return vehicleToWheelVector(-steerAngle, vWheel, out);
}

/**
 * Velocity of a wheel centre in its wheel frame: Vx along the wheel's heading, Vy to its left, m/s.
 * The tire model's slip angle is then α = -Vy/|Vx| (Pacejka sign, see `WheelState.slipAngle`).
 *
 * @param velocity centre of gravity velocity, m/s, vehicle frame
 * @param angularVelocity body angular velocity, rad/s, vehicle frame
 * @param wheelPosition wheel centre, m, vehicle frame, relative to the centre of gravity
 * @param steerAngle road-wheel steer angle δ, rad, +left
 */
export function wheelCentreVelocity(
  velocity: Vec3,
  angularVelocity: Vec3,
  wheelPosition: Vec3,
  steerAngle: number,
  out: Vec3 = vec3(),
): Vec3 {
  pointVelocity(velocity, angularVelocity, wheelPosition, out);
  return vehicleToWheelVector(steerAngle, out, out);
}
