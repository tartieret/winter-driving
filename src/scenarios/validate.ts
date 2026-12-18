/**
 * Validation of scenario data (docs/workflow.md, section 9: scenario data is untrusted input).
 *
 * `validateScenario` checks types, finite numbers, ranges, known enums and cross references, and
 * rejects unknown keys. On success it returns a fresh copy built from the checked values, so
 * nothing from the input (prototypes, extra properties) reaches the app.
 */

import type { AidSwitches, SurfaceId, Vec3 } from '../physics/types';
import { SURFACE_IDS } from '../physics/types';
import type {
  EndCondition,
  LeftRoadCondition,
  LeftRoadWheels,
  Marker,
  Road,
  RoadSegment,
  RoadStartPose,
  RunOutcome,
  RunRules,
  Scenario,
  ScenarioKind,
  ScenarioObject,
  Scenery,
  ScoringHooks,
  StartState,
  StationRange,
  SurfacePatch,
  TechniqueCheckId,
  Terrain,
} from './types';
import {
  END_CONDITION_KINDS,
  LEFT_ROAD_WHEELS,
  OBJECT_KINDS,
  RUN_OUTCOMES,
  SCENARIO_FORMAT_VERSION,
  SCENARIO_KINDS,
  SEGMENT_KINDS,
  TECHNIQUE_CHECK_IDS,
  roadLength,
} from './types';

/** One problem in the data: where (a path such as `roads[0].segments[2].radius`) and what. */
export interface ScenarioError {
  path: string;
  message: string;
}

export type ScenarioValidation =
  { ok: true; scenario: Scenario } | { ok: false; errors: ScenarioError[] };

/** Limits on the data. Ranges marked "sanity" bound untrusted input, not road design. */
export const SCENARIO_LIMITS = {
  /** Steepest grade, rise over run (brief of #6). */
  maxGrade: 0.15,
  /** Largest bank, rad (about 8.6°; highway superelevation stays under about 0.08). */
  maxBank: 0.15,
  /** Smallest radius magnitude of an arc, m; clothoid curvature is capped at its inverse. */
  minRadius: 10,
  /** Widest road, m (sanity: the training pad is a wide straight). */
  maxWidth: 200,
  /** Longest segment, m (sanity). */
  maxSegmentLength: 20_000,
  /** Furthest coordinate of a road start from the world origin, m (sanity). */
  maxCoordinate: 100_000,
  /** Fastest start speed, m/s (216 km/h, sanity). */
  maxStartSpeed: 60,
  /** Highest forward gear. */
  maxGear: 6,
  /** Longest time limit, s (sanity). */
  maxTimeLimit: 3600,
  /** Longest stopped-condition hold time, s (sanity). */
  maxHoldTime: 60,
  /** Largest `leftRoad` edge margin, m (sanity: past the snowbank's top). */
  maxEdgeMargin: 10,
  /** Highest snowbank, m (sanity). */
  maxSnowbankHeight: 5,
  /** Furthest the terrain reaches beyond a road edge, m (sanity). */
  maxTerrainExtent: 2000,
  /** Longest identifier. */
  maxIdLength: 64,
  /** Longest list of any kind (sanity: bounds the work on hostile input). */
  maxListLength: 5000,
  /** Most errors reported before giving up. */
  maxErrors: 100,
} as const;

const ID_PATTERN = /^[A-Za-z][A-Za-z0-9_-]*$/;

/**
 * Whether a value is a valid scenario, road or drill identifier: a letter, then letters, digits,
 * "_" or "-", at most `SCENARIO_LIMITS.maxIdLength` characters. Storage uses it to check the drill
 * ids it reads back (`src/ui/storage.ts`).
 */
export function isScenarioId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= SCENARIO_LIMITS.maxIdLength &&
    ID_PATTERN.test(value)
  );
}

type Data = Record<string, unknown>;

class Checker {
  readonly errors: ScenarioError[] = [];

  /** Record an error; only the first one per path, so a missing key reads "is required" once. */
  fail(path: string, message: string): void {
    if (this.errors.length >= SCENARIO_LIMITS.maxErrors) return;
    if (this.errors.some((e) => e.path === path)) return;
    this.errors.push({ path, message });
  }

