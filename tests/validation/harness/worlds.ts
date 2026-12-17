/**
 * Test worlds for the validation suite (docs/spec.md, section 11): analytic ground, no Rapier.
 *
 * A world is a ground (`GroundQuery`), the surface it carries, where the car starts, and for the
 * circle a path to follow. Positions are in the world frame (Y up, metres); headings follow
 * `VehicleState.heading` (0 facing world -Z, + counter-clockwise from above).
 */

import { FlatGround, PlaneGround, type GroundQuery } from '../../../src/physics/ground';
import { wrapAngle } from '../../../src/physics/frames';
import type { SurfaceId, Vec3 } from '../../../src/physics/types';
import type { VehicleStart } from '../../../src/physics/vehicle';
import { SEDAN } from '../../../src/physics/vehicles/sedan';

/** Where a path wants the car: signed lateral error and the path's heading at the car. */
export interface PathError {
  /** Distance to the right of the path, m (+ when the car must steer left to get back). */
  offsetRight: number;
  /** Path heading minus car heading, rad, wrapped to (-π, π] (+ when the path turns left of it). */
  headingError: number;
  /** Path curvature at the car, 1/m, + for a left turn. */
  curvature: number;
}

/** A path the test driver follows (./driver). */
export interface Path {
  /** Errors of a car at `position` (world frame) facing `heading`. */
  error(position: Readonly<Vec3>, heading: number, out: PathError): PathError;
}

/** A test world: ground, surface, start pose, and an optional path. */
export interface World {
  name: string;
  surface: SurfaceId;
  ground: GroundQuery;
  /** Start pose (speed is set by the run, see ./runner). */
  start: Omit<VehicleStart, 'speed'>;
  path?: Path;
}

/** Forward unit vector of a heading, world frame (horizontal). */
export function headingForward(heading: number, out: Vec3 = { x: 0, y: 0, z: 0 }): Vec3 {
  out.x = -Math.sin(heading);
  out.y = 0;
  out.z = -Math.cos(heading);
  return out;
}

/** Heading of a horizontal direction (x, z), rad (inverse of `headingForward`). */
export function headingOf(x: number, z: number): number {
  return Math.atan2(-x, -z);
}

/** Start at the origin, facing world -Z, centre of gravity at its static height above y = 0. */
const ORIGIN_START = {
  position: { x: 0, y: SEDAN.cgHeight, z: 0 },
  heading: 0,
} as const;

/** A level, unbounded pad with one surface (straight-line stops, step steer). */
export function flatPad(surface: SurfaceId): World {
  return {
    name: `flat pad, ${surface}`,
    surface,
    ground: new FlatGround(0, surface),
    start: { position: { ...ORIGIN_START.position }, heading: 0 },
  };
}

/**
 * A grade, rise over run (0.08 is the 8 % of spec 11 V10 and V12), climbing in the car's start
 * direction (world -Z), with one surface.
 */
export function grade(surface: SurfaceId, riseOverRun = 0.08): World {
  return {
    name: `${(riseOverRun * 100).toFixed(0)} % grade, ${surface}`,
    surface,
    ground: PlaneGround.withGrade(riseOverRun, surface),
    start: { position: { ...ORIGIN_START.position }, heading: 0 },
  };
}

/** A circle of radius `radius` on level ground, driven counter-clockwise (left) or clockwise. */
export class CirclePath implements Path {
  /** +1 for a left (counter-clockwise from above) circle, -1 for a right one. */
  readonly sign: 1 | -1;

  constructor(
    /** Centre, world frame (y ignored). */
    readonly centre: Readonly<Vec3>,
    /** Radius, m. */
    readonly radius: number,
    direction: 'left' | 'right',
  ) {
    this.sign = direction === 'left' ? 1 : -1;
  }

  error(position: Readonly<Vec3>, heading: number, out: PathError): PathError {
    const dx = position.x - this.centre.x;
    const dz = position.z - this.centre.z;
    const distance = Math.hypot(dx, dz);
    // Outside a left circle the car is to the right of the path.
    out.offsetRight = this.sign * (distance - this.radius);
    // Path heading: the radial direction turned by 90° toward the direction of travel.
    const radialHeading = headingOf(dx, dz);
    out.headingError = wrapAngle(radialHeading + (this.sign * Math.PI) / 2 - heading);
    out.curvature = this.sign / this.radius;
    return out;
  }

  /** Radial distance of a point from the centre, m (horizontal). */
  distance(position: Readonly<Vec3>): number {
    return Math.hypot(position.x - this.centre.x, position.z - this.centre.z);
  }
}

/**
 * A level pad with a circle of `radius` (default 100 m, spec 11 V6 to V9) marked on it, the car
 * starting on the circle at the origin, facing world -Z, tangent to it.
 */
export function circlePad(
  surface: SurfaceId,
  radius = 100,
  direction: 'left' | 'right' = 'left',
): World {
  const sign = direction === 'left' ? 1 : -1;
  // The car's left at heading 0 is world -X: a left circle is centred at x = -radius.
  const centre = { x: -sign * radius, y: 0, z: 0 };
  return {
    name: `${radius} m circle (${direction}), ${surface}`,
    surface,
    ground: new FlatGround(0, surface),
    start: { position: { ...ORIGIN_START.position }, heading: 0 },
    path: new CirclePath(centre, radius, direction),
  };
}

/** A straight line through the start along the start heading, as a path. */
export class LinePath implements Path {
  /** The line's left, world frame: its forward direction turned 90° left. */
  private readonly left: Vec3;

  constructor(
    readonly origin: Readonly<Vec3>,
    readonly heading: number,
  ) {
    this.left = headingForward(heading + Math.PI / 2);
  }

  error(position: Readonly<Vec3>, heading: number, out: PathError): PathError {
    const dx = position.x - this.origin.x;
    const dz = position.z - this.origin.z;
    out.offsetRight = -(dx * this.left.x + dz * this.left.z);
    out.headingError = wrapAngle(this.heading - heading);
    out.curvature = 0;
    return out;
  }
}
