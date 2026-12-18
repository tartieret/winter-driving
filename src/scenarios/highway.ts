/**
 * The mountain highway for free drive (docs/spec.md, section 6.2; issue #44): a fictional BC
 * mountain road, not modelled on a real one (W11), about 8.8 km of two-lane highway on packed snow
 * with grades up to 7 %, curves from 150 m to 600 m radius, one bridge, shaded corners, guard
 * rails and snowbanks.
 *
 * The road is written as a short list of legs (a straight, or a curve with its spiral
 * transitions), which `buildHighwayScenario` turns into the scenario format
 * (src/scenarios/types.ts): centreline segments, the bridge span, the guard rails and the shaded
 * ranges, all placed by station from the legs, so a leg can change length without anything else
 * moving out of step. The result is plain data and passes `validateScenario`.
 *
 * Product Rule 1: the highway sets geometry and surface only. Nothing here changes grip or pushes
 * the car; the shaded corners are visual only (spec 6.2: the surface stays packed snow).
 *
 * Layout choices (radii, grades, superelevation, lane width, where the rails and the shade go) are
 * look-and-feel and calibration values recorded in docs/owner-review.md, R32.
 */

import type { GuardRailObject, RoadSegment, Scenario, StationRange } from './types';
import { SCENARIO_FORMAT_VERSION } from './types';

/** Scenario id, also the key of its title in src/ui/strings.ts. */
export const HIGHWAY_ID = 'mountainHighway';

/** Id of the highway's one road. */
export const HIGHWAY_ROAD_ID = 'highway';

/**
 * Lane width, m: two 3.6 m lanes, a common rural two-lane highway lane in Canada (TAC Geometric
 * Design Guide, 3.5 to 3.7 m on rural arterials). Calibration, R32.
 */
export const HIGHWAY_LANE_WIDTH = 3.6;

/** Paved width, edge to edge, m (no paved shoulder: the snowbank starts at the edge). */
export const HIGHWAY_WIDTH = 2 * HIGHWAY_LANE_WIDTH;

/** Lateral distance of a guard rail from the centreline, m: 0.6 m beyond the paved edge. */
export const HIGHWAY_RAIL_OFFSET = HIGHWAY_WIDTH / 2 + 0.6;

/** How far a curve's guard rail extends before and after the curve (spirals included), m. */
export const CURVE_RAIL_RUNOUT = 20;

/** How far the bridge's guard rails extend beyond each end of the deck, m. */
export const BRIDGE_RAIL_RUNOUT = 30;

/**
 * Station of the invisible line near the end of the road, m before the end: crossing it ends the
 * run, and the app puts the car back at the start (src/app/session.ts), so the driver never
 * reaches the end of the ground. Past the start of the road there is no ground either: free drive
 * resets the car there as anywhere off the road (./safeReset.ts).
 */
export const HIGHWAY_END_LINE = 40;

/** Id of the end line's marker. */
export const HIGHWAY_END_MARKER = 'highwayEnd';

/** How far a shaded corner's shade extends before and after the curve, m. */
export const SHADE_RUNOUT = 30;

/** A straight leg. */
export interface StraightLeg {
  kind: 'straight';
  /** m */
  length: number;
  /** Rise over run, + uphill in the direction of increasing station. */
  grade: number;
  /** The leg is the bridge deck (the terrain falls away under it, rails on both sides). */
  bridge?: boolean;
}

/** A curve: a clothoid in, a constant-radius arc, a clothoid out. */
export interface CurveLeg {
  kind: 'curve';
  /** Signed radius of the arc, m, + turns left. */
  radius: number;
  /** Total heading change over the curve, spirals included, degrees, > 0. */
  turnDeg: number;
  /** Length of each spiral transition, m. */
  spiral: number;
  /** Rise over run over the whole curve. */
  grade: number;
  /** In the shade of the mountain (visual only). */
  shaded?: boolean;
  /** A guard rail on the outside of the curve (a drop beyond it). */
  railOutside?: boolean;
}

export type HighwayLeg = StraightLeg | CurveLeg;

/**
 * Superelevation of a curve, rad (+ magnitude, signed by the curve's direction by the caller).
 * Steps down with the radius, at most 0.06: the TAC Geometric Design Guide keeps e_max at 0.06 on
 * rural roads where snow and ice are common, so a car stopped on the curve does not slide inward.
 * Calibration, R32.
 */
export function superelevation(radius: number): number {
  const r = Math.abs(radius);
  if (r <= 200) return 0.06;
  if (r <= 350) return 0.05;
  if (r <= 500) return 0.04;
  return 0.03;
}