  /** A plain object with exactly the given keys (all required), and any of the `optional` ones. */
  object(
    value: unknown,
    path: string,
    keys: readonly string[],
    optional: readonly string[] = [],
  ): Data | null {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      this.fail(path, 'must be an object');
      return null;
    }
    const proto: unknown = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) {
      this.fail(path, 'must be a plain object');
      return null;
    }
    const data = value as Data;
    const own = Object.keys(data);
    for (const key of own) {
      if (!keys.includes(key) && !optional.includes(key)) this.fail(join(path, key), 'unknown key');
    }
    // Own keys only: `in` would also see inherited ones.
    for (const key of keys) {
      if (!Object.prototype.hasOwnProperty.call(data, key))
        this.fail(join(path, key), 'is required');
    }
    return data;
  }

  array(value: unknown, path: string, minLength = 0): unknown[] | null {
    if (!Array.isArray(value)) {
      this.fail(path, 'must be an array');
      return null;
    }
    if (value.length < minLength) {
      this.fail(path, `must have at least ${minLength} item${minLength === 1 ? '' : 's'}`);
      return null;
    }
    if (value.length > SCENARIO_LIMITS.maxListLength) {
      this.fail(path, `must have at most ${SCENARIO_LIMITS.maxListLength} items`);
      return null;
    }
    // A sparse array (structuredClone and postMessage keep holes) would pass the length checks and
    // then lose its holes in forEach, so a hole is an error.
    let holes = false;
    for (let i = 0; i < value.length; i++) {
      if (!(i in value)) {
        this.fail(`${path}[${i}]`, 'is missing (hole in the array)');
        holes = true;
      }
    }
    return holes ? null : value;
  }

  /** A finite number in [min, max]; NaN signals failure to the caller's later checks. */
  number(value: unknown, path: string, min: number, max: number, unit = ''): number {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      this.fail(path, 'must be a finite number');
      return Number.NaN;
    }
    if (value < min || value > max) {
      this.fail(path, `must be between ${min} and ${max}${unit} (got ${value})`);
      return Number.NaN;
    }
    return value;
  }

  /** A finite number > 0 and <= max. */
  positive(value: unknown, path: string, max: number, unit = ''): number {
    const n = this.number(value, path, -Infinity, Infinity);
    if (Number.isNaN(n)) return n;
    if (n <= 0 || n > max) {
      this.fail(path, `must be greater than 0 and at most ${max}${unit} (got ${n})`);
      return Number.NaN;
    }
    return n;
  }

  integer(value: unknown, path: string, min: number, max: number): number {
    const n = this.number(value, path, min, max);
    if (!Number.isNaN(n) && !Number.isInteger(n)) {
      this.fail(path, 'must be an integer');
      return Number.NaN;
    }
    return n;
  }

  boolean(value: unknown, path: string): boolean {
    if (typeof value !== 'boolean') {
      this.fail(path, 'must be true or false');
      return false;
    }
    return value;
  }

  id(value: unknown, path: string): string {
    if (!isScenarioId(value)) {
      this.fail(
        path,
        `must be an identifier (a letter, then letters, digits, "_" or "-", at most ${SCENARIO_LIMITS.maxIdLength} characters)`,
      );
      return '';
    }
    return value;
  }

  oneOf<T extends string>(value: unknown, path: string, allowed: readonly T[]): T {
    if (typeof value !== 'string' || !(allowed as readonly string[]).includes(value)) {
      this.fail(path, `must be one of ${allowed.map((a) => `"${a}"`).join(', ')}`);
      return allowed[0] as T;
    }
    return value as T;
  }
}

function join(path: string, key: string | number): string {
  if (typeof key === 'number') return `${path}[${key}]`;
  return path === '' ? key : `${path}.${key}`;
}

const DEG = 180 / Math.PI;

/** The `kind` of a tagged object, or null after reporting why it is not one of `kinds`. */
function kindOf<T extends string>(
  c: Checker,
  value: unknown,
  path: string,
  kinds: readonly T[],
): T | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    c.fail(path, 'must be an object');
    return null;
  }
  const probe = (value as Data).kind;
  const kind = c.oneOf(probe, join(path, 'kind'), kinds);
  return probe === kind ? kind : null;
}

