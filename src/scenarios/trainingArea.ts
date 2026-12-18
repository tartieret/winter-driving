/**
 * The training area (docs/spec.md, section 6.2): the one place where drills 1 to 7 run. A flat pad
 * with a dry strip (drill 1), a lane-change lane (drills 2, 3 and 7), a 100 m radius curve (drills
 * 5 and 6) and an 8 % grade (drill 4), all packed snow except the dry strip.
 *
 * Layout (docs/owner-review.md, R31). One closed loop, driven counter-clockwise seen from above, so
 * every part connects to the next and free drive never reaches the end of a road:
 *
 *     station 0     entry, 20 m, 12 m wide
 *     20..220       the pad: 200 m long, 40 m wide, flat; dry strip on its right quarter
 *     220..520      the lane-change lane: 300 m, two 3.7 m lanes
 *     520..864      the first 100 m curve: 30 m clothoid, 100 m radius arc, 30 m clothoid (180°)
 *     864..1384     the hill: 80 m flat, 100 m at +8 %, 60 m flat top, 100 m at -8 %, 180 m flat
 *     1384..1728    the second 100 m curve, the same as the first, back to station 0
 *
 * The two straight legs have the same length and the two turns are the same, so the loop closes
 * exactly. Widths, grades and banks blend over 20 m around each join (./geometry.ts), so the pad,
 * the lane and the hill each have a stretch away from their joins where the geometry is exactly
 * the validation worlds' (tests/validation/harness/worlds.ts): level and straight on the pad, a
 * 100 m radius on level ground in the arcs, a plane at 8 % in the middle 80 m of the climb.
 *
 * The drills' start positions are data (`TRAINING_STARTS`): each drill issue (#37 to #43) builds
 * its scenario from `trainingAreaScenario` with its start, run rules and scoring hooks. Nothing here
 * acts on the car during a run (Product Rule 1): the area sets geometry, surface and start state.
 *
 * Note for drill authors (owner-review R29): a "crossed a line" end condition counts a car that
 * slides over the line tail first. Drills with a spin risk (3, 5, 6, 7) should not complete on a
 * line alone; `markerRoadHeading` gives the road's heading at a marker, for a heading check.
 */

import type { SurfaceId } from '../physics/types';
import { buildRoadGeometry, sampleRoad } from './geometry';
import type {
  Marker,
  Road,
  RoadSegment,
  Scenario,
  ScenarioObject,
  StartState,
  SurfacePatch,
} from './types';
import { SCENARIO_FORMAT_VERSION } from './types';

/** Scenario id of the training area in free drive (and the key of its title). */
export const TRAINING_AREA_ID = 'training-area';

/** Id of the area's one road, the loop. */
export const TRAINING_ROAD = 'loop';

/** Radius of the two curves, m: the validation circle's (spec 11, V6 to V9). */
export const TRAINING_CURVE_RADIUS = 100;

/** Grade of the climb, rise over run: the validation hill's (spec 11, V10 and V12). */
export const TRAINING_GRADE = 0.08;

/** Paved widths, m. */
export const TRAINING_WIDTHS = {
  /** The entry and the two curves: room for a car that slides wide of the line. */
  curve: 12,
  /** The pad: a dry lane and a snow lane side by side, with room to spare. */
  pad: 40,
  /** The lane-change lane: two 3.7 m lanes (a typical BC highway lane). */
  lane: 7.4,
  /** The hill: two 5 m lanes, room to steer while the front wheels spin (drill 4). */
  hill: 10,
} as const;

/** Lengths of the parts, m. */
const ENTRY_LENGTH = 20;
const PAD_LENGTH = 200;
const LANE_LENGTH = 300;
const TRANSITION_LENGTH = 30;
const HILL_FOOT = 80;
const CLIMB_LENGTH = 100;
const HILL_TOP = 60;
const HILL_RUN_OUT = 180;

/** Curvature of the curves' arcs, 1/m (+ left). */
const CURVE_K = 1 / TRAINING_CURVE_RADIUS;
/** Arc length that, with the two clothoids (each k·L/2 of heading), turns the road by π, m. */
const ARC_LENGTH = (Math.PI - CURVE_K * TRANSITION_LENGTH) * TRAINING_CURVE_RADIUS;
/** Length of one curve: clothoid, arc, clothoid, m. */
const CURVE_LENGTH = 2 * TRANSITION_LENGTH + ARC_LENGTH;

