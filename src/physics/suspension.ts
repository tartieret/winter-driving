/**
 * Suspension: per-corner spring and damper along the suspension axis, plus anti-roll bars
 * (docs/spec.md, section 4.1).
 *
 * For each corner a ray runs from the hardpoint along the body's -z axis to the ground. The
 * compression is how far the wheel has moved up from full droop; the corner force is
 *
 *   F = k·x + c·dx/dt + k_bump·max(0, x - x_bump) ± k_bar·(x_left - x_right),
 *
 * measured along the suspension axis, and the tire's vertical load is Fz = max(0, F). Weight
 * transfer comes out of these forces and the body's motion: nothing is added by hand. A corner whose
 * ray misses (wheel at full droop or off the ground) carries no load.
 *
 * Fz acts on the body at the contact point along the road normal, as the ground's reaction does
 * through the wheel: the suspension links carry the part of the reaction across the suspension
 * axis. Applying Fz along the tilted body axis instead would push a rolled or pitched body sideways
 * by Fz·sin(angle) with nothing on the road to cause it (about 8 % of the cornering force at 0.3 g).
 * The tire forces (in the road plane, at the same point) add to it. With every ground force at the
 * contact point, the roll and pitch centres are at ground level: no geometric (link) load transfer
 * and no jacking; all load transfer goes through the springs, dampers and anti-roll bars
 * (docs/owner-review.md, R8).
 *
 * A hit whose normal is within `MIN_CONTACT_COSINE` of perpendicular to the suspension axis (a curb
 * face, a snowbank wall, a mesh edge) is not a contact: the ray length h/(up·n) and the compression
 * rate both blow up there, and Fz along a near-horizontal normal would shove the car sideways. Such
 * faces are the body collider's job (W4).
 *
 * Nothing here allocates during a step.
 */

import type { RigidBody } from './body';
import { vehicleToWorldPosition, vehicleToWorldVector } from './frames';
import { groundHit, type GroundHit, type GroundQuery } from './ground';
import { vec3 } from './math';
import type { PerWheel, SurfaceId, Vec3 } from './types';
import type { Chassis, CornerSetup } from './vehicles/params';

/** One corner's suspension output for the step. */
export interface SuspensionCorner {
  /** Compression from full droop, m, ≥ 0; 0 when the wheel is off the ground. */
  compression: number;
  /** Rate of compression, m/s, positive when compressing; 0 when off the ground. */
  compressionRate: number;
  /**
   * Tire normal load Fz, N, ≥ 0: the suspension force, measured along the suspension axis; it acts
   * on the body along the road normal at the contact point.
   */
  load: number;
  /** Road point under the wheel, m, world frame; the ray's end at full droop when off the ground. */
  contactPoint: Vec3;
  /** Road normal at the contact point, world frame; the last one touched when off the ground. */
  normal: Vec3;
  /** Surface under the wheel; the last one touched when off the ground. */
  surface: SurfaceId;
  /** Whether the tire touches the ground this step. */
  inContact: boolean;
}

function corner(): SuspensionCorner {
  return {
    compression: 0,
    compressionRate: 0,
    load: 0,
    contactPoint: vec3(),
    normal: vec3(0, 1, 0),
    surface: 'dryAsphalt',
    inContact: false,
  };
}

/**
 * Smallest cosine between the suspension axis and the road normal for a hit to count as contact
 * (about 72.5°). Below it the corner is treated as off the ground. On any road the car can drive
 * (a 30 % grade is 17°, plus a few degrees of body roll or pitch) the cosine stays above 0.9.
 */
export const MIN_CONTACT_COSINE = 0.3;

/** Body z axis in vehicle coordinates. */
const UP_VEHICLE: Readonly<Vec3> = { x: 0, y: 0, z: 1 };

export class Suspension {
  /** Output per corner, in wheel order FL, FR, RL, RR. */
  readonly corners: PerWheel<SuspensionCorner> = [corner(), corner(), corner(), corner()];

  private readonly setup: PerWheel<CornerSetup>;
  private readonly hardpointWorld = vec3();
  private readonly up = vec3();
  private readonly down = vec3();
  private readonly pointVelocity = vec3();
  private readonly forceWorld = vec3();
  private readonly hit: GroundHit = groundHit();