function readSegment(c: Checker, value: unknown, path: string): RoadSegment | null {
  const kind = kindOf(c, value, path, SEGMENT_KINDS);
  if (kind === null) return null;
  const extra =
    kind === 'arc' ? ['radius'] : kind === 'clothoid' ? ['curvatureStart', 'curvatureEnd'] : [];
  const d = c.object(value, path, ['kind', 'length', 'grade', 'bank', 'width', ...extra]);
  if (!d) return null;
  const base = {
    length: c.positive(d.length, join(path, 'length'), SCENARIO_LIMITS.maxSegmentLength, ' m'),
    grade: c.number(
      d.grade,
      join(path, 'grade'),
      -SCENARIO_LIMITS.maxGrade,
      SCENARIO_LIMITS.maxGrade,
    ),
    bank: c.number(
      d.bank,
      join(path, 'bank'),
      -SCENARIO_LIMITS.maxBank,
      SCENARIO_LIMITS.maxBank,
      ` rad (${(SCENARIO_LIMITS.maxBank * DEG).toFixed(1)}°)`,
    ),
    width: c.positive(d.width, join(path, 'width'), SCENARIO_LIMITS.maxWidth, ' m'),
  };
  const maxCurvature = 1 / SCENARIO_LIMITS.minRadius;
  switch (kind) {
    case 'straight':
      return { kind, ...base };
    case 'arc': {
      let radius = c.number(d.radius, join(path, 'radius'), -Infinity, Infinity);
      if (!Number.isNaN(radius) && Math.abs(radius) < SCENARIO_LIMITS.minRadius) {
        c.fail(
          join(path, 'radius'),
          `magnitude must be at least ${SCENARIO_LIMITS.minRadius} m (+ left, - right; got ${radius})`,
        );
        radius = Number.NaN;
      }
      checkHalfWidth(c, base.width, Math.abs(radius), join(path, 'width'), 'the arc radius');
      return { kind, ...base, radius };
    }
    case 'clothoid': {
      const segment = {
        kind,
        ...base,
        curvatureStart: c.number(
          d.curvatureStart,
          join(path, 'curvatureStart'),
          -maxCurvature,
          maxCurvature,
          ' 1/m',
        ),
        curvatureEnd: c.number(
          d.curvatureEnd,
          join(path, 'curvatureEnd'),
          -maxCurvature,
          maxCurvature,
          ' 1/m',
        ),
      };
      const sharpest = Math.max(Math.abs(segment.curvatureStart), Math.abs(segment.curvatureEnd));
      if (sharpest > 0) {
        checkHalfWidth(
          c,
          base.width,
          1 / sharpest,
          join(path, 'width'),
          'the smallest radius of the clothoid (1 / its largest end curvature)',
        );
      }
      return segment;
    }
  }
}

/**
 * A road whose half-width reaches the centre of its curve folds over itself (the inner edge runs
 * backwards and its triangles face down), so the half-width must stay under the smallest radius.
 * Skipped when the width or radius is already invalid (reported elsewhere).
 */
function checkHalfWidth(
  c: Checker,
  width: number,
  radius: number,
  path: string,
  what: string,
): void {
  if (!Number.isFinite(width) || !Number.isFinite(radius)) return;
  if (width / 2 >= radius) {
    c.fail(
      path,
      `half-width must be less than ${what} (${+radius.toFixed(3)} m; got width ${width} m)`,
    );
  }
}

function readVec3(c: Checker, value: unknown, path: string): Vec3 {
  const d = c.object(value, path, ['x', 'y', 'z']);
  const m = SCENARIO_LIMITS.maxCoordinate;
  return {
    x: c.number(d?.x, join(path, 'x'), -m, m, ' m'),
    y: c.number(d?.y, join(path, 'y'), -m, m, ' m'),
    z: c.number(d?.z, join(path, 'z'), -m, m, ' m'),
  };
}

function readHeading(c: Checker, value: unknown, path: string): number {
  return c.number(value, path, -Math.PI, Math.PI, ' rad');
}

