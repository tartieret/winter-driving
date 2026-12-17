import { describe, expect, it } from 'vitest';
import type { AidSwitches } from '../physics/types';
import { tinyScenario } from './examples/tiny';
import type {
  Road,
  RoadSegment,
  Scenario,
  ScoringHooks,
  StartState,
  TechniqueCheckId,
} from './types';
import { TECHNIQUE_CHECK_IDS } from './types';
import { formatScenarioErrors, validateScenario } from './validate';

// A sketch, not content: these show that the format can express the training area, drills 1 to 7
// (docs/spec.md, section 6.2, and the concept's drill table) and the mountain highway. Lengths,
// positions and speeds are placeholders; the real data comes with #36 (training area) and #44
// (highway).

const KMH = 1 / 3.6;
const ALL_AIDS: AidSwitches = { abs: true, tcs: true, esc: true };

/** The training area: a flat pad, the 100 m radius curve, a lane-change lane and the 8 % grade. */
const trainingRoads: Road[] = [
  {
    id: 'pad',
    start: { position: { x: 0, y: 0, z: 0 }, heading: 0 },
    segments: [{ kind: 'straight', length: 150, grade: 0, bank: 0, width: 40 }],
    surface: 'packedSnow',
  },
  {
    id: 'curve',
    start: { position: { x: 200, y: 0, z: 0 }, heading: 0 },
    segments: [
      { kind: 'straight', length: 80, grade: 0, bank: 0, width: 8 },
      { kind: 'arc', length: Math.PI * 100, grade: 0, bank: 0, width: 8, radius: 100 },
    ],
    surface: 'packedSnow',
  },
  {
    id: 'lane',
    start: { position: { x: -200, y: 0, z: 0 }, heading: 0 },
    segments: [{ kind: 'straight', length: 300, grade: 0, bank: 0, width: 7.4 }],
    surface: 'packedSnow',
  },
  {
    id: 'hill',
    start: { position: { x: 400, y: 0, z: 0 }, heading: 0 },
    segments: [
      { kind: 'straight', length: 20, grade: 0, bank: 0, width: 7 },
      { kind: 'straight', length: 80, grade: 0.08, bank: 0, width: 7 },
    ],
    surface: 'packedSnow',
  },
];

function start(
  road: string,
  station: number,
  speedKmh: number,
  aids: AidSwitches,
  gear = 3,
): StartState {
  return {
    road,
    station,
    offset: 0,
    relativeHeading: 0,
    speed: speedKmh * KMH,
    gear,
    aids,
    driverMayChangeAids: false,
  };
}

function scoring(
  road: string,
  from: number,
  to: number,
  safeSpeedKmh: number,
  checks: TechniqueCheckId[],
): ScoringHooks {
  return {
    safeSpeed: safeSpeedKmh * KMH,
    safeSpeedZone: { road, stationStart: from, stationEnd: to },
    techniqueChecks: checks,
    referenceTraceId: null,
  };
}

function drill(
  id: string,
  fields: Partial<Scenario> & Pick<Scenario, 'start' | 'scoring'>,
): Scenario {
  return {
    formatVersion: 1,
    id,
    kind: 'drill',
    roads: trainingRoads,
    terrain: { seed: 1, extent: 40, snowbankHeight: 0.8, surface: 'packedSnow', bridges: [] },
    surfacePatches: [],
    objects: [],
    markers: [],
    scenery: { shaded: [] },
    run: {
      timeLimit: 60,
      endConditions: [
        { kind: 'stopped', speedThreshold: 0.2, holdTime: 1, outcome: 'completed' },
        { kind: 'leftRoad', outcome: 'failed' },
        { kind: 'collision', outcome: 'failed' },
      ],
    },
    ...fields,
  };
}

