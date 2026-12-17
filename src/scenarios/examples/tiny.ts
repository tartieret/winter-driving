/**
 * A tiny scenario for tests: one short road (straight, clothoid, left arc) with every kind of
 * entry the format has. Not a real drill: drills and roads come with #36 and #44.
 */

import type { Scenario } from '../types';
import { SCENARIO_FORMAT_VERSION } from '../types';

/** 100 m straight + 30 m clothoid + 60 m arc = 190 m. */
export const TINY_ROAD_LENGTH = 190;

export const tinyScenario: Scenario = {
  formatVersion: SCENARIO_FORMAT_VERSION,
  id: 'tiny',
  kind: 'drill',
  roads: [
    {
      id: 'main',
      start: { position: { x: 0, y: 0, z: 0 }, heading: 0 },
      segments: [
        { kind: 'straight', length: 100, grade: 0, bank: 0, width: 7 },
        {
          kind: 'clothoid',
          length: 30,
          grade: 0.02,
          bank: 0.02,
          width: 7,
          curvatureStart: 0,
          curvatureEnd: 0.01,
        },
        { kind: 'arc', length: 60, grade: 0.02, bank: 0.04, width: 7, radius: 100 },
      ],
      surface: 'packedSnow',
    },
  ],
  terrain: { seed: 42, extent: 30, snowbankHeight: 0.6, surface: 'packedSnow', bridges: [] },
  surfacePatches: [
    {
      road: 'main',
      stationStart: 0,
      stationEnd: 40,
      offsetMin: -3.5,
      offsetMax: 3.5,
      surface: 'dryAsphalt',
    },
  ],
  objects: [
    { kind: 'cone', road: 'main', station: 60, offset: 3 },
    { kind: 'stoppedCar', road: 'main', station: 90, offset: 1.75, relativeHeading: 0 },
    { kind: 'guardRail', road: 'main', stationStart: 100, stationEnd: 190, offset: -4.5 },
  ],
  markers: [
    {
      id: 'brakingLine',
      road: 'main',
      station: 50,
      offsetMin: -3.5,
      offsetMax: 3.5,
      visible: true,
      prompt: 'pressAndHold',
    },
    {
      id: 'finish',
      road: 'main',
      station: 180,
      offsetMin: -3.5,
      offsetMax: 3.5,
      visible: false,
      prompt: null,
    },
  ],
  scenery: { shaded: [{ road: 'main', stationStart: 130, stationEnd: 190 }] },
  start: {
    road: 'main',
    station: 5,
    offset: 1.75,
    relativeHeading: 0,
    speed: 0,
    gear: 1,
    aids: { abs: true, tcs: true, esc: true },
    driverMayChangeAids: false,
  },
  run: {
    timeLimit: 60,
    endConditions: [
      { kind: 'stopped', speedThreshold: 0.2, holdTime: 1, outcome: 'completed' },
      { kind: 'crossedLine', marker: 'finish', outcome: 'completed' },
      { kind: 'leftRoad', outcome: 'failed' },
      { kind: 'collision', outcome: 'failed' },
    ],
  },
  scoring: {
    safeSpeed: 50 / 3.6,
    safeSpeedZone: { road: 'main', stationStart: 40, stationEnd: 50 },
    techniqueChecks: ['pressAndHoldWithAbs', 'noAbsPumping'],
    referenceTraceId: null,
  },
};