function readRoad(c: Checker, value: unknown, path: string): Road | null {
  const d = c.object(value, path, ['id', 'start', 'segments', 'surface']);
  if (!d) return null;
  const startData = c.object(d.start, join(path, 'start'), ['position', 'heading']);
  const start: RoadStartPose = {
    position: readVec3(c, startData?.position, join(path, 'start.position')),
    heading: readHeading(c, startData?.heading, join(path, 'start.heading')),
  };
  const segments: RoadSegment[] = [];
  const list = c.array(d.segments, join(path, 'segments'), 1);
  list?.forEach((s, i) => {
    const segment = readSegment(c, s, join(join(path, 'segments'), i));
    if (segment) segments.push(segment);
  });
  return {
    id: c.id(d.id, join(path, 'id')),
    start,
    segments,
    surface: c.oneOf<SurfaceId>(d.surface, join(path, 'surface'), SURFACE_IDS),
  };
}

/** Cross-reference context: roads by id, for station and offset checks. */
class Roads {
  private readonly byId = new Map<string, Road>();

  /** `broken`: ids of roads whose geometry has errors (already reported). */
  constructor(
    roads: Road[],
    private readonly broken: ReadonlySet<string>,
  ) {
    for (const road of roads) this.byId.set(road.id, road);
  }

  /**
   * The road the reference names, or null: after reporting an unknown id, or silently when the
   * road's own geometry is invalid (its length and widths are unknown, so checks against them
   * would only repeat that error).
   */
  get(c: Checker, value: unknown, path: string): Road | null {
    const id = c.id(value, path);
    if (id === '' || this.broken.has(id)) return null;
    const road = this.byId.get(id);
    if (!road) c.fail(path, `names no road ("${id}")`);
    return road ?? null;
  }
}

function checkStation(c: Checker, road: Road | null, station: number, path: string): void {
  if (!road || Number.isNaN(station)) return;
  const length = roadLength(road);
  if (Number.isNaN(length)) return;
  if (station > length)
    c.fail(path, `must be within the road "${road.id}" (length ${length} m, got ${station})`);
}

/** Widest half-width of the segments overlapping [s0, s1], m; NaN if a width is unknown. */
function maxHalfWidth(road: Road, s0: number, s1: number): number {
  let station = 0;
  let half = 0;
  for (const segment of road.segments) {
    const end = station + segment.length;
    if (end >= s0 && station <= s1) half = Math.max(half, segment.width / 2);
    station = end;
  }
  return half;
}

function checkOffsetOnRoad(
  c: Checker,
  road: Road | null,
  s0: number,
  s1: number,
  offset: number,
  path: string,
): void {
  if (!road || Number.isNaN(s0) || Number.isNaN(s1) || Number.isNaN(offset)) return;
  const half = maxHalfWidth(road, s0, s1);
  if (Number.isNaN(half)) return;
  if (Math.abs(offset) > half) {
    c.fail(path, `must be within the road "${road.id}" (half-width ${half} m here, got ${offset})`);
  }
}

const NON_NEGATIVE = [0, Infinity] as const;
const ANY = [-Infinity, Infinity] as const;

function readRange(
  c: Checker,
  roads: Roads,
  d: Data | null,
  path: string,
): { range: StationRange; road: Road | null } {
  const road = roads.get(c, d?.road, join(path, 'road'));
  const stationStart = c.number(d?.stationStart, join(path, 'stationStart'), ...NON_NEGATIVE, ' m');
  const stationEnd = c.number(d?.stationEnd, join(path, 'stationEnd'), ...NON_NEGATIVE, ' m');
  if (!Number.isNaN(stationStart) && !Number.isNaN(stationEnd) && stationStart >= stationEnd) {
    c.fail(join(path, 'stationEnd'), 'must be greater than stationStart');
  }
  checkStation(c, road, stationStart, join(path, 'stationStart'));
  checkStation(c, road, stationEnd, join(path, 'stationEnd'));
  return { range: { road: road?.id ?? '', stationStart, stationEnd }, road };
}

function readStationRange(c: Checker, roads: Roads, value: unknown, path: string): StationRange {
  const d = c.object(value, path, ['road', 'stationStart', 'stationEnd']);
  return readRange(c, roads, d, path).range;
}