/**
 * The highway's legs, in order from the start. Grades change by at most 0.02 between legs (the
 * road builder blends a grade change over 20 m, so a bigger step would make a sharp crest).
 * Curves alternate direction so the road winds up a valley and never comes back near itself.
 */
export const HIGHWAY_LEGS: readonly HighwayLeg[] = [
  { kind: 'straight', length: 400, grade: 0 },
  { kind: 'curve', radius: -450, turnDeg: 25, spiral: 60, grade: 0.02 },
  { kind: 'straight', length: 300, grade: 0.04 },
  { kind: 'curve', radius: 300, turnDeg: 40, spiral: 70, grade: 0.05, railOutside: true },
  { kind: 'straight', length: 250, grade: 0.06 },
  { kind: 'straight', length: 300, grade: 0.07 },
  {
    kind: 'curve',
    radius: -200,
    turnDeg: 55,
    spiral: 80,
    grade: 0.06,
    shaded: true,
    railOutside: true,
  },
  { kind: 'straight', length: 350, grade: 0.04 },
  { kind: 'curve', radius: 600, turnDeg: 20, spiral: 50, grade: 0.02 },
  { kind: 'straight', length: 200, grade: 0 },
  { kind: 'straight', length: 140, grade: 0, bridge: true },
  { kind: 'straight', length: 150, grade: -0.02 },
  {
    kind: 'curve',
    radius: -150,
    turnDeg: 70,
    spiral: 90,
    grade: -0.04,
    shaded: true,
    railOutside: true,
  },
  { kind: 'straight', length: 300, grade: -0.06 },
  { kind: 'curve', radius: 250, turnDeg: 60, spiral: 80, grade: -0.07, railOutside: true },
  { kind: 'straight', length: 400, grade: -0.05 },
  { kind: 'curve', radius: -350, turnDeg: 35, spiral: 60, grade: -0.03 },
  { kind: 'straight', length: 500, grade: -0.01 },
  { kind: 'curve', radius: 180, turnDeg: 65, spiral: 80, grade: 0.01, shaded: true },
  { kind: 'straight', length: 300, grade: 0.03 },
  { kind: 'curve', radius: -400, turnDeg: 30, spiral: 60, grade: 0.05 },
  { kind: 'straight', length: 450, grade: 0.03 },
  { kind: 'curve', radius: 500, turnDeg: 25, spiral: 50, grade: 0.01 },
  { kind: 'straight', length: 400, grade: -0.01 },
  {
    kind: 'curve',
    radius: -220,
    turnDeg: 50,
    spiral: 70,
    grade: -0.03,
    shaded: true,
    railOutside: true,
  },
  { kind: 'straight', length: 350, grade: -0.05 },
  { kind: 'curve', radius: 160, turnDeg: 45, spiral: 80, grade: -0.03, railOutside: true },
  { kind: 'straight', length: 800, grade: -0.01 },
];

/** Where a leg sits on the built road. */
export interface LegSpan extends StationRange {
  leg: HighwayLeg;
}

/** The segments of one leg (one straight, or clothoid, arc, clothoid). */
export function legSegments(leg: HighwayLeg, width: number = HIGHWAY_WIDTH): RoadSegment[] {
  if (leg.kind === 'straight') {
    return [{ kind: 'straight', length: leg.length, grade: leg.grade, bank: 0, width }];
  }
  const k = 1 / leg.radius;
  const turn = (leg.turnDeg * Math.PI) / 180;
  // Each spiral turns the heading by spiral / (2R); the arc takes the rest.
  const arcLength = Math.abs(leg.radius) * turn - leg.spiral;
  if (!(arcLength > 0)) {
    throw new Error(`curve of radius ${leg.radius} m is too short for its ${leg.spiral} m spirals`);
  }
  const bank = Math.sign(leg.radius) * superelevation(leg.radius);
  const base = { grade: leg.grade, width };
  return [
    {
      kind: 'clothoid',
      length: leg.spiral,
      ...base,
      bank: bank / 2,
      curvatureStart: 0,
      curvatureEnd: k,
    },
    { kind: 'arc', length: arcLength, ...base, bank, radius: leg.radius },
    {
      kind: 'clothoid',
      length: leg.spiral,
      ...base,
      bank: bank / 2,
      curvatureStart: k,
      curvatureEnd: 0,
    },
  ];
}

