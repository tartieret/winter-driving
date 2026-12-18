/**
 * Where a free-drive car goes back to after it leaves the road or hits something (issue #44): the
 * nearest safe point behind it, on the centre of its lane, facing along the road, at rest.
 *
 * Pure logic on the scenario data and the road geometry (no DOM, no clock): the caller passes the
 * car's position, velocity and heading (from `VehicleState`) and gets a `StartState`, which the
 * worker places like any start state (src/worker/placement.ts). Nothing here acts on a running
 * car: a reset is a new start, as the "back to the start" key is (Product Rule 1).
 *
 * The rules:
 * - **Road:** the road whose centreline is nearest the car in plan (the first on a tie).
 * - **Direction of travel:** along the road the way the car was moving, from its velocity when it
 *   moves faster than `RESET_TRAVEL_SPEED`, else from its heading. A car that spun and slid
 *   tail first still goes back to the lane it was driving in.
 * - **Past an end:** a car beyond either end of the road, going away from it, is turned around:
 *   the direction of travel is reversed, so it goes back onto the road at the end.
 * - **Lane:** the right-hand lane for that direction (traffic keeps right in BC): offset
 *   -width/4 going toward increasing station, +width/4 going the other way, the relative heading
 *   0 or π.
 * - **Behind:** `RESET_BACKOFF` back from the car's station against the direction of travel, so
 *   the driver approaches the place again rather than starting on it.
 * - **Safe:** at least `RESET_END_MARGIN` from either end of the road, and no cone, stopped car or
 *   guard rail across the lane within `RESET_OBJECT_CLEARANCE` along the road (a rail beside the
 *   lane, beyond the paved edge, does not block it).
 * - **Nearest:** from that station the search steps back by `RESET_SEARCH_STEP`, then, if nothing
 *   behind is safe, forward; the first safe station wins.
 *
 * Distances are calibration values (docs/owner-review.md, R32).
 */

import type { AidSwitches, Vec3 } from '../physics/types';
import { sampleRoad, stationAt, type RoadGeometry } from './geometry';
import type { Scenario, ScenarioObject, StartState } from './types';

/** How far behind the car the reset point is, along the road, m. */
export const RESET_BACKOFF = 30;
/** Step of the search for a safe station, m. */
export const RESET_SEARCH_STEP = 5;
/** Closest a reset point comes to either end of its road, m. */
export const RESET_END_MARGIN = 10;
/** Length of clear lane kept before and after a reset point, m. */
export const RESET_OBJECT_CLEARANCE = 15;
/** Lateral margin beyond the lane's edges that an object must keep clear of, m. */
export const RESET_LANE_MARGIN = 0.3;
/** Speed above which the velocity, not the heading, gives the direction of travel, m/s. */
export const RESET_TRAVEL_SPEED = 1;

/** What the reset reads of the car (fields of `VehicleState`, world frame). */
export interface ResetCar {
  position: Readonly<Pick<Vec3, 'x' | 'z'>>;
  velocityWorld: Readonly<Pick<Vec3, 'x' | 'z'>>;
  /** World-frame heading, rad (0 facing world -Z, + counter-clockwise from above). */
  heading: number;
}

/** A reset point: a pose on a road, as a start state's road fields. */
export interface SafeResetPoint {
  road: string;
  /** m */
  station: number;
  /** Centre of the lane, m, + left. */
  offset: number;
  /** 0 facing toward increasing station, π facing the other way. */
  relativeHeading: number;
  /** +1 toward increasing station, -1 the other way. */
  direction: 1 | -1;
}

/** Plan forward direction (x, z) of a heading. */
function forward(heading: number): { x: number; z: number } {
  return { x: -Math.sin(heading), z: -Math.cos(heading) };
}

/** Lateral extent of an object, as an offset range, m (a point for a cone or a rail). */
function objectOffsets(object: ScenarioObject): [number, number] {
  // A stopped car is about 1.85 m wide (src/worker/world/objects.ts); allow for its turn as well.
  const half = object.kind === 'stoppedCar' ? 1.5 : object.kind === 'cone' ? 0.2 : 0.1;
  return [object.offset - half, object.offset + half];
}

/** Station range an object covers, m. */
function objectStations(object: ScenarioObject): [number, number] {
  if (object.kind === 'guardRail') return [object.stationStart, object.stationEnd];
  const half = object.kind === 'stoppedCar' ? 2.5 : 0.2;
  return [object.station - half, object.station + half];
}