function readOffsetPair(
  c: Checker,
  road: Road | null,
  d: Data | null,
  s0: number,
  s1: number,
  path: string,
): { offsetMin: number; offsetMax: number } {
  const offsetMin = c.number(d?.offsetMin, join(path, 'offsetMin'), ...ANY, ' m');
  const offsetMax = c.number(d?.offsetMax, join(path, 'offsetMax'), ...ANY, ' m');
  if (!Number.isNaN(offsetMin) && !Number.isNaN(offsetMax) && offsetMin >= offsetMax) {
    c.fail(join(path, 'offsetMax'), 'must be greater than offsetMin');
  }
  checkOffsetOnRoad(c, road, s0, s1, offsetMin, join(path, 'offsetMin'));
  checkOffsetOnRoad(c, road, s0, s1, offsetMax, join(path, 'offsetMax'));
  return { offsetMin, offsetMax };
}

function readTerrain(c: Checker, roads: Roads, value: unknown, path: string): Terrain {
  const d = c.object(value, path, ['seed', 'extent', 'snowbankHeight', 'surface', 'bridges']);
  const bridges: StationRange[] = [];
  c.array(d?.bridges, join(path, 'bridges'))?.forEach((b, i) => {
    bridges.push(readStationRange(c, roads, b, join(join(path, 'bridges'), i)));
  });
  return {
    seed: c.integer(d?.seed, join(path, 'seed'), 0, 0xffffffff),
    extent: c.positive(d?.extent, join(path, 'extent'), SCENARIO_LIMITS.maxTerrainExtent, ' m'),
    snowbankHeight: c.number(
      d?.snowbankHeight,
      join(path, 'snowbankHeight'),
      0,
      SCENARIO_LIMITS.maxSnowbankHeight,
      ' m',
    ),
    surface: c.oneOf<SurfaceId>(d?.surface, join(path, 'surface'), SURFACE_IDS),
    bridges,
  };
}

function readPatch(c: Checker, roads: Roads, value: unknown, path: string): SurfacePatch {
  const d = c.object(value, path, [
    'road',
    'stationStart',
    'stationEnd',
    'offsetMin',
    'offsetMax',
    'surface',
  ]);
  const { range, road } = readRange(c, roads, d, path);
  return {
    ...range,
    ...readOffsetPair(c, road, d, range.stationStart, range.stationEnd, path),
    surface: c.oneOf<SurfaceId>(d?.surface, join(path, 'surface'), SURFACE_IDS),
  };
}

/** Objects may sit beyond the road edge (rails, a car on the shoulder), within the terrain. */
function checkOffsetInWorld(
  c: Checker,
  road: Road | null,
  s0: number,
  s1: number,
  offset: number,
  extent: number,
  path: string,
): void {
  if (!road || Number.isNaN(s0) || Number.isNaN(s1) || Number.isNaN(offset) || Number.isNaN(extent))
    return;
  const limit = maxHalfWidth(road, s0, s1) + extent;
  if (Math.abs(offset) > limit) {
    c.fail(
      path,
      `must be within the road and its terrain (${limit} m from the centreline here, got ${offset})`,
    );
  }
}

function readObject(
  c: Checker,
  roads: Roads,
  extent: number,
  value: unknown,
  path: string,
): ScenarioObject | null {
  const kind = kindOf(c, value, path, OBJECT_KINDS);
  if (kind === null) return null;
  if (kind === 'guardRail') {
    const d = c.object(value, path, ['kind', 'road', 'stationStart', 'stationEnd', 'offset']);
    const { range, road } = readRange(c, roads, d, path);
    const offset = c.number(d?.offset, join(path, 'offset'), ...ANY, ' m');
    checkOffsetInWorld(
      c,
      road,
      range.stationStart,
      range.stationEnd,
      offset,
      extent,
      join(path, 'offset'),
    );
    return { kind, ...range, offset };
  }
  const keys =
    kind === 'stoppedCar'
      ? ['kind', 'road', 'station', 'offset', 'relativeHeading']
      : ['kind', 'road', 'station', 'offset'];
  const d = c.object(value, path, keys);
  const road = roads.get(c, d?.road, join(path, 'road'));
  const station = c.number(d?.station, join(path, 'station'), ...NON_NEGATIVE, ' m');
  checkStation(c, road, station, join(path, 'station'));
  const offset = c.number(d?.offset, join(path, 'offset'), ...ANY, ' m');
  checkOffsetInWorld(c, road, station, station, offset, extent, join(path, 'offset'));
  const base = { road: road?.id ?? '', station, offset };
  if (kind === 'stoppedCar') {
    return {
      kind,
      ...base,
      relativeHeading: readHeading(c, d?.relativeHeading, join(path, 'relativeHeading')),
    };
  }
  return { kind, ...base };
}