const drills: Scenario[] = [
  // 1. Feel the grip: accelerate and brake on the dry strip, then on snow.
  drill('drill1-feel-the-grip', {
    surfacePatches: [
      {
        road: 'pad',
        stationStart: 0,
        stationEnd: 150,
        offsetMin: 8,
        offsetMax: 16,
        surface: 'dryAsphalt',
      },
    ],
    markers: [
      {
        id: 'brakeHere',
        road: 'pad',
        station: 90,
        offsetMin: -20,
        offsetMax: 20,
        visible: true,
        prompt: 'brakeNow',
      },
    ],
    start: { ...start('pad', 5, 0, ALL_AIDS, 1), offset: 12 },
    scoring: scoring('pad', 0, 90, 40, ['gentleThrottle', 'progressiveBraking']),
  }),
  // 2. ABS stop: full brake, ABS on, steer around an obstacle.
  drill('drill2-abs-stop', {
    objects: [{ kind: 'stoppedCar', road: 'pad', station: 120, offset: 0, relativeHeading: 0 }],
    markers: [
      {
        id: 'brakeHere',
        road: 'pad',
        station: 70,
        offsetMin: -20,
        offsetMax: 20,
        visible: true,
        prompt: 'pressAndHold',
      },
    ],
    start: start('pad', 0, 50, ALL_AIDS),
    scoring: scoring('pad', 0, 70, 50, [
      'pressAndHoldWithAbs',
      'noAbsPumping',
      'steerAroundObstacle',
    ]),
  }),
  // 3. The same stop with ABS off: locked wheels, compare.
  drill('drill3-locked-wheels', {
    objects: [{ kind: 'cone', road: 'pad', station: 120, offset: 0 }],
    start: start('pad', 0, 50, { abs: false, tcs: true, esc: true }),
    scoring: scoring('pad', 0, 70, 50, ['releaseLockedBrakesToSteer']),
  }),
  // 4. Hill start on the 8 % grade with TCS.
  drill('drill4-hill-start', {
    markers: [
      {
        id: 'top',
        road: 'hill',
        station: 95,
        offsetMin: -3.5,
        offsetMax: 3.5,
        visible: true,
        prompt: null,
      },
    ],
    start: start('hill', 30, 0, ALL_AIDS, 1),
    run: {
      timeLimit: 60,
      endConditions: [{ kind: 'crossedLine', marker: 'top', outcome: 'completed' }],
    },
    scoring: scoring('hill', 20, 100, 20, ['gentleThrottle']),
  }),
  // 5. Understeer in the 100 m curve: too fast, ease off, no added lock.
  drill('drill5-understeer', {
    start: start('curve', 10, 60, ALL_AIDS),
    scoring: scoring('curve', 80, 200, 45, ['easeOffInSkid', 'noAddedLockInUndersteer']),
  }),
  // 6. Lift-off oversteer in the curve, ESC off: look and steer where you want to go.
  drill('drill6-oversteer', {
    start: start('curve', 10, 55, { abs: true, tcs: false, esc: false }),
    scoring: scoring('curve', 80, 200, 45, [
      'easeOffInSkid',
      'brakeReleasedInRearSkid',
      'steerTowardIntendedPath',
    ]),
  }),
  // 7. Lane change around a stopped car, then recover without a second skid.
  drill('drill7-lane-change', {
    objects: [
      { kind: 'stoppedCar', road: 'lane', station: 150, offset: -1.85, relativeHeading: 0 },
      { kind: 'cone', road: 'lane', station: 140, offset: -3.5 },
    ],
    markers: [
      {
        id: 'clear',
        road: 'lane',
        station: 280,
        offsetMin: -3.7,
        offsetMax: 3.7,
        visible: false,
        prompt: null,
      },
    ],
    start: { ...start('lane', 10, 70, ALL_AIDS), offset: -1.85 },
    run: {
      timeLimit: 60,
      endConditions: [
        { kind: 'crossedLine', marker: 'clear', outcome: 'completed' },
        { kind: 'leftRoad', outcome: 'failed' },
        { kind: 'collision', outcome: 'failed' },
      ],
    },
    scoring: scoring('lane', 0, 140, 60, ['steerTowardIntendedPath', 'straightenAsCarRecovers']),
  }),
];

/** Mountain highway: two lanes, grades up to 7 %, curves of 150 to 600 m, one bridge, shade. */
function highwaySegments(): RoadSegment[] {
  const w = 7.4;
  const spiral = (from: number, to: number, grade: number): RoadSegment => ({
    kind: 'clothoid',
    length: 60,
    grade,
    bank: 0,
    width: w,
    curvatureStart: from,
    curvatureEnd: to,
  });
  return [
    { kind: 'straight', length: 400, grade: 0.03, bank: 0, width: w },
    spiral(0, 1 / 300, 0.05),
    { kind: 'arc', length: 250, grade: 0.07, bank: 0.06, width: w, radius: 300 },
    spiral(1 / 300, 0, 0.05),
    { kind: 'straight', length: 200, grade: 0, bank: 0, width: w },
    spiral(0, -1 / 150, -0.04),
    { kind: 'arc', length: 180, grade: -0.07, bank: -0.08, width: w, radius: -150 },
    spiral(-1 / 150, 0, -0.04),
    { kind: 'arc', length: 400, grade: 0.02, bank: 0.03, width: w, radius: 600 },
  ];
}

const highway: Scenario = {
  formatVersion: 1,
  id: 'mountain-highway',
  kind: 'freeDrive',
  roads: [
    {
      id: 'hwy',
      start: { position: { x: 0, y: 500, z: 0 }, heading: 0.3 },
      segments: highwaySegments(),
      surface: 'packedSnow',
    },
  ],
  terrain: {
    seed: 2026,
    extent: 300,
    snowbankHeight: 1.2,
    surface: 'packedSnow',
    bridges: [{ road: 'hwy', stationStart: 500, stationEnd: 580 }],
  },
  surfacePatches: [],
  objects: [{ kind: 'guardRail', road: 'hwy', stationStart: 800, stationEnd: 1200, offset: -4.2 }],
  markers: [],
  scenery: { shaded: [{ road: 'hwy', stationStart: 980, stationEnd: 1160 }] },
  start: { ...start('hwy', 10, 0, ALL_AIDS, 1), offset: 1.85, driverMayChangeAids: true },
  run: { timeLimit: null, endConditions: [] },
  scoring: null,
};

describe('scenario format coverage', () => {
  it.each([...drills, highway].map((s) => [s.id, s] as const))('expresses %s', (_id, scenario) => {
    const result = validateScenario(scenario);
    expect(result.ok, result.ok ? '' : formatScenarioErrors(result.errors)).toBe(true);
  });

  it('covers every technique check with at least one drill', () => {
    const used = new Set(drills.flatMap((d) => d.scoring?.techniqueChecks ?? []));
    expect([...TECHNIQUE_CHECK_IDS].filter((id) => !used.has(id))).toEqual([]);
  });
});

/** Every key name in a value, recursively. */
function keysOf(value: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(value)) value.forEach((v) => keysOf(v, out));
  else if (typeof value === 'object' && value !== null) {
    for (const [k, v] of Object.entries(value)) {
      out.add(k);
      keysOf(v, out);
    }
  }
  return out;
}

describe('Product Rule 1: no force, grip change or input in the format', () => {
  it('has no field that names a force, grip, friction or control input', () => {
    const keys = keysOf([tinyScenario, ...drills, highway]);
    const forbidden =
      /force|grip|friction|mu$|torque|impulse|push|steer|throttle|brake|handbrake|input|assist|skid/i;
    expect([...keys].filter((k) => forbidden.test(k))).toEqual([]);
  });
});