/** Whether the lane at `station`, between `laneMin` and `laneMax` offsets, is clear of objects. */
function laneClear(
  objects: readonly ScenarioObject[],
  road: string,
  station: number,
  laneMin: number,
  laneMax: number,
): boolean {
  for (const object of objects) {
    if (object.road !== road) continue;
    const [s0, s1] = objectStations(object);
    if (s1 < station - RESET_OBJECT_CLEARANCE || s0 > station + RESET_OBJECT_CLEARANCE) continue;
    const [o0, o1] = objectOffsets(object);
    if (o1 < laneMin - RESET_LANE_MARGIN || o0 > laneMax + RESET_LANE_MARGIN) continue;
    return false;
  }
  return true;
}

/**
 * The nearest safe reset point behind the car (see the file header), or null when the scenario
 * has no road with a safe station in the car's lane.
 *
 * @param geometries the scenario's road geometries, in scenario order (`buildRoadGeometry`)
 */
export function safeResetPoint(
  scenario: Readonly<Scenario>,
  geometries: readonly RoadGeometry[],
  car: Readonly<ResetCar>,
): SafeResetPoint | null {
  let geometry: RoadGeometry | undefined;
  let located = Number.NaN;
  let nearest = Infinity;
  for (const g of geometries) {
    const location = stationAt(g, car.position);
    if (location.distance < nearest) {
      nearest = location.distance;
      geometry = g;
      located = location.station;
    }
  }
  if (!geometry) return null;

  const tangent = sampleRoad(geometry, located);
  const along = forward(tangent.heading);
  const vx = car.velocityWorld.x;
  const vz = car.velocityWorld.z;
  const moving = Math.hypot(vx, vz) > RESET_TRAVEL_SPEED;
  const travel = moving ? { x: vx, z: vz } : forward(car.heading);
  const length = geometry.length;
  const heading: 1 | -1 = travel.x * along.x + travel.z * along.z >= 0 ? 1 : -1;
  // Beyond an end of the road and still going away from it: turned around, back onto the road.
  const pastEnd = (located <= 0 && heading < 0) || (located >= length && heading > 0);
  const direction: 1 | -1 = pastEnd ? (-heading as 1 | -1) : heading;

  const lo = Math.min(RESET_END_MARGIN, length / 2);
  const hi = Math.max(length - RESET_END_MARGIN, length / 2);
  const clamp = (s: number): number => Math.min(Math.max(s, lo), hi);
  const first = clamp(located - direction * RESET_BACKOFF);
  const sample = sampleRoad(geometry, first);
  const road = geometry.road.id;

  const tryStation = (station: number): SafeResetPoint | null => {
    sampleRoad(geometry, station, sample);
    const lane = sample.width / 2;
    const offset = (-direction * sample.width) / 4;
    const laneMin = direction > 0 ? -lane : 0;
    const laneMax = direction > 0 ? 0 : lane;
    if (!laneClear(scenario.objects, road, station, laneMin, laneMax)) return null;
    return { road, station, offset, relativeHeading: direction > 0 ? 0 : Math.PI, direction };
  };

  // Behind the car first (against the direction of travel), then ahead of the first candidate.
  for (let k = 0; ; k++) {
    const station = first - direction * k * RESET_SEARCH_STEP;
    if (station < lo - 1e-9 || station > hi + 1e-9) break;
    const point = tryStation(station);
    if (point) return point;
  }
  for (let k = 1; ; k++) {
    const station = first + direction * k * RESET_SEARCH_STEP;
    if (station < lo - 1e-9 || station > hi + 1e-9) break;
    const point = tryStation(station);
    if (point) return point;
  }
  return null;
}

/**
 * The start state of a reset: the scenario's start state moved to the safe point, at rest. `aids`
 * keeps the driver's current aid switches (default: the scenario's). Null when there is no safe
 * point (the caller then falls back to the scenario's own start).
 */
export function safeResetStart(
  scenario: Readonly<Scenario>,
  geometries: readonly RoadGeometry[],
  car: Readonly<ResetCar>,
  aids: Readonly<AidSwitches> = scenario.start.aids,
): StartState | null {
  const point = safeResetPoint(scenario, geometries, car);
  if (!point) return null;
  return {
    ...scenario.start,
    road: point.road,
    station: point.station,
    offset: point.offset,
    relativeHeading: point.relativeHeading,
    speed: 0,
    aids: { ...aids },
  };
}
