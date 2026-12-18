/**
 * Puts the car at a scenario's start state (docs/spec.md, section 6.1): on the start road at its
 * station and lateral offset, heading along the road plus the relative heading, settled on the
 * ground in static equilibrium (`settleVehicle`) with the start speed.
 *
 * These are initial conditions, set once before the first step (Product Rule 1); nothing here acts
 * on the car during the run. The scenario runtime (./runRules.ts) watches the run from there.
 *
 * The start state's `gear` is not applied: the MVP gearbox is automatic (src/physics/drivetrain.ts)
 * and picks the gear from the start speed (owner-review R16).
 */

import type { DriverAids } from '../physics/aids/hook';
import type { GroundQuery } from '../physics/ground';
import { createVehicle, settleVehicle, type Vehicle, type VehicleStart } from '../physics/vehicle';
import type { VehicleParams } from '../physics/vehicles/params';
import { roadSurfacePoint, sampleRoad, type RoadGeometry } from '../scenarios/geometry';
import type { StartState } from '../scenarios/types';

/** The pose and speed of a start state on its road (`VehicleStart`). */
export function vehicleStartOnRoad(
  start: Readonly<StartState>,
  geometries: readonly RoadGeometry[],
  cgHeight: number,
): VehicleStart {
  const geometry = geometries.find((g) => g.road.id === start.road);
  if (!geometry) throw new Error(`start on unknown road "${start.road}"`);
  const sample = sampleRoad(geometry, start.station);
  const point = roadSurfacePoint(sample, start.offset);
  return {
    // `settleVehicle` drops the car onto the ground under this point.
    position: { x: point.x, y: point.y + cgHeight, z: point.z },
    // Road and vehicle headings share the convention: 0 facing world -Z, + counter-clockwise.
    heading: sample.heading + start.relativeHeading,
    speed: start.speed,
  };
}

/**
 * A car at the start state, settled on `ground`, brakes released, time 0.
 *
 * @param aids the car's driver aids; reset by `settleVehicle`
 */
export function placeVehicle(
  params: Readonly<VehicleParams>,
  start: Readonly<StartState>,
  geometries: readonly RoadGeometry[],
  ground: GroundQuery,
  aids: DriverAids,
): Vehicle {
  const vehicle = createVehicle(
    params,
    vehicleStartOnRoad(start, geometries, params.cgHeight),
    aids,
  );
  settleVehicle(vehicle, ground, { brake: 0 });
  return vehicle;
}