function readMarker(c: Checker, roads: Roads, value: unknown, path: string): Marker {
  const d = c.object(value, path, [
    'id',
    'road',
    'station',
    'offsetMin',
    'offsetMax',
    'visible',
    'prompt',
  ]);
  const road = roads.get(c, d?.road, join(path, 'road'));
  const station = c.number(d?.station, join(path, 'station'), ...NON_NEGATIVE, ' m');
  checkStation(c, road, station, join(path, 'station'));
  return {
    id: c.id(d?.id, join(path, 'id')),
    road: road?.id ?? '',
    station,
    ...readOffsetPair(c, road, d, station, station, path),
    visible: c.boolean(d?.visible, join(path, 'visible')),
    prompt: d?.prompt === null ? null : c.id(d?.prompt, join(path, 'prompt')),
  };
}

function readAids(c: Checker, value: unknown, path: string): AidSwitches {
  const d = c.object(value, path, ['abs', 'tcs', 'esc']);
  return {
    abs: c.boolean(d?.abs, join(path, 'abs')),
    tcs: c.boolean(d?.tcs, join(path, 'tcs')),
    esc: c.boolean(d?.esc, join(path, 'esc')),
  };
}

function readStart(c: Checker, roads: Roads, value: unknown, path: string): StartState {
  const d = c.object(value, path, [
    'road',
    'station',
    'offset',
    'relativeHeading',
    'speed',
    'gear',
    'aids',
    'driverMayChangeAids',
  ]);
  const road = roads.get(c, d?.road, join(path, 'road'));
  const station = c.number(d?.station, join(path, 'station'), ...NON_NEGATIVE, ' m');
  checkStation(c, road, station, join(path, 'station'));
  const offset = c.number(d?.offset, join(path, 'offset'), ...ANY, ' m');
  checkOffsetOnRoad(c, road, station, station, offset, join(path, 'offset'));
  return {
    road: road?.id ?? '',
    station,
    offset,
    relativeHeading: readHeading(c, d?.relativeHeading, join(path, 'relativeHeading')),
    speed: c.number(d?.speed, join(path, 'speed'), 0, SCENARIO_LIMITS.maxStartSpeed, ' m/s'),
    gear: c.integer(d?.gear, join(path, 'gear'), 0, SCENARIO_LIMITS.maxGear),
    aids: readAids(c, d?.aids, join(path, 'aids')),
    driverMayChangeAids: c.boolean(d?.driverMayChangeAids, join(path, 'driverMayChangeAids')),
  };
}

function readEndCondition(
  c: Checker,
  markerIds: ReadonlySet<string>,
  value: unknown,
  path: string,
): EndCondition | null {
  const kind = kindOf(c, value, path, END_CONDITION_KINDS);
  if (kind === null) return null;
  const extra =
    kind === 'stopped' ? ['speedThreshold', 'holdTime'] : kind === 'crossedLine' ? ['marker'] : [];
  const d = c.object(
    value,
    path,
    ['kind', 'outcome', ...extra],
    kind === 'crossedLine'
      ? ['headingTolerance']
      : kind === 'leftRoad'
        ? ['wheels', 'edgeMargin']
        : [],
  );
  const outcome = c.oneOf<RunOutcome>(d?.outcome, join(path, 'outcome'), RUN_OUTCOMES);
  switch (kind) {
    case 'stopped':
      return {
        kind,
        speedThreshold: c.positive(
          d?.speedThreshold,
          join(path, 'speedThreshold'),
          SCENARIO_LIMITS.maxStartSpeed,
          ' m/s',
        ),
        holdTime: c.number(
          d?.holdTime,
          join(path, 'holdTime'),
          0,
          SCENARIO_LIMITS.maxHoldTime,
          ' s',
        ),
        outcome,
      };
    case 'crossedLine': {
      const marker = c.id(d?.marker, join(path, 'marker'));
      if (marker !== '' && !markerIds.has(marker))
        c.fail(join(path, 'marker'), `names no marker ("${marker}")`);
      if (d === null || d.headingTolerance === undefined) return { kind, marker, outcome };
      const headingTolerance = c.positive(
        d.headingTolerance,
        join(path, 'headingTolerance'),
        Math.PI,
        ' rad',
      );
      return { kind, marker, outcome, headingTolerance };
    }
    case 'leftRoad': {
      const condition: LeftRoadCondition = { kind, outcome };
      if (d !== null && d.wheels !== undefined)
        condition.wheels = c.oneOf<LeftRoadWheels>(
          d.wheels,
          join(path, 'wheels'),
          LEFT_ROAD_WHEELS,
        );
      if (d !== null && d.edgeMargin !== undefined)
        condition.edgeMargin = c.number(
          d.edgeMargin,
          join(path, 'edgeMargin'),
          0,
          SCENARIO_LIMITS.maxEdgeMargin,
          ' m',
        );
      return condition;
    }
    case 'collision':
      return { kind, outcome };
  }
}