  constructor(chassis: Chassis) {
    this.setup = chassis.corners;
  }

  /** Casts the four rays and fills `corners` (all but `load`, which `applyForces` sets). */
  measure(body: RigidBody, ground: GroundQuery): void {
    const up = vehicleToWorldVector(body.orientation, UP_VEHICLE, this.up);
    this.down.x = -up.x;
    this.down.y = -up.y;
    this.down.z = -up.z;
    for (let i = 0; i < 4; i++) {
      const s = this.setup[i as 0];
      const c = this.corners[i as 0];
      const hp = vehicleToWorldPosition(
        body.position,
        body.orientation,
        s.hardpoint,
        this.hardpointWorld,
      );
      const hit = this.hit;
      const n = hit.normal;
      if (
        ground.castRay(hp, this.down, s.maxLength, hit) &&
        up.x * n.x + up.y * n.y + up.z * n.z >= MIN_CONTACT_COSINE
      ) {
        c.inContact = true;
        c.compression = s.maxLength - hit.distance;
        // The ray length d = h / (up·n), with h the hardpoint's height above the road plane;
        // dx/dt = -dd/dt = -(v·n) / (up·n), the axis' own turning neglected (second order).
        // up·n ≥ MIN_CONTACT_COSINE, so the division stays bounded.
        const v = body.pointVelocityWorld(hp, this.pointVelocity);
        const cosine = up.x * n.x + up.y * n.y + up.z * n.z;
        c.compressionRate = -(v.x * n.x + v.y * n.y + v.z * n.z) / cosine;
        c.contactPoint.x = hit.point.x;
        c.contactPoint.y = hit.point.y;
        c.contactPoint.z = hit.point.z;
        c.normal.x = n.x;
        c.normal.y = n.y;
        c.normal.z = n.z;
        c.surface = hit.surface;
      } else {
        c.inContact = false;
        c.compression = 0;
        c.compressionRate = 0;
        c.contactPoint.x = hp.x + this.down.x * s.maxLength;
        c.contactPoint.y = hp.y + this.down.y * s.maxLength;
        c.contactPoint.z = hp.z + this.down.z * s.maxLength;
      }
    }
  }

  /** Computes each corner's load from the last `measure` and applies it to the body. */
  applyForces(body: RigidBody): void {
    for (let i = 0; i < 4; i++) {
      const s = this.setup[i as 0];
      const c = this.corners[i as 0];
      if (!c.inContact) {
        c.load = 0;
        continue;
      }
      // Left and right of the same axle: FL/FR = 0/1, RL/RR = 2/3.
      const other = this.corners[(i ^ 1) as 0];
      const sign = i % 2 === 0 ? 1 : -1; // left minus right
      const left = sign > 0 ? c : other;
      const right = sign > 0 ? other : c;
      const bar = s.antiRollBarRate * (left.compression - right.compression) * sign;
      const bump = Math.max(0, c.compression - s.bumpStopCompression) * s.bumpStopRate;
      const f = s.springRate * c.compression + s.damperRate * c.compressionRate + bump + bar;
      const load = f > 0 ? f : 0;
      c.load = load;
      const n = c.normal;
      this.forceWorld.x = n.x * load;
      this.forceWorld.y = n.y * load;
      this.forceWorld.z = n.z * load;
      body.addForceAtPoint(this.forceWorld, c.contactPoint);
    }
  }

  /** `measure` then `applyForces`. */
  update(body: RigidBody, ground: GroundQuery): void {
    this.measure(body, ground);
    this.applyForces(body);
  }
}

/**
 * Wheel centre of a corner, m, vehicle frame, for a given compression: below the hardpoint by the
 * bump travel left (the hardpoint is the wheel centre's position at full bump).
 */
export function wheelCentreVehicle(
  setup: CornerSetup,
  compression: number,
  out: Vec3 = vec3(),
): Vec3 {
  out.x = setup.hardpoint.x;
  out.y = setup.hardpoint.y;
  out.z = setup.hardpoint.z - (setup.bumpStopCompression - compression);
  return out;
}
