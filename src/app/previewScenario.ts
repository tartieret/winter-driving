/**
 * The free-drive road of the app shell (src/app/app.ts) until the mountain highway (#44): a closed loop, about 1.4 km, so the
 * owner can drive without reaching the end of the road. Two identical halves, each a straight, a
 * gentle S-bend, a straight and a 180 degree left-hand turn (clothoid, arc, clothoid), so the loop
 * closes by symmetry: the second half is the first turned by 180 degrees.
 *
 * Not a drill: no markers, no scoring, no end condition. The drills come with #37 to #43, and the
 * mountain highway (#44) replaces this loop in free drive.
 */

import type { SurfaceId } from '../physics/types';
import type { RoadSegment, Scenario } from '../scenarios/types';
import { SCENARIO_FORMAT_VERSION } from '../scenarios/types';
import { STRINGS } from '../ui/strings';

/** The surfaces free drive offers, in the order the free-drive screen lists them. */
export const PREVIEW_SURFACES = [
  'packedSnow',
  'dryAsphalt',
] as const satisfies readonly SurfaceId[];
export type PreviewSurface = (typeof PREVIEW_SURFACES)[number];

/** Labels for the free-drive screen (`src/ui/strings.ts`, W10). */
export const PREVIEW_SURFACE_LABELS: Readonly<Record<PreviewSurface, string>> =
  STRINGS.freeDrive.surfaces;

/** Paved width, m (two lanes). */
const WIDTH = 7.5;
/** Radius of the two hairpin turns, m. */
const TURN_RADIUS = 80;
/** Length of each transition clothoid into and out of a turn, m. */
const TRANSITION_LENGTH = 40;
/** Radius of the S-bend's two arcs, m. */
const S_BEND_RADIUS = 200;
/** Length of each arc of the S-bend, m. */
const S_BEND_LENGTH = 60;
/** Bank of the hairpin turns, rad (into the turn). */
const TURN_BANK = 0.03;

/** One half of the loop: heading change π, so two halves close the loop. */
function halfLoop(): RoadSegment[] {
  const k = 1 / TURN_RADIUS;
  // Clothoid in and out each turn by k·L/2; the arc does the rest of π.
  const arcLength = (Math.PI - k * TRANSITION_LENGTH) * TURN_RADIUS;
  const flat = { grade: 0, bank: 0, width: WIDTH };
  return [
    { kind: 'straight', length: 150, ...flat },
    { kind: 'arc', length: S_BEND_LENGTH, radius: S_BEND_RADIUS, ...flat },
    { kind: 'arc', length: S_BEND_LENGTH, radius: -S_BEND_RADIUS, ...flat },
    { kind: 'straight', length: 150, ...flat },
    {
      kind: 'clothoid',
      length: TRANSITION_LENGTH,
      curvatureStart: 0,
      curvatureEnd: k,
      grade: 0,
      bank: TURN_BANK,
      width: WIDTH,
    },
    {
      kind: 'arc',
      length: arcLength,
      radius: TURN_RADIUS,
      grade: 0,
      bank: TURN_BANK,
      width: WIDTH,
    },
    {
      kind: 'clothoid',
      length: TRANSITION_LENGTH,
      curvatureStart: k,
      curvatureEnd: 0,
      grade: 0,
      bank: TURN_BANK,
      width: WIDTH,
    },
  ];
}

/** The preview's free-drive scenario on `surface`: the car at rest in the right lane. */
export function previewScenario(surface: PreviewSurface): Scenario {
  return {
    formatVersion: SCENARIO_FORMAT_VERSION,
    id: `preview-${surface}`,
    kind: 'freeDrive',
    roads: [
      {
        id: 'loop',
        start: { position: { x: 0, y: 0, z: 0 }, heading: 0 },
        segments: [...halfLoop(), ...halfLoop()],
        surface,
      },
    ],
    terrain: { seed: 7, extent: 30, snowbankHeight: 0.6, surface: 'packedSnow', bridges: [] },
    surfacePatches: [],
    objects: [],
    markers: [],
    scenery: { shaded: [] },
    start: {
      road: 'loop',
      station: 10,
      // Right lane: offsets are + left of the centreline.
      offset: -WIDTH / 4,
      relativeHeading: 0,
      speed: 0,
      gear: 1,
      aids: { abs: true, tcs: true, esc: true },
      driverMayChangeAids: false,
    },
    // No time limit and no end condition: the worker's 10 minute recording cap ends the run.
    run: { timeLimit: null, endConditions: [] },
    scoring: null,
  };
}
