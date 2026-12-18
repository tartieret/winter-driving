import { describe, expect, it } from 'vitest';
import { tinyScenario } from '../scenarios/examples/tiny';
import { buildRoadGeometry, roadSurfacePoint, sampleRoad, stationAt } from '../scenarios/geometry';
import { mountainHighway } from '../scenarios/highway';
import { BRIDGE_DROP, buildTerrainMesh } from '../scenarios/terrain';
import { bridgeBoxes, createBridges, DECK, DECK_GAP } from './bridge';

describe('bridge', () => {
  const geometries = mountainHighway.roads.map(buildRoadGeometry);
  const bridge = mountainHighway.terrain.bridges[0];
  if (!bridge) throw new Error('the highway has a bridge');

  it('puts a deck under the road over the span and its overhang, piers and a creek bed', () => {
    const [boxes] = bridgeBoxes(mountainHighway, geometries);
    if (!boxes) throw new Error('one bridge');
    const { deck, piers, creek } = boxes;
    const span = bridge.stationEnd - bridge.stationStart + 2 * DECK.overhang;
    expect(deck.reduce((n, b) => n + b.size.z, 0)).toBeGreaterThanOrEqual(span - 1e-6);
    expect(piers.length).toBeGreaterThanOrEqual(2);
    expect(creek.length).toBeGreaterThan(0);
    // The deck's top sits just under the road surface (the bridge is on a straight).
    const g = geometries[0];
    if (!g) throw new Error('no road');
    for (const b of deck) {
      const top = b.centre.y + b.size.y / 2;
      const station = stationAt(g, b.centre).station;
      const road = roadSurfacePoint(sampleRoad(g, station), 0).y;
      // Within a few millimetres: a 4 m piece is a chord of the vertical curve at the bridge end.
      expect(Math.abs(top - (road - DECK_GAP))).toBeLessThan(0.005);
      expect(b.size.x).toBeCloseTo(7.2 + 2 * DECK.edge, 9);
    }
  });

  it('fills the gap between the dropped terrain ribbons with the creek bed, at their height', () => {
    const terrain = buildTerrainMesh(geometries, mountainHighway.terrain);
    const creek = bridgeBoxes(mountainHighway, geometries)[0]?.creek ?? [];
    const middle = (bridge.stationStart + bridge.stationEnd) / 2;
    // Terrain vertices on the paved edge (distance 0) near the middle of the bridge.
    let edgeY = Number.NaN;
    for (let v = 0; v < terrain.edgeDistances.length; v++) {
      if (
        terrain.edgeDistances[v] === 0 &&
        Math.abs((terrain.stations[v] as number) - middle) < 3
      ) {
        edgeY = terrain.positions[3 * v + 1] as number;
        break;
      }
    }
    const g = geometries[0];
    if (!g) throw new Error('no road');
    const roadY = roadSurfacePoint(sampleRoad(g, middle), 0).y;
    expect(edgeY).toBeCloseTo(roadY - BRIDGE_DROP, 3);
    // The creek piece under the middle of the bridge.
    const under = creek.find((b) => Math.abs(stationAt(g, b.centre).station - middle) < 2.5);
    if (!under) throw new Error('no creek bed under the middle');
    expect(under.centre.y + under.size.y / 2).toBeCloseTo(roadY - BRIDGE_DROP, 3);
  });

  it('builds nothing for a scenario without a bridge', () => {
    const empty = bridgeBoxes(tinyScenario, tinyScenario.roads.map(buildRoadGeometry));
    expect(empty).toEqual([]);
    const built = createBridges(tinyScenario, tinyScenario.roads.map(buildRoadGeometry));
    built.dispose();
  });
});
