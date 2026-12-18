/**
 * Contract: the scenario format (docs/spec.md, section 6.1; docs/workflow.md, section 6).
 *
 * A scenario (a drill or a free-drive road) is data: road geometry, terrain, surface patches,
 * static objects, markers, the car's start state, run rules and scoring hooks. The road builder,
 * the worker runtime, the drills and the coach all read this format. Scenario data is untrusted
 * input: run it through `validateScenario` (`./validate.ts`) before use (docs/workflow.md,
 * section 9).
 *
 * Product Rule 1: nothing in this format applies a force, a grip change or an input to the car.
 * A scenario sets the geometry, the surface (by `SurfaceId`, whose grip is set by the surface
 * model, never here), the static objects and the start state (position, speed, gear, aids), and the
 * physics produces the skid. Do not add a field that scales friction, pushes the car, triggers a
 * skid or drives the controls during a run.
 *
 * Units are SI (m, s, rad, m/s) unless a field name says otherwise. Grades are rise over run
 * (dimensionless) and curvatures are 1/m.
 *
 * Road frame:
 * - **Station:** distance along a road's centreline from its start, m, 0 at the start pose,
 *   measured in plan (on the horizontal projection, so a grade is rise over station).
 * - **Offset:** lateral distance from the centreline, m, measured horizontally, positive to the
 *   left when facing the direction of increasing station (ISO 8855 sign, as the vehicle frame's
 *   y). `./geometry.ts` turns stations and offsets into world points.
 * - **Heading** (start pose): world-frame yaw, rad, 0 facing world -Z, positive counter-clockwise
 *   seen from above, as `VehicleState.heading` (src/physics/types.ts).
 * - **Relative heading** (objects, start state): angle from the road's tangent at that station,
 *   rad, positive to the left (counter-clockwise seen from above).
 */

import type { AidSwitches, SurfaceId, Vec3 } from '../physics/types';

/** Version of this format. Bump it on a change that old scenario data cannot satisfy. */
export const SCENARIO_FORMAT_VERSION = 1;

// ---------------------------------------------------------------------------------------------
// Road geometry
// ---------------------------------------------------------------------------------------------

/**
 * Fields every centreline segment carries. Grade and bank are constant over the segment; the road
 * builder blends them between segments.
 */
export interface SegmentBase {
  /** Length along the centreline, m, > 0. */
  length: number;
  /** Longitudinal grade, rise over run, dimensionless, + uphill in the direction of travel. */
  grade: number;
  /**
   * Cross slope (superelevation), rad, + when the left edge is lower than the right. A left-hand
   * curve (radius > 0) is banked into the curve when bank > 0, a right-hand curve when bank < 0.
   */
  bank: number;
  /** Paved width, edge to edge, m, > 0. The centreline sits in the middle. */
  width: number;
}

/** A straight segment. */
export interface StraightSegment extends SegmentBase {
  kind: 'straight';
}

/** A constant-radius arc. */
export interface ArcSegment extends SegmentBase {
  kind: 'arc';
  /** Signed radius of the centreline, m, + turns left, |radius| >= 10. */
  radius: number;
}

/** A clothoid (Euler spiral): curvature changes linearly with station over the segment. */
export interface ClothoidSegment extends SegmentBase {
  kind: 'clothoid';
  /** Curvature at the segment start, 1/m, + turns left. */
  curvatureStart: number;
  /** Curvature at the segment end, 1/m, + turns left. */
  curvatureEnd: number;
}

export type RoadSegment = StraightSegment | ArcSegment | ClothoidSegment;
export const SEGMENT_KINDS = [
  'straight',
  'arc',
  'clothoid',
] as const satisfies readonly RoadSegment['kind'][];

/** Where a road starts in the world. */
export interface RoadStartPose {
  /** Centreline start point, m, world frame (Three.js, Y up). */
  position: Vec3;
  /** World-frame heading of the centreline at station 0, rad (see the file header). */
  heading: number;
}

/**
 * One road: a centreline built from segments laid end to end. A scenario may hold several (the
 * training area has a pad, a curve, a lane-change lane and a grade).
 */
export interface Road {
  /** Identifier, unique in the scenario; other entries refer to the road by it. */
  id: string;
  start: RoadStartPose;
  /** At least one segment. The road's length is the sum of their lengths. */
  segments: RoadSegment[];
  /** Surface of the whole road where no patch overrides it. */
  surface: SurfaceId;
}

/** A station range on one road, stationStart < stationEnd, both within the road's length. */
export interface StationRange {
  road: string;
  /** m */
  stationStart: number;
  /** m */
  stationEnd: number;
}

// ---------------------------------------------------------------------------------------------
// Terrain, surfaces, objects, markers
// ---------------------------------------------------------------------------------------------

