/**
 * Small vector and quaternion maths for the physics (no Three.js in src/physics).
 *
 * Frame-agnostic: these functions do not know which frame a vector is in. Conversions between the
 * world, vehicle and wheel frames live in ./frames.
 *
 * Functions that return a vector or quaternion take an optional `out` argument and return it, so
 * the hot loop can reuse objects instead of allocating. `out` may be the same object as an input.
 */

import type { Quat, Vec3 } from './types';

/** A new vector. */
export function vec3(x = 0, y = 0, z = 0): Vec3 {
  return { x, y, z };
}

/** A new quaternion, the identity by default. */
export function quat(x = 0, y = 0, z = 0, w = 1): Quat {
  return { x, y, z, w };
}

/** Copies `v` into `out`. */
export function copyVec3(v: Vec3, out: Vec3 = vec3()): Vec3 {
  out.x = v.x;
  out.y = v.y;
  out.z = v.z;
  return out;
}

/** a + b. */
export function addVec3(a: Vec3, b: Vec3, out: Vec3 = vec3()): Vec3 {
  out.x = a.x + b.x;
  out.y = a.y + b.y;
  out.z = a.z + b.z;
  return out;
}

/** a - b. */
export function subVec3(a: Vec3, b: Vec3, out: Vec3 = vec3()): Vec3 {
  out.x = a.x - b.x;
  out.y = a.y - b.y;
  out.z = a.z - b.z;
  return out;
}

/** s · v. */
export function scaleVec3(v: Vec3, s: number, out: Vec3 = vec3()): Vec3 {
  out.x = v.x * s;
  out.y = v.y * s;
  out.z = v.z * s;
  return out;
}

/** a · b. */
export function dotVec3(a: Vec3, b: Vec3): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

/** a × b (right-handed). */
export function crossVec3(a: Vec3, b: Vec3, out: Vec3 = vec3()): Vec3 {
  const x = a.y * b.z - a.z * b.y;
  const y = a.z * b.x - a.x * b.z;
  const z = a.x * b.y - a.y * b.x;
  out.x = x;
  out.y = y;
  out.z = z;
  return out;
}

/** |v|. */
export function lengthVec3(v: Vec3): number {
  return Math.hypot(v.x, v.y, v.z);
}

/** Copies `q` into `out`. */
export function copyQuat(q: Quat, out: Quat = quat()): Quat {
  out.x = q.x;
  out.y = q.y;
  out.z = q.z;
  out.w = q.w;
  return out;
}

/** The Hamilton product a·b: rotating by `a·b` rotates by `b` first, then by `a`. */
export function multiplyQuat(a: Quat, b: Quat, out: Quat = quat()): Quat {
  const x = a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y;
  const y = a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x;
  const z = a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w;
  const w = a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z;
  out.x = x;
  out.y = y;
  out.z = z;
  out.w = w;
  return out;
}

/** The conjugate of `q`, which is its inverse when `q` is a unit quaternion. */
export function conjugateQuat(q: Quat, out: Quat = quat()): Quat {
  out.x = -q.x;
  out.y = -q.y;
  out.z = -q.z;
  out.w = q.w;
  return out;
}

/** `q` scaled to unit length. Returns the identity for a zero quaternion. */
export function normalizeQuat(q: Quat, out: Quat = quat()): Quat {
  const n = Math.hypot(q.x, q.y, q.z, q.w);
  if (n === 0) {
    out.x = 0;
    out.y = 0;
    out.z = 0;
    out.w = 1;
    return out;
  }
  out.x = q.x / n;
  out.y = q.y / n;
  out.z = q.z / n;
  out.w = q.w / n;
  return out;
}

/**
 * The unit quaternion that rotates by `angle` (rad, right-hand rule) about the unit vector `axis`.
 */
export function quatFromAxisAngle(axis: Vec3, angle: number, out: Quat = quat()): Quat {
  const s = Math.sin(angle / 2);
  out.x = axis.x * s;
  out.y = axis.y * s;
  out.z = axis.z * s;
  out.w = Math.cos(angle / 2);
  return out;
}

/**
 * Rotates `v` by the unit quaternion `q` (q·v·q*), in the same coordinates.
 *
 * Uses v' = v + 2w(u × v) + 2u × (u × v), with u the vector part of q.
 */
export function rotateVec3(q: Quat, v: Vec3, out: Vec3 = vec3()): Vec3 {
  return rotate(q.x, q.y, q.z, q.w, v, out);
}

/** Rotates `v` by the inverse of the unit quaternion `q` (q*·v·q). */
export function rotateVec3Inverse(q: Quat, v: Vec3, out: Vec3 = vec3()): Vec3 {
  return rotate(-q.x, -q.y, -q.z, q.w, v, out);
}

function rotate(ux: number, uy: number, uz: number, w: number, v: Vec3, out: Vec3): Vec3 {
  // t = 2 (u × v)
  const tx = 2 * (uy * v.z - uz * v.y);
  const ty = 2 * (uz * v.x - ux * v.z);
  const tz = 2 * (ux * v.y - uy * v.x);
  // v' = v + w t + u × t
  const x = v.x + w * tx + (uy * tz - uz * ty);
  const y = v.y + w * ty + (uz * tx - ux * tz);
  const z = v.z + w * tz + (ux * ty - uy * tx);
  out.x = x;
  out.y = y;
  out.z = z;
  return out;
}