/** Where each part starts and ends, m of station along the loop. */
export const TRAINING_STATIONS = (() => {
  const padStart = ENTRY_LENGTH;
  const padEnd = padStart + PAD_LENGTH;
  const laneEnd = padEnd + LANE_LENGTH;
  const curve1ArcStart = laneEnd + TRANSITION_LENGTH;
  const curve1ArcEnd = curve1ArcStart + ARC_LENGTH;
  const curve1End = laneEnd + CURVE_LENGTH;
  const climbStart = curve1End + HILL_FOOT;
  const climbEnd = climbStart + CLIMB_LENGTH;
  const descentStart = climbEnd + HILL_TOP;
  const descentEnd = descentStart + CLIMB_LENGTH;
  const hillEnd = descentEnd + HILL_RUN_OUT;
  const curve2ArcStart = hillEnd + TRANSITION_LENGTH;
  const curve2ArcEnd = curve2ArcStart + ARC_LENGTH;
  const loopEnd = hillEnd + CURVE_LENGTH;
  return {
    padStart,
    padEnd,
    laneStart: padEnd,
    laneEnd,
    curve1Start: laneEnd,
    curve1ArcStart,
    curve1ArcEnd,
    curve1End,
    hillStart: curve1End,
    climbStart,
    climbEnd,
    descentStart,
    descentEnd,
    hillEnd,
    curve2Start: hillEnd,
    curve2ArcStart,
    curve2ArcEnd,
    loopEnd,
  } as const;
})();

/** The dry strip of drill 1 on the pad: the right quarter of the pad, clear of its joins. */
export const DRY_STRIP = {
  stationStart: TRAINING_STATIONS.padStart + 10,
  stationEnd: TRAINING_STATIONS.padEnd - 10,
  /** m, + left: the pad's right edge to 10 m in from it. */
  offsetMin: -TRAINING_WIDTHS.pad / 2,
  offsetMax: -TRAINING_WIDTHS.pad / 2 + 10,
} as const;

/** Lateral offsets of the lanes the drills use, m, + left of the centreline. */
export const TRAINING_LANES = {
  /** Drill 1 on dry asphalt: the middle of the dry strip. */
  padDry: (DRY_STRIP.offsetMin + DRY_STRIP.offsetMax) / 2,
  /** Drill 1 on packed snow: the 10 m beside the dry strip, so the two stops run side by side. */
  padSnow: DRY_STRIP.offsetMax + 5,
  /** The right lane of the lane-change lane (drills 2, 3 and 7). */
  laneRight: -TRAINING_WIDTHS.lane / 4,
  /** The right lane of the hill (drill 4). */
  hillRight: -TRAINING_WIDTHS.hill / 4,
} as const;

/** One 180° left-hand curve of the loop at the curves' width. */
function curve(): RoadSegment[] {
  const flat = { grade: 0, bank: 0, width: TRAINING_WIDTHS.curve };
  return [
    {
      kind: 'clothoid',
      length: TRANSITION_LENGTH,
      curvatureStart: 0,
      curvatureEnd: CURVE_K,
      ...flat,
    },
    { kind: 'arc', length: ARC_LENGTH, radius: TRAINING_CURVE_RADIUS, ...flat },
    {
      kind: 'clothoid',
      length: TRANSITION_LENGTH,
      curvatureStart: CURVE_K,
      curvatureEnd: 0,
      ...flat,
    },
  ];
}

function straight(length: number, width: number, grade = 0): RoadSegment {
  return { kind: 'straight', length, grade, bank: 0, width };
}

/** The loop's segments (see the module doc). */
function loopSegments(): RoadSegment[] {
  const w = TRAINING_WIDTHS;
  return [
    straight(ENTRY_LENGTH, w.curve),
    straight(PAD_LENGTH, w.pad),
    straight(LANE_LENGTH, w.lane),
    ...curve(),
    straight(HILL_FOOT, w.hill),
    straight(CLIMB_LENGTH, w.hill, TRAINING_GRADE),
    straight(HILL_TOP, w.hill),
    straight(CLIMB_LENGTH, w.hill, -TRAINING_GRADE),
    straight(HILL_RUN_OUT, w.hill),
    ...curve(),
  ];
}

/** Station where the drill 1 runs brake (the stop markers), m. */
const PAD_BRAKE_STATION = TRAINING_STATIONS.padStart + 75;
/** Station of the lane-change lane's braking line (drills 2 and 3; drill 7's cue line), m. */
const LANE_BRAKE_STATION = TRAINING_STATIONS.laneStart + 100;
/** Distance from the braking line to the cones across the right lane, m (owner-review R31). */
export const LANE_OBSTACLE_DISTANCE = 35;
/** Station of the cones across the right lane, m. */
const LANE_OBSTACLE_STATION = LANE_BRAKE_STATION + LANE_OBSTACLE_DISTANCE;
/** Station past the obstacle where the lane is clear again, m. */
const LANE_CLEAR_STATION = LANE_OBSTACLE_STATION + 45;