/** The heightfield around the roads (spec 6.1). */
export interface Terrain {
  /** Seed of the terrain generator, an integer in 0..2^32-1 (deterministic). */
  seed: number;
  /** How far the heightfield reaches beyond each road edge, m, > 0. */
  extent: number;
  /** Height of the snowbanks along the road edges, m, >= 0 (0: no snowbank). */
  snowbankHeight: number;
  /** Surface of the terrain off the road. */
  surface: SurfaceId;
  /** Spans where a road crosses on a bridge: the terrain falls away under the deck. */
  bridges: StationRange[];
}

/**
 * A surface override on part of a road: stations stationStart..stationEnd and offsets
 * offsetMin..offsetMax. Where patches overlap, the later one in the list wins.
 */
export interface SurfacePatch extends StationRange {
  /** m, + left, offsetMin < offsetMax, both within the road's half-width. */
  offsetMin: number;
  /** m */
  offsetMax: number;
  surface: SurfaceId;
}

/** A traffic cone, a static collider. */
export interface ConeObject {
  kind: 'cone';
  road: string;
  /** m */
  station: number;
  /** m, + left */
  offset: number;
}

/** A parked or stopped car, a static collider (it never moves in the MVP). */
export interface StoppedCarObject {
  kind: 'stoppedCar';
  road: string;
  /** m */
  station: number;
  /** m, + left */
  offset: number;
  /** Heading relative to the road tangent, rad, + left, within -π..π. */
  relativeHeading: number;
}

/** A guard rail along a station range at a fixed offset, a static collider. */
export interface GuardRailObject extends StationRange {
  kind: 'guardRail';
  /** m, + left */
  offset: number;
}

export type ScenarioObject = ConeObject | StoppedCarObject | GuardRailObject;
export const OBJECT_KINDS = [
  'cone',
  'stoppedCar',
  'guardRail',
] as const satisfies readonly ScenarioObject['kind'][];

/**
 * A line across the road at a station (a braking line, a start or finish line, a gate between
 * offsetMin and offsetMax). End conditions and drill prompts refer to markers by id; the prompt
 * text lives in src/ui/strings.ts (spec 8.5), keyed by `prompt`.
 */
export interface Marker {
  /** Identifier, unique in the scenario. */
  id: string;
  road: string;
  /** m */
  station: number;
  /** m, + left, offsetMin < offsetMax: the part of the line that counts as crossing it. */
  offsetMin: number;
  /** m */
  offsetMax: number;
  /** Paint the line on the road (true) or keep it invisible (false). */
  visible: boolean;
  /** Key of the drill prompt shown when the car crosses it, or null. */
  prompt: string | null;
}

// ---------------------------------------------------------------------------------------------
// Start state, run rules, scoring
// ---------------------------------------------------------------------------------------------

/**
 * The car's state when the run starts. These are initial conditions, set once before the first
 * step; nothing here acts on the car during the run.
 */
export interface StartState {
  road: string;
  /** m, within the road's length. */
  station: number;
  /** m, + left, within the road's half-width. */
  offset: number;
  /** Car heading relative to the road tangent, rad, + left, within -π..π. */
  relativeHeading: number;
  /** Forward speed, m/s, 0..60. */
  speed: number;
  /** Gear: 0 neutral, 1..6 forward (reverse is not selectable in the MVP). */
  gear: number;
  /** Aids switched on at the start. */
  aids: AidSwitches;
  /** Whether the driver may switch aids during the run (false: the drill fixes them). */
  driverMayChangeAids: boolean;
}

/** How a run ended, for the outcome part of the score (spec 8.4). */
export type RunOutcome = 'completed' | 'failed';
export const RUN_OUTCOMES = ['completed', 'failed'] as const satisfies readonly RunOutcome[];

/**
 * The car has stopped: speed below `speedThreshold` for `holdTime`. It counts only once the car has
 * been faster than the threshold during the run, so a drill that starts at rest does not end at
 * once.
 */
export interface StoppedCondition {
  kind: 'stopped';
  /** m/s, > 0 */
  speedThreshold: number;
  /** s, >= 0 */
  holdTime: number;
  outcome: RunOutcome;
}

/** The car's centre of gravity crossed a marker in the direction of increasing station. */
export interface CrossedLineCondition {
  kind: 'crossedLine';
  /** Id of a marker. */
  marker: string;
  outcome: RunOutcome;
  /**
   * Optional heading check, rad, in (0, π]: the crossing meets the condition only when the car's
   * heading is within this angle of the road's direction where it crosses, so a car that spun and
   * slides over the line tail first does not (owner-review R29). The crossing is still a run event.
   * Absent: any heading.
   */
  headingTolerance?: number;
}

/** Which wheels a `leftRoad` condition waits for. */
export type LeftRoadWheels = 'all' | 'any';
export const LEFT_ROAD_WHEELS = ['all', 'any'] as const satisfies readonly LeftRoadWheels[];

/**
 * The wheels are beyond the road edges: every wheel (the default), or, with `wheels: 'any'`, at
 * least one. A wheel is beyond an edge when its centre, in plan, is more than `edgeMargin` past it
 * (or past a road end). Both fields are optional and absent means the original rule (every wheel,
 * at the edge), so older scenario data reads the same.
 */
