/**
 * Bridges as the driver sees them (docs/spec.md, section 6.2): a concrete deck slab under the road
 * surface, piers down to the creek bed, and the creek bed itself, frozen and snow-covered, where
 * the terrain falls away under the deck (`Terrain.bridges`, src/scenarios/terrain.ts).
 *
 * Visual only: the car drives on the road surface mesh and meets the guard rails, as anywhere else
 * (the Rapier world has no deck or pier). The terrain ribbons stop at the paved edges, so without
 * the creek bed the gap between the two dropped ribbons would show the far snowfield below.
 *
 * The bridge's materials live here and nowhere else (spec 9: one module per object type, #108).
 * Sizes and colours are look and feel (owner-review R32).
 */

import { Group, MeshLambertMaterial } from 'three';
import { rotateVec3 } from '../physics/math';
import { roadSurfacePoint, sampleRoad, type RoadGeometry } from '../scenarios/geometry';
import { BRIDGE_DROP, BRIDGE_RAMP } from '../scenarios/terrain';
import type { Scenario, StationRange } from '../scenarios/types';
import { objectRotation } from '../worker/world/objects';
import type { Vec3 } from '../physics/types';
import { boxInstances, type BoxInstance } from './boxInstances';

/** Concrete, sRGB. */
export const BRIDGE_CONCRETE_COLOUR = 0x9c9a94;
/** Snow on the frozen creek, sRGB (a little greyer than the terrain's snow, to read as ice). */
export const CREEK_COLOUR = 0xd5dde4;

/** Deck slab: thickness, m, how far it reaches past each paved edge, m, and past each end, m. */
export const DECK = { thickness: 0.9, edge: 1.0, overhang: 2 } as const;
/** How far the slab's top sits under the road surface, m (no z-fighting with the road). */
export const DECK_GAP = 0.03;
/** Length of one slab or creek-bed piece along the road, m. */
export const DECK_PIECE = 4;
/** Spacing of the piers along the deck, m, and a pier's size across and along the road, m. */
export const PIER = { spacing: 35, across: 2.4, along: 1.2 } as const;

const UP: Readonly<Vec3> = { x: 0, y: 1, z: 0 };

/** How far the terrain is dropped at a station of a bridge, 0..1 (as `bridgeFactor` in terrain). */
function dropFactor(range: StationRange, station: number): number {
  const inside = Math.min(station - range.stationStart, range.stationEnd - station);
  return Math.min(Math.max(inside / BRIDGE_RAMP, 0), 1);
}

/** The slab, pier and creek-bed boxes of one bridge. */
export interface BridgeBoxes {
  deck: BoxInstance[];
  piers: BoxInstance[];
  creek: BoxInstance[];
}

/** The boxes of each of a scenario's bridges, in scenario order. */
export function bridgeBoxes(
  scenario: Readonly<Scenario>,
  geometries: readonly RoadGeometry[],
): BridgeBoxes[] {
  const bridges: BridgeBoxes[] = [];
  const byRoad = new Map(geometries.map((g) => [g.road.id, g]));
  for (const range of scenario.terrain.bridges) {
    const deck: BoxInstance[] = [];
    const piers: BoxInstance[] = [];
    const creek: BoxInstance[] = [];
    bridges.push({ deck, piers, creek });
    const geometry = byRoad.get(range.road);
    if (!geometry) throw new Error(`bridge on unknown road "${range.road}"`);
    const s0 = Math.max(range.stationStart - DECK.overhang, 0);
    const s1 = Math.min(range.stationEnd + DECK.overhang, geometry.length);
    const pieces = Math.max(1, Math.ceil((s1 - s0) / DECK_PIECE));
    const sample = sampleRoad(geometry, s0);
    const a = roadSurfacePoint(sample, 0);
    const b: Vec3 = { x: 0, y: 0, z: 0 };
    for (let i = 1; i <= pieces; i++) {
      const station = s0 + ((s1 - s0) * i) / pieces;
      const mid = station - (s1 - s0) / pieces / 2;
      const midSample = sampleRoad(geometry, mid);
      const width = midSample.width;
      const bank = midSample.bank;
      roadSurfacePoint(sampleRoad(geometry, station, sample), 0, b);
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const dz = b.z - a.z;
      const run = Math.hypot(dx, dz);
      const heading = Math.atan2(-dx, -dz);
      const rotation = objectRotation(heading, Math.atan2(dy, run), bank);
      const up = rotateVec3(rotation, UP);
      const sink = DECK_GAP + DECK.thickness / 2;
      const centre = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, z: (a.z + b.z) / 2 };
      deck.push({
        centre: { x: centre.x - up.x * sink, y: centre.y - up.y * sink, z: centre.z - up.z * sink },
        size: { x: width + 2 * DECK.edge, y: DECK.thickness, z: Math.hypot(run, dy) },
        rotation,
      });
      // The creek bed fills the gap between the two dropped terrain ribbons, level across.
      const drop = BRIDGE_DROP * dropFactor(range, mid);
      if (drop > 0) {
        const flat = objectRotation(heading, Math.atan2(dy, run), 0);
        creek.push({
          centre: { x: centre.x, y: centre.y - drop - 0.25, z: centre.z },
          size: { x: width + 1, y: 0.5, z: Math.hypot(run, dy) + 0.2 },
          rotation: flat,
        });
      }
      a.x = b.x;
      a.y = b.y;
      a.z = b.z;
    }
    // Piers stand inside the span, where the terrain has fully dropped.
    const span = range.stationEnd - range.stationStart;
    const count = Math.floor(span / PIER.spacing);
    for (let k = 1; k <= count; k++) {
      const station = range.stationStart + (span * k) / (count + 1);
      if (dropFactor(range, station) < 1) continue;
      const s = sampleRoad(geometry, station);
      const top = roadSurfacePoint(s, 0);
      const topY = top.y - DECK_GAP - DECK.thickness;
      const bottomY = top.y - BRIDGE_DROP - 0.5;
      piers.push({
        centre: { x: top.x, y: (topY + bottomY) / 2, z: top.z },
        size: { x: PIER.across, y: topY - bottomY, z: PIER.along },
        rotation: objectRotation(s.heading, 0, 0),
      });
    }
  }
  return bridges;
}

/** The bridges of a scenario as instanced meshes (an empty group when it has none). */
export function createBridges(
  scenario: Readonly<Scenario>,
  geometries: readonly RoadGeometry[],
): { group: Group; dispose(): void } {
  const group = new Group();
  group.name = 'bridges';
  const bridges = bridgeBoxes(scenario, geometries);
  const concrete = new MeshLambertMaterial({ color: BRIDGE_CONCRETE_COLOUR });
  const ice = new MeshLambertMaterial({ color: CREEK_COLOUR });
  const parts = [
    boxInstances(
      'bridge-deck',
      bridges.map((b) => b.deck),
      concrete,
      true,
    ),
    boxInstances(
      'bridge-piers',
      bridges.map((b) => b.piers),
      concrete,
      true,
    ),
    boxInstances(
      'bridge-creek',
      bridges.map((b) => b.creek),
      ice,
      false,
    ),
  ];
  for (const part of parts) group.add(part.group);
  return {
    group,
    dispose() {
      for (const part of parts) part.dispose();
      concrete.dispose();
      ice.dispose();
    },
  };
}