function readRun(
  c: Checker,
  markerIds: ReadonlySet<string>,
  value: unknown,
  path: string,
): RunRules {
  const d = c.object(value, path, ['timeLimit', 'endConditions']);
  const endConditions: EndCondition[] = [];
  c.array(d?.endConditions, join(path, 'endConditions'))?.forEach((e, i) => {
    const condition = readEndCondition(c, markerIds, e, join(join(path, 'endConditions'), i));
    if (condition) endConditions.push(condition);
  });
  return {
    timeLimit:
      d?.timeLimit === null
        ? null
        : c.positive(d?.timeLimit, join(path, 'timeLimit'), SCENARIO_LIMITS.maxTimeLimit, ' s'),
    endConditions,
  };
}

function readScoring(c: Checker, roads: Roads, value: unknown, path: string): ScoringHooks {
  const d = c.object(value, path, [
    'safeSpeed',
    'safeSpeedZone',
    'techniqueChecks',
    'referenceTraceId',
  ]);
  const techniqueChecks: TechniqueCheckId[] = [];
  c.array(d?.techniqueChecks, join(path, 'techniqueChecks'), 1)?.forEach((t, i) => {
    const p = join(join(path, 'techniqueChecks'), i);
    const id = c.oneOf<TechniqueCheckId>(t, p, TECHNIQUE_CHECK_IDS);
    if (t !== id) return;
    if (techniqueChecks.includes(id)) c.fail(p, `repeats "${id}"`);
    else techniqueChecks.push(id);
  });
  return {
    safeSpeed: c.positive(
      d?.safeSpeed,
      join(path, 'safeSpeed'),
      SCENARIO_LIMITS.maxStartSpeed,
      ' m/s',
    ),
    safeSpeedZone: readStationRange(c, roads, d?.safeSpeedZone, join(path, 'safeSpeedZone')),
    techniqueChecks,
    referenceTraceId:
      d?.referenceTraceId === null
        ? null
        : c.id(d?.referenceTraceId, join(path, 'referenceTraceId')),
  };
}

/**
 * A drill run must be able to end, and to end well: without an end condition whose outcome is
 * "completed" the run either never ends (no time limit, no conditions) or can only fail.
 */
function checkDrillCanEnd(c: Checker, run: RunRules): void {
  if (run.endConditions.some((e) => e.outcome === 'completed')) return;
  c.fail(
    'run.endConditions',
    run.timeLimit === null && run.endConditions.length === 0
      ? 'a drill must be able to end: add an end condition with the outcome "completed"'
      : 'a drill needs at least one end condition with the outcome "completed"',
  );
}

function checkUnique(
  c: Checker,
  /** Each id with its index in the input list, so the error points at the right item. */
  ids: readonly { id: string; index: number }[],
  path: (i: number) => string,
  what: string,
): void {
  const seen = new Set<string>();
  for (const { id, index } of ids) {
    if (id === '') continue;
    if (seen.has(id)) c.fail(path(index), `repeats the ${what} id "${id}"`);
    seen.add(id);
  }
}

/**
 * Check untrusted scenario data. Returns the typed scenario (a fresh copy) or every problem found
 * (up to `SCENARIO_LIMITS.maxErrors`), each with its path and a readable message.
 */