export interface LeftRoadCondition {
  kind: 'leftRoad';
  outcome: RunOutcome;
  /**
   * Optional: `'any'` meets the condition as soon as one wheel is off every road, for a drill
   * where reaching the snowbank already means the car did not hold the road (owner-review R42).
   * Absent: `'all'`.
   */
  wheels?: LeftRoadWheels;
  /**
   * Optional distance beyond the paved edge a wheel centre must pass to count as off the road, m,
   * 0 or more (at most `SCENARIO_LIMITS.maxEdgeMargin`). Absent: 0.
   */
  edgeMargin?: number;
}

/** The body touched a static collider (spec 6.3: `VehicleState.collision`). */
export interface CollisionCondition {
  kind: 'collision';
  outcome: RunOutcome;
}

export type EndCondition =
  StoppedCondition | CrossedLineCondition | LeftRoadCondition | CollisionCondition;
export const END_CONDITION_KINDS = [
  'stopped',
  'crossedLine',
  'leftRoad',
  'collision',
] as const satisfies readonly EndCondition['kind'][];

export interface RunRules {
  /** Time limit of a run, s, > 0, or null for none (free drive). */
  timeLimit: number | null;
  /**
   * The run ends at the first condition met. Empty in free drive. A drill has at least one
   * condition with the outcome "completed", so it can end and can be passed.
   */
  endConditions: EndCondition[];
}

/**
 * The technique checks of spec 8.4 ("Correct technique"), one per thing a drill teaches. The
 * scoring (#46) implements them; the wording the coach uses for each lives in src/ui/strings.ts.
 */
export const TECHNIQUE_CHECK_IDS = [
  /** Drill 1: brake progressively, without locking the wheels on snow. */
  'progressiveBraking',
  /** Drills 1 and 4: gentle throttle when pulling away, wheels not spinning up. */
  'gentleThrottle',
  /** Drill 2: press the brake hard and hold it while ABS works. */
  'pressAndHoldWithAbs',
  /** Drill 2: no pumping during an ABS stop (spec 8.2, pumping event). */
  'noAbsPumping',
  /** Drill 2: steer around the obstacle while braking. */
  'steerAroundObstacle',
  /** Drill 3: with ABS off, ease off a locked brake to get steering back. */
  'releaseLockedBrakesToSteer',
  /** Drills 5 to 7: ease off the throttle and brake in a skid. */
  'easeOffInSkid',
  /** Drill 5: no added steering lock in understeer. */
  'noAddedLockInUndersteer',
  /** Drill 6: brake released in a rear-wheel skid. */
  'brakeReleasedInRearSkid',
  /** Drills 6 and 7: look and steer where you want to go. */
  'steerTowardIntendedPath',
  /** Drill 7: straighten the wheels as the car straightens. */
  'straightenAsCarRecovers',
] as const;
export type TechniqueCheckId = (typeof TECHNIQUE_CHECK_IDS)[number];

/** Scoring hooks of a drill (spec 8.4). */
export interface ScoringHooks {
  /** Prevention: the drill's safe speed, m/s, > 0, checked over `safeSpeedZone`. */
  safeSpeed: number;
  /** Where the safe speed applies. */
  safeSpeedZone: StationRange;
  /** The technique checks this drill scores, at least one, no duplicates. */
  techniqueChecks: TechniqueCheckId[];
  // The drill's reference input traces (spec 8.3) are not scenario data: each belongs to a part
  // of the drill (`DrillPart.referenceTrace`, ./drills.ts; issue #51).
}

// ---------------------------------------------------------------------------------------------
// Scenario
// ---------------------------------------------------------------------------------------------

export type ScenarioKind = 'drill' | 'freeDrive';
export const SCENARIO_KINDS = ['drill', 'freeDrive'] as const satisfies readonly ScenarioKind[];

/** Visual-only scenery: changes what the driver sees, never the physics. */
export interface Scenery {
  /** Shaded corners (spec 6.2: visual only in the MVP, the surface stays the same). */
  shaded: StationRange[];
}

export interface Scenario {
  formatVersion: typeof SCENARIO_FORMAT_VERSION;
  /** Identifier, also the key of the scenario's title in src/ui/strings.ts. */
  id: string;
  kind: ScenarioKind;
  /** At least one road. */
  roads: Road[];
  terrain: Terrain;
  surfacePatches: SurfacePatch[];
  objects: ScenarioObject[];
  markers: Marker[];
  scenery: Scenery;
  start: StartState;
  run: RunRules;
  /** Required for a drill, null in free drive. */
  scoring: ScoringHooks | null;
}

/** Length of a road's centreline, m: the sum of its segment lengths. */
export function roadLength(road: Pick<Road, 'segments'>): number {
  let length = 0;
  for (const segment of road.segments) length += segment.length;
  return length;
}
