/**
 * Static collider shapes and poses for a scenario's objects (docs/spec.md, sections 6.1 and 6.3):
 * cones, stopped cars and guard rails, placed on the road with the shared road geometry
 * (src/scenarios/geometry.ts). Pure TypeScript, so the placement is tested without Rapier.
 *
 * Each object stands on the road surface at its station and offset, turned to the road's heading
 * (plus its own relative heading), pitched to the grade and rolled to the bank, so it sits flat on
 * the surface. The sizes are typical real objects, not tuned (docs/owner-review.md, R13).
 */

import { multiplyQuat, quat, quatFromAxisAngle, rotateVec3 } from '../../physics/math';
import type { Quat, Vec3 } from '../../physics/types';
import {
  roadSurfacePoint,
  sampleRoad,
  type CentrelineSample,
  type RoadGeometry,
} from '../../scenarios/geometry';
import type { ScenarioObject } from '../../scenarios/types';

/** A highway traffic cone (a 71 cm, 28 in cone), m. */
export const CONE_SIZE = { height: 0.71, baseRadius: 0.18 } as const;

/**
 * Mass of a highway cone, kg (estimate, calibration; owner-review R22): 28 in cones weigh about
 * 3 to 4.5 kg with their weighted base. A car knocks a cone away; it does not stop on one.
 */
export const CONE_MASS = 4.5;

/**
 * Mass an object shows the car's body in a collision, kg (src/physics/collision.ts). Only a cone is
 * light enough to be knocked away; a stopped car and a guard rail do not move (`Infinity`).
 */
export function objectMass(kind: ScenarioObject['kind']): number {
  return kind === 'cone' ? CONE_MASS : Infinity;
}

/** A stopped mid-size car, as a box from the road to the roof, m. */
export const STOPPED_CAR_SIZE = { length: 4.8, width: 1.85, height: 1.45 } as const;

/** A W-beam guard rail, as a box from the road to the top of the rail, m. */
export const GUARD_RAIL_SIZE = { height: 0.75, thickness: 0.2 } as const;

/** Longest straight piece of a guard rail along a curve, m (the rail is a chain of boxes). */
export const GUARD_RAIL_PIECE = 2;

/** One static collider: a box or an upright cone, centred at `position`, turned by `rotation`. */
export type ObjectShape =
  | { kind: 'cuboid'; halfExtents: Vec3; position: Vec3; rotation: Quat }
  | { kind: 'cone'; halfHeight: number; radius: number; position: Vec3; rotation: Quat };

const X_AXIS: Readonly<Vec3> = { x: 1, y: 0, z: 0 };
const Y_AXIS: Readonly<Vec3> = { x: 0, y: 1, z: 0 };
const Z_AXIS: Readonly<Vec3> = { x: 0, y: 0, z: 1 };

/**
 * The rotation that takes an object's rest pose (forward -Z, up +Y, as the world frame and the
 * car) to a heading, a pitch and a roll: yaw about world Y, then pitch about the object's x axis
 * (+ nose up), then roll about its z axis (+ left side down, as a road's bank).
 */
export function objectRotation(heading: number, pitch: number, roll: number): Quat {
  const yaw = quatFromAxisAngle(Y_AXIS, heading);
  const nose = quatFromAxisAngle(X_AXIS, pitch);
  const side = quatFromAxisAngle(Z_AXIS, roll);
  return multiplyQuat(multiplyQuat(yaw, nose), side, quat());
}

/** The centre of a shape of height `height` standing on `base`, along the rotated up axis. */
function standingCentre(base: Vec3, rotation: Quat, height: number): Vec3 {
  const up = rotateVec3(rotation, Y_AXIS);
  return {
    x: base.x + (up.x * height) / 2,
    y: base.y + (up.y * height) / 2,
    z: base.z + (up.z * height) / 2,
  };
}

/** Rotation of something sitting on the road at a sample, turned by `relativeHeading`. */
function onRoad(sample: CentrelineSample, relativeHeading: number): Quat {
  return objectRotation(sample.heading + relativeHeading, Math.atan(sample.grade), sample.bank);
}

/**
 * The collider shapes of one object.
 *
 * @param geometry the geometry of the object's road
 */
export function objectShapes(object: ScenarioObject, geometry: RoadGeometry): ObjectShape[] {
  switch (object.kind) {
    case 'cone': {
      const sample = sampleRoad(geometry, object.station);
      const rotation = onRoad(sample, 0);
      const base = roadSurfacePoint(sample, object.offset);
      return [
        {
          kind: 'cone',
          halfHeight: CONE_SIZE.height / 2,
          radius: CONE_SIZE.baseRadius,
          position: standingCentre(base, rotation, CONE_SIZE.height),
          rotation,
        },
      ];
    }
    case 'stoppedCar': {
      const sample = sampleRoad(geometry, object.station);
      const rotation = onRoad(sample, object.relativeHeading);
      const base = roadSurfacePoint(sample, object.offset);
      const s = STOPPED_CAR_SIZE;
      return [
        {
          kind: 'cuboid',
          halfExtents: { x: s.width / 2, y: s.height / 2, z: s.length / 2 },
          position: standingCentre(base, rotation, s.height),
          rotation,
        },
      ];
    }
    case 'guardRail': {
      // Past the paved edge the rail stands on the road's plane extended, not on the terrain (the
      // snowbank rises there). The car's body meets it there too (#19); the renderer should draw
      // it on the same plane (docs/owner-review.md, R13 and R22).
      const span = object.stationEnd - object.stationStart;
      const pieces = Math.max(1, Math.ceil(span / GUARD_RAIL_PIECE));
      const shapes: ObjectShape[] = [];
      const sample = sampleRoad(geometry, object.stationStart);
      const a = roadSurfacePoint(sample, object.offset);
      const b: Vec3 = { x: 0, y: 0, z: 0 };
      for (let i = 1; i <= pieces; i++) {
        const station = object.stationStart + (span * i) / pieces;
        const bank = sampleRoad(geometry, station - span / pieces / 2, sample).bank;
        roadSurfacePoint(sampleRoad(geometry, station, sample), object.offset, b);
        // The piece runs along the chord from a to b: forward = (b - a), heading and pitch from it.
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const dz = b.z - a.z;
        const run = Math.hypot(dx, dz);
        const heading = Math.atan2(-dx, -dz);
        const rotation = objectRotation(heading, Math.atan2(dy, run), bank);
        const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, z: (a.z + b.z) / 2 };
        shapes.push({
          kind: 'cuboid',
          halfExtents: {
            x: GUARD_RAIL_SIZE.thickness / 2,
            y: GUARD_RAIL_SIZE.height / 2,
            z: Math.hypot(run, dy) / 2,
          },
          position: standingCentre(mid, rotation, GUARD_RAIL_SIZE.height),
          rotation,
        });
        a.x = b.x;
        a.y = b.y;
        a.z = b.z;
      }
      return shapes;
    }
  }
}