export function validateScenario(data: unknown): ScenarioValidation {
  // Data from JSON or structuredClone cannot throw while read, but a getter or a Proxy trap can.
  // The contract is "returns errors", so turn any throw into one error. The thrown value is not
  // shown: it is untrusted too.
  try {
    return readScenario(data);
  } catch {
    return { ok: false, errors: [{ path: '', message: 'could not be read (reading it threw)' }] };
  }
}

function readScenario(data: unknown): ScenarioValidation {
  const c = new Checker();
  const d = c.object(data, '', [
    'formatVersion',
    'id',
    'kind',
    'roads',
    'terrain',
    'surfacePatches',
    'objects',
    'markers',
    'scenery',
    'start',
    'run',
    'scoring',
  ]);
  if (!d) return { ok: false, errors: c.errors };

  if (d.formatVersion !== SCENARIO_FORMAT_VERSION) {
    c.fail('formatVersion', `must be ${SCENARIO_FORMAT_VERSION}`);
  }
  const id = c.id(d.id, 'id');
  const kind = c.oneOf<ScenarioKind>(d.kind, 'kind', SCENARIO_KINDS);

  const roadList: Road[] = [];
  const roadIds: { id: string; index: number }[] = [];
  const brokenRoads = new Set<string>();
  c.array(d.roads, 'roads', 1)?.forEach((r, i) => {
    const before = c.errors.length;
    const road = readRoad(c, r, join('roads', i));
    if (!road) return;
    roadList.push(road);
    roadIds.push({ id: road.id, index: i });
    if (c.errors.length > before) brokenRoads.add(road.id);
  });
  checkUnique(c, roadIds, (i) => `roads[${i}].id`, 'road');
  const roads = new Roads(roadList, brokenRoads);

  const terrain = readTerrain(c, roads, d.terrain, 'terrain');

  const surfacePatches: SurfacePatch[] = [];
  c.array(d.surfacePatches, 'surfacePatches')?.forEach((p, i) => {
    surfacePatches.push(readPatch(c, roads, p, join('surfacePatches', i)));
  });

  const objects: ScenarioObject[] = [];
  c.array(d.objects, 'objects')?.forEach((o, i) => {
    const object = readObject(c, roads, terrain.extent, o, join('objects', i));
    if (object) objects.push(object);
  });

  const markers: Marker[] = [];
  const markerIdList: { id: string; index: number }[] = [];
  c.array(d.markers, 'markers')?.forEach((m, i) => {
    const marker = readMarker(c, roads, m, join('markers', i));
    markers.push(marker);
    markerIdList.push({ id: marker.id, index: i });
  });
  checkUnique(c, markerIdList, (i) => `markers[${i}].id`, 'marker');
  const markerIds = new Set(markers.map((m) => m.id));

  const sceneryData = c.object(d.scenery, 'scenery', ['shaded']);
  const scenery: Scenery = { shaded: [] };
  c.array(sceneryData?.shaded, 'scenery.shaded')?.forEach((s, i) => {
    scenery.shaded.push(readStationRange(c, roads, s, join('scenery.shaded', i)));
  });

  const start = readStart(c, roads, d.start, 'start');
  const errorsBeforeRun = c.errors.length;
  const run = readRun(c, markerIds, d.run, 'run');
  // Judge whether a drill can end only from run rules that read cleanly: one mistake, one message.
  const runReadCleanly = c.errors.length === errorsBeforeRun;

  let scoring: ScoringHooks | null = null;
  if (kind === 'drill') {
    if (runReadCleanly) checkDrillCanEnd(c, run);
    if (d.scoring === null) c.fail('scoring', 'is required for a drill');
    else scoring = readScoring(c, roads, d.scoring, 'scoring');
  } else if (d.scoring !== null) {
    c.fail('scoring', 'must be null in free drive');
  }

  if (c.errors.length > 0) return { ok: false, errors: c.errors };
  return {
    ok: true,
    scenario: {
      formatVersion: SCENARIO_FORMAT_VERSION,
      id,
      kind,
      roads: roadList,
      terrain,
      surfacePatches,
      objects,
      markers,
      scenery,
      start,
      run,
      scoring,
    },
  };
}

/** One line per error, for logs and test failure messages. */
export function formatScenarioErrors(errors: readonly ScenarioError[]): string {
  return errors.map((e) => `${e.path === '' ? '(root)' : e.path}: ${e.message}`).join('\n');
}
