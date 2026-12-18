import { Group, Mesh, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { tinyScenario } from '../scenarios/examples/tiny';
import { buildRoadGeometry, roadSurfacePoint, sampleRoad } from '../scenarios/geometry';
import { trainingAreaScenario } from '../scenarios/trainingArea';
import type { Marker, Road } from '../scenarios/types';
import { objectShapes } from '../worker/world/objects';
import { CONE_V0 } from './materials/objects';
import {
  coneGeometry,
  createScenarioObjects,
  MARKER_LINE_DEPTH,
  markerLineGeometry,
} from './objects';

const geometries = tinyScenario.roads.map(buildRoadGeometry);

describe('scenario objects', () => {
  it('draws one node per object at its collider pose, in scenario order', () => {
    const drawn = createScenarioObjects(tinyScenario, geometries);
    expect(drawn.objects).toHaveLength(tinyScenario.objects.length);
    tinyScenario.objects.forEach((object, i) => {
      const node = drawn.objects[i];
      const shapes = objectShapes(object, geometries[0] as (typeof geometries)[number]);
      if (!node) throw new Error(`no node for object ${i}`);
      const meshes = node instanceof Group ? node.children : [node];
      // Guard rails are drawn by ./guardRail.ts (a beam on posts): their node here is empty.
      if (object.kind === 'guardRail') {
        expect(meshes).toHaveLength(0);
        return;
      }
      expect(meshes, object.kind).toHaveLength(shapes.length);
      meshes.forEach((mesh, k) => {
        const shape = shapes[k];
        if (!shape) throw new Error('missing shape');
        expect(mesh.position.x).toBeCloseTo(shape.position.x, 9);
        expect(mesh.position.y).toBeCloseTo(shape.position.y, 9);
        expect(mesh.position.z).toBeCloseTo(shape.position.z, 9);
        expect(mesh.quaternion.w).toBeCloseTo(shape.rotation.w, 9);
      });
    });
    drawn.dispose();
  });

  it('paints visible markers only', () => {
    const drawn = createScenarioObjects(tinyScenario, geometries);
    const lines = drawn.group.children.filter((c) => c.name.startsWith('marker-'));
    expect(lines.map((l) => l.name)).toEqual(
      tinyScenario.markers.filter((m) => m.visible).map((m) => `marker-${m.id}`),
    );
    drawn.dispose();
  });

  it('hides a knocked-away cone until restored, and never a stopped car or a rail', () => {
    const drawn = createScenarioObjects(tinyScenario, geometries);
    const kinds = tinyScenario.objects.map((o) => o.kind);
    kinds.forEach((_, i) => drawn.knockAway(i));
    drawn.objects.forEach((node, i) => expect(node.visible).toBe(kinds[i] !== 'cone'));
    drawn.knockAway(99);
    drawn.restore();
    for (const node of drawn.objects) expect(node.visible).toBe(true);
    drawn.dispose();
  });

  it('builds every cone and line of the training area', () => {
    const scenario = trainingAreaScenario();
    const drawn = createScenarioObjects(scenario, scenario.roads.map(buildRoadGeometry));
    expect(drawn.objects.every((o) => o instanceof Mesh)).toBe(true);
    expect(drawn.group.children.length).toBe(
      scenario.objects.length + scenario.markers.filter((m) => m.visible).length,
    );
    drawn.dispose();
  });
});

describe('markerLineGeometry', () => {
  it('spans the marker offsets, its depth along the road, just above the surface, facing up', () => {
    const geometry = buildRoadGeometry(tinyScenario.roads[0] as Road);
    const marker = tinyScenario.markers[0] as Marker;
    const line = markerLineGeometry(marker, geometry);
    const position = line.getAttribute('position');
    const sample = sampleRoad(geometry, marker.station);
    const right = roadSurfacePoint(sample, marker.offsetMin);
    const left = roadSurfacePoint(sample, marker.offsetMax);
    // The middle of the two right corners is the right end of the line at its station.
    const mid = (a: number, b: number) =>
      new Vector3(
        (position.getX(a) + position.getX(b)) / 2,
        (position.getY(a) + position.getY(b)) / 2,
        (position.getZ(a) + position.getZ(b)) / 2,
      );
    expect(mid(0, 2).distanceTo(new Vector3(right.x, right.y + 0.02, right.z))).toBeLessThan(1e-3);
    expect(mid(1, 3).distanceTo(new Vector3(left.x, left.y + 0.02, left.z))).toBeLessThan(1e-3);
    const along = new Vector3(
      position.getX(2) - position.getX(0),
      0,
      position.getZ(2) - position.getZ(0),
    ).length();
    expect(along).toBeCloseTo(MARKER_LINE_DEPTH, 3);
    const normal = line.getAttribute('normal');
    for (let i = 0; i < normal.count; i++) expect(normal.getY(i)).toBeGreaterThan(0.99);
    line.dispose();
  });
});

describe('cone geometry (#108)', () => {
  it('stands a cone on a thin base plate inside its collider height, its v from the plate up', () => {
    const g = coneGeometry(0.15, 0.35);
    g.computeBoundingBox();
    const box = g.boundingBox;
    if (!box) throw new Error('no bounding box');
    expect(box.min.y).toBeCloseTo(-0.35, 6);
    expect(box.max.y).toBeCloseTo(0.35, 6);
    const uv = g.getAttribute('uv');
    let minV = Infinity;
    let maxV = -Infinity;
    for (let i = 0; i < uv.count; i++) {
      minV = Math.min(minV, uv.getY(i));
      maxV = Math.max(maxV, uv.getY(i));
    }
    expect(minV).toBeLessThan(CONE_V0);
    expect(maxV).toBeCloseTo(1, 6);
    g.dispose();
  });
});