function marker(
  id: string,
  station: number,
  offsetMin: number,
  offsetMax: number,
  visible: boolean,
): Marker {
  return { id, road: TRAINING_ROAD, station, offsetMin, offsetMax, visible, prompt: null };
}

/** The markers, by id. Drill prompts (`Marker.prompt`) are set by the drills (#47). */
function markers(): Marker[] {
  const s = TRAINING_STATIONS;
  const w = TRAINING_WIDTHS;
  return [
    // Drill 1: the stop line on each lane of the pad, side by side.
    marker('pad-brake-dry', PAD_BRAKE_STATION, DRY_STRIP.offsetMin, DRY_STRIP.offsetMax, true),
    marker(
      'pad-brake-snow',
      PAD_BRAKE_STATION,
      DRY_STRIP.offsetMax,
      DRY_STRIP.offsetMax + 10,
      true,
    ),
    // Drills 2 and 3 (and drill 7's cue): the braking line across both lanes, and the line past
    // the obstacle.
    marker('lane-brake', LANE_BRAKE_STATION, -w.lane / 2, w.lane / 2, true),
    marker('lane-clear', LANE_CLEAR_STATION, -w.lane / 2, w.lane / 2, false),
    // Drills 5 and 6: the first curve's arc, start and end.
    marker('curve-entry', s.curve1ArcStart, -w.curve / 2, w.curve / 2, false),
    marker('curve-exit', s.curve1ArcEnd, -w.curve / 2, w.curve / 2, false),
    // Drill 4: the foot and the top of the 8 % climb.
    marker('climb-foot', s.climbStart, -w.hill / 2, w.hill / 2, false),
    marker('climb-top', s.climbEnd, -w.hill / 2, w.hill / 2, true),
  ];
}

function cone(station: number, offset: number): ScenarioObject {
  return { kind: 'cone', road: TRAINING_ROAD, station, offset };
}

/** Cones: the drill 1 stop line, the lane-change gate and obstacle, the first curve's inside. */
function objects(): ScenarioObject[] {
  const s = TRAINING_STATIONS;
  const laneEdge = TRAINING_WIDTHS.lane / 2 - 0.3;
  const curveInside = TRAINING_WIDTHS.curve / 2 - 0.3;
  const list: ScenarioObject[] = [
    // Drill 1: either end of the two stop lines, and between them.
    cone(PAD_BRAKE_STATION, DRY_STRIP.offsetMin + 0.5),
    cone(PAD_BRAKE_STATION, DRY_STRIP.offsetMax),
    cone(PAD_BRAKE_STATION, DRY_STRIP.offsetMax + 10),
    // Drills 2, 3 and 7: a gate at the braking line, then a row of cones closing the right lane.
    cone(LANE_BRAKE_STATION, -laneEdge),
    cone(LANE_BRAKE_STATION, laneEdge),
    cone(LANE_OBSTACLE_STATION, -0.4),
    cone(LANE_OBSTACLE_STATION, -TRAINING_WIDTHS.lane / 4),
    cone(LANE_OBSTACLE_STATION, -laneEdge),
  ];
  // Drills 5 and 6: the inside edge of the first arc, every 45°, as points to look toward.
  for (let i = 0; i <= 4; i++) {
    list.push(cone(s.curve1ArcStart + (ARC_LENGTH * i) / 4, curveInside));
  }
  return list;
}

/** Aids on, the driver may switch them (free drive). */
const ALL_AIDS = { abs: true, tcs: true, esc: true } as const;

function startOn(
  station: number,
  offset: number,
  speedKmh: number,
  aids: { abs: boolean; tcs: boolean; esc: boolean },
  driverMayChangeAids: boolean,
): StartState {
  return {
    road: TRAINING_ROAD,
    station,
    offset,
    relativeHeading: 0,
    speed: speedKmh / 3.6,
    gear: speedKmh > 0 ? 3 : 1,
    aids: { ...aids },
    driverMayChangeAids,
  };
}

/**
 * The drills' start positions (owner-review R31): where on the loop each drill puts the car, at
 * what speed and with which aids. Speeds follow the validation targets the drills rely on; each
 * drill issue may change its start, speed or aids, here, as data.
 */