/** Length of a leg along the centreline, m. */
export function legLength(leg: HighwayLeg): number {
  return legSegments(leg).reduce((sum, s) => sum + s.length, 0);
}

/** The station range of each leg on the road. */
export function legSpans(legs: readonly HighwayLeg[] = HIGHWAY_LEGS): LegSpan[] {
  const spans: LegSpan[] = [];
  let station = 0;
  for (const leg of legs) {
    const length = legLength(leg);
    spans.push({ road: HIGHWAY_ROAD_ID, stationStart: station, stationEnd: station + length, leg });
    station += length;
  }
  return spans;
}

/** A station range widened by `runout` at each end and kept within 0..length. */
function widen(span: StationRange, runout: number, length: number): StationRange {
  return {
    road: span.road,
    stationStart: Math.max(span.stationStart - runout, 0),
    stationEnd: Math.min(span.stationEnd + runout, length),
  };
}

/** Builds the highway scenario from its legs (see the file header). */
export function buildHighwayScenario(legs: readonly HighwayLeg[] = HIGHWAY_LEGS): Scenario {
  const spans = legSpans(legs);
  const length = spans.length > 0 ? (spans[spans.length - 1] as LegSpan).stationEnd : 0;
  const segments = legs.flatMap((leg) => legSegments(leg));
  const bridges: StationRange[] = [];
  const rails: GuardRailObject[] = [];
  const shaded: StationRange[] = [];
  const rail = (range: StationRange, offset: number): GuardRailObject => ({
    kind: 'guardRail',
    ...range,
    offset,
  });
  for (const span of spans) {
    const range: StationRange = {
      road: span.road,
      stationStart: span.stationStart,
      stationEnd: span.stationEnd,
    };
    const leg = span.leg;
    if (leg.kind === 'straight' && leg.bridge) {
      bridges.push(range);
      const railRange = widen(range, BRIDGE_RAIL_RUNOUT, length);
      rails.push(rail(railRange, HIGHWAY_RAIL_OFFSET), rail(railRange, -HIGHWAY_RAIL_OFFSET));
    }
    if (leg.kind === 'curve') {
      // The outside of a left curve (radius > 0) is its right side (offset < 0).
      if (leg.railOutside) {
        rails.push(
          rail(
            widen(range, CURVE_RAIL_RUNOUT, length),
            -Math.sign(leg.radius) * HIGHWAY_RAIL_OFFSET,
          ),
        );
      }
      if (leg.shaded) shaded.push(widen(range, SHADE_RUNOUT, length));
    }
  }
  return {
    formatVersion: SCENARIO_FORMAT_VERSION,
    id: HIGHWAY_ID,
    kind: 'freeDrive',
    roads: [
      {
        id: HIGHWAY_ROAD_ID,
        start: { position: { x: 0, y: 0, z: 0 }, heading: 0 },
        segments,
        surface: 'packedSnow',
      },
    ],
    terrain: {
      seed: 4404,
      extent: 60,
      snowbankHeight: 0.9,
      surface: 'packedSnow',
      bridges,
    },
    // Packed snow end to end (spec 6.1: one surface per road in the MVP outside drill 1).
    surfacePatches: [],
    objects: rails,
    markers: [
      {
        id: HIGHWAY_END_MARKER,
        road: HIGHWAY_ROAD_ID,
        station: length - HIGHWAY_END_LINE,
        offsetMin: -HIGHWAY_WIDTH / 2,
        offsetMax: HIGHWAY_WIDTH / 2,
        visible: false,
        prompt: null,
      },
    ],
    scenery: { shaded },
    start: {
      road: HIGHWAY_ROAD_ID,
      station: 20,
      // Centre of the right-hand lane, facing along the road.
      offset: -HIGHWAY_LANE_WIDTH / 2,
      relativeHeading: 0,
      speed: 0,
      gear: 1,
      aids: { abs: true, tcs: true, esc: true },
      driverMayChangeAids: true,
    },
    // Free drive: these end a run, and the app starts a new one at once (src/app/session.ts):
    // after leaving the road or a collision at the nearest safe point behind (./safeReset.ts),
    // at the end line back at the start. The outcomes are not scored (no scoring).
    run: {
      timeLimit: null,
      endConditions: [
        { kind: 'leftRoad', outcome: 'failed' },
        { kind: 'collision', outcome: 'failed' },
        { kind: 'crossedLine', marker: HIGHWAY_END_MARKER, outcome: 'completed' },
      ],
    },
    scoring: null,
  };
}

/** The mountain highway scenario. */
export const mountainHighway: Scenario = buildHighwayScenario();
