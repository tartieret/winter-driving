/**
 * Ground queries: what the suspension rays hit (docs/spec.md, section 4.1; W4).
 *
 * The vehicle model asks the ground for the road point, normal and surface under each wheel. The
 * game implements `GroundQuery` with Rapier ray casts; tests use the planes below. All positions and
 * directions are in the world frame (Y up), in metres.
 */

import type { SurfaceId, Vec3 } from './types';

/** The result of a ray cast. The caller owns it and passes it in to be filled. */
export interface GroundHit {
  /** Hit point, m, world frame. */
  point: Vec3;
  /** Unit surface normal at the hit, world frame, pointing out of the ground. */
  normal: Vec3;
  /** Distance from the ray origin to the hit, m. */
  distance: number;
  /** Surface at the hit. */
  surface: SurfaceId;
}

/** A new, empty hit record. */
export function groundHit(): GroundHit {
  return {
    point: { x: 0, y: 0, z: 0 },
    normal: { x: 0, y: 1, z: 0 },
    distance: 0,
    surface: 'dryAsphalt',
  };
}

export interface GroundQuery {
  /**
   * Casts a ray against the ground's top side.
   *
   * @param originWorld ray origin, m, world frame
   * @param dirWorld unit ray direction, world frame
   * @param maxDistance longest hit distance accepted, m
   * @param out filled on a hit, left unspecified otherwise
   * @returns whether the ray hits within [0, maxDistance]
   */
  castRay(originWorld: Vec3, dirWorld: Vec3, maxDistance: number, out: GroundHit): boolean;
}

/** An infinite plane with one surface, hit from its top side only. */
export class PlaneGround implements GroundQuery {
  private readonly n: Vec3;
  private readonly offset: number;

  /**
   * @param point any point of the plane, m, world frame
   * @param normal the plane's upward normal, world frame (normalised here)
   * @param surface the plane's surface
   */
  constructor(
    point: Vec3,
    normal: Vec3,
    readonly surface: SurfaceId = 'dryAsphalt',
  ) {
    const len = Math.hypot(normal.x, normal.y, normal.z);
    this.n = { x: normal.x / len, y: normal.y / len, z: normal.z / len };
    this.offset = this.n.x * point.x + this.n.y * point.y + this.n.z * point.z;
  }

  /**
   * A plane through the world origin that climbs toward world -Z (the car's forward direction at
   * the identity orientation) at `grade`, rise over run (0.1 is a 10 % grade).
   */
  static withGrade(grade: number, surface: SurfaceId = 'dryAsphalt'): PlaneGround {
    // Height y = grade·(-z): normal ∝ (0, 1, grade).
    return new PlaneGround({ x: 0, y: 0, z: 0 }, { x: 0, y: 1, z: grade }, surface);
  }

  castRay(originWorld: Vec3, dirWorld: Vec3, maxDistance: number, out: GroundHit): boolean {
    const n = this.n;
    const height = n.x * originWorld.x + n.y * originWorld.y + n.z * originWorld.z - this.offset;
    const approach = -(n.x * dirWorld.x + n.y * dirWorld.y + n.z * dirWorld.z);
    // Origin under the plane, or ray parallel to it or moving away: no hit.
    if (height < 0 || approach <= 0) return false;
    const distance = height / approach;
    if (distance > maxDistance) return false;
    out.point.x = originWorld.x + dirWorld.x * distance;
    out.point.y = originWorld.y + dirWorld.y * distance;
    out.point.z = originWorld.z + dirWorld.z * distance;
    out.normal.x = n.x;
    out.normal.y = n.y;
    out.normal.z = n.z;
    out.distance = distance;
    out.surface = this.surface;
    return true;
  }
}

/** Flat, level ground at height `height`, m (the plane y = height). */
export class FlatGround extends PlaneGround {
  constructor(height = 0, surface: SurfaceId = 'dryAsphalt') {
    super({ x: 0, y: height, z: 0 }, { x: 0, y: 1, z: 0 }, surface);
  }
}