export const TRAINING_STARTS = {
  /** Free drive: at rest at the pad's entry, aids on and switchable. */
  freeDrive: startOn(ENTRY_LENGTH / 2, 0, 0, ALL_AIDS, true),
  /** Drill 1, dry run: 50 km/h on the dry strip, 60 m before its stop line (V3). */
  drill1Dry: startOn(PAD_BRAKE_STATION - 60, TRAINING_LANES.padDry, 50, ALL_AIDS, false),
  /** Drill 1, snow run: the same on the snow lane beside it (V3). */
  drill1Snow: startOn(PAD_BRAKE_STATION - 60, TRAINING_LANES.padSnow, 50, ALL_AIDS, false),
  /** Drill 2: 50 km/h in the right lane, 70 m before the braking line, ABS on (V2, V5). */
  drill2: startOn(LANE_BRAKE_STATION - 70, TRAINING_LANES.laneRight, 50, ALL_AIDS, false),
  /** Drill 3: the same stop with ABS off (V4). */
  drill3: startOn(
    LANE_BRAKE_STATION - 70,
    TRAINING_LANES.laneRight,
    50,
    { abs: false, tcs: true, esc: true },
    false,
  ),
  /** Drill 4: at rest in the right lane, in the middle of the 8 % climb (V10); TCS switchable. */
  drill4: startOn(
    TRAINING_STATIONS.climbStart + CLIMB_LENGTH / 2,
    TRAINING_LANES.hillRight,
    0,
    ALL_AIDS,
    true,
  ),
  /**
   * Drill 5: 72 km/h on the centreline, 60 m before the first curve. The 100 m arc needs 0.41 g at
   * that speed, above V6's upper bound for packed snow (0.30 to 0.40 g, 62 to 71 km/h on 100 m), so
   * the front slides if the driver keeps the speed, with any calibration that passes V6
   * (tests/validation/trainingArea.test.ts checks the front axle saturates). R31 set 75 km/h;
   * drill 5 lowered it (owner-review R42): at 75 km/h the correct technique with an ordinary
   * reaction time still ran a wheel onto the snowbank, which fails the drill.
   */
  drill5: startOn(TRAINING_STATIONS.curve1Start - 60, 0, 72, ALL_AIDS, false),
  /** Drill 6: 55 km/h (about V8's 0.25 g on the curve), same place, ESC off. */
  drill6: startOn(
    TRAINING_STATIONS.curve1Start - 60,
    0,
    55,
    { abs: true, tcs: true, esc: false },
    false,
  ),
  /**
   * Drill 7: 70 km/h in the right lane of the lane-change lane, ESC off (owner-review R44). The
   * cones closing the right lane make the driver change lanes; at that speed a brisk lane change
   * on packed snow slides the rear, and a counter-steer held too long swings it the other way.
   */
  drill7: startOn(
    LANE_BRAKE_STATION - 70,
    TRAINING_LANES.laneRight,
    70,
    { abs: true, tcs: true, esc: false },
    false,
  ),
} as const satisfies Readonly<Record<string, StartState>>;

export type TrainingStartKey = keyof typeof TRAINING_STARTS;

/** The road of the area. */
function loopRoad(): Road {
  return {
    id: TRAINING_ROAD,
    start: { position: { x: 0, y: 0, z: 0 }, heading: 0 },
    segments: loopSegments(),
    surface: 'packedSnow',
  };
}

function dryStrip(surface: SurfaceId): SurfacePatch {
  return { road: TRAINING_ROAD, ...DRY_STRIP, surface };
}

/**
 * The training area as a free-drive scenario, with the car at `start` (default: the free-drive
 * start). A fresh object on every call, so a drill can change its copy. A drill sets `id`,
 * `kind: 'drill'`, its run rules and its scoring hooks.
 */
export function trainingAreaScenario(
  start: Readonly<StartState> = TRAINING_STARTS.freeDrive,
): Scenario {
  return {
    formatVersion: SCENARIO_FORMAT_VERSION,
    id: TRAINING_AREA_ID,
    kind: 'freeDrive',
    roads: [loopRoad()],
    // The terrain reaches 60 m beyond the edges: most of the infield between the legs, and a wide
    // run-off for a car that spins out of a curve.
    terrain: { seed: 36, extent: 60, snowbankHeight: 0.6, surface: 'packedSnow', bridges: [] },
    surfacePatches: [dryStrip('dryAsphalt')],
    objects: objects(),
    markers: markers(),
    scenery: { shaded: [] },
    start: { ...start, aids: { ...start.aids } },
    run: { timeLimit: null, endConditions: [] },
    scoring: null,
  };
}

/**
 * World heading of the road at a marker, rad (0 facing world -Z, + counter-clockwise, not
 * wrapped). For a drill's heading check at a line (see the module doc).
 */
export function markerRoadHeading(scenario: Readonly<Scenario>, markerId: string): number {
  const m = scenario.markers.find((x) => x.id === markerId);
  if (!m) throw new Error(`no marker "${markerId}" in scenario "${scenario.id}"`);
  const road = scenario.roads.find((r) => r.id === m.road);
  if (!road) throw new Error(`marker "${markerId}" on unknown road "${m.road}"`);
  return sampleRoad(buildRoadGeometry(road), m.station).heading;
}
