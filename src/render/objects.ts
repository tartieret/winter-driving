/**
 * Three.js meshes for a scenario's objects and visible markers (docs/spec.md, sections 6.1 and 9).
 *
 * Objects (cones, stopped cars, guard rails) are drawn at the poses and sizes of their colliders
 * (`objectShapes`, src/worker/world/objects.ts), so what the driver sees is what the car's body
 * meets. A cone the car hits leaves the world until the run is reset (owner-review R22): the caller
 * hides it on the worker's `collision` run event (`knockAway`) and shows every object again on a
 * new run (`restore`). Markers with `visible: true` are painted as a white line across the road
 * between their two offsets, just above the surface; invisible markers draw nothing.
 *
 * Look (owner-review R31): orange highway cones, a grey stopped car, galvanised rails, a white line.
 */

import {
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  ConeGeometry,
  Group,
  Mesh,
  MeshLambertMaterial,
  type Material,
  type Object3D,
} from 'three';
import { roadSurfacePoint, sampleRoad, type RoadGeometry } from '../scenarios/geometry';
import type { Marker, Scenario } from '../scenarios/types';
import { objectShapes, type ObjectShape } from '../worker/world/objects';

/** Colours of the objects and lines. */
export const OBJECT_COLOURS = {
  cone: 0xf26a1b,
  stoppedCar: 0x5b6670,
  guardRail: 0xb4bcc4,
  line: 0xf4f6f8,
} as const;

/** Depth of a painted line along the road, m (a typical stop line is 0.3 to 0.6 m). */
export const MARKER_LINE_DEPTH = 0.4;
/** Height of a painted line above the road surface, m: enough to stay in front of it. */
const MARKER_LINE_LIFT = 0.02;
/** Segments around a cone. */
const CONE_SEGMENTS = 12;

/** The meshes of a scenario's objects and markers. */
export interface ScenarioObjects {
  group: Group;
  /** One node per object, in `Scenario.objects` order (a guard rail's pieces under one group). */
  objects: Object3D[];
  /** Hides a cone the car knocked away (by its index in `Scenario.objects`); other objects stay. */
  knockAway(index: number): void;
  /** Shows every object again (a new run or a reset). */
  restore(): void;
  dispose(): void;
}

function shapeMesh(
  shape: ObjectShape,
  material: Material,
  disposables: { dispose(): void }[],
): Mesh {
  const geometry =
    shape.kind === 'cone'
      ? new ConeGeometry(shape.radius, 2 * shape.halfHeight, CONE_SEGMENTS)
      : new BoxGeometry(2 * shape.halfExtents.x, 2 * shape.halfExtents.y, 2 * shape.halfExtents.z);
  disposables.push(geometry);
  const mesh = new Mesh(geometry, material);
  mesh.position.set(shape.position.x, shape.position.y, shape.position.z);
  mesh.quaternion.set(shape.rotation.x, shape.rotation.y, shape.rotation.z, shape.rotation.w);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

/**
 * The quad of a painted line: from `offsetMin` to `offsetMax` across the road, `MARKER_LINE_DEPTH`
 * along it, centred on the marker's station, lifted just above the surface. Facing up.
 */
export function markerLineGeometry(
  marker: Readonly<Marker>,
  geometry: RoadGeometry,
): BufferGeometry {
  const half = MARKER_LINE_DEPTH / 2;
  const before = sampleRoad(geometry, Math.max(0, marker.station - half));
  const after = sampleRoad(geometry, Math.min(geometry.length, marker.station + half));
  // Right then left edge, before then after the station (offsets + left).
  const corners = [
    roadSurfacePoint(before, marker.offsetMin),
    roadSurfacePoint(before, marker.offsetMax),
    roadSurfacePoint(after, marker.offsetMin),
    roadSurfacePoint(after, marker.offsetMax),
  ];
  const positions = new Float32Array(12);
  corners.forEach((p, i) => {
    positions[3 * i] = p.x;
    positions[3 * i + 1] = p.y + MARKER_LINE_LIFT;
    positions[3 * i + 2] = p.z;
  });
  const lineGeometry = new BufferGeometry();
  lineGeometry.setAttribute('position', new BufferAttribute(positions, 3));
  // Counter-clockwise seen from above (forward is ahead, left is +offset): up-facing.
  lineGeometry.setIndex([0, 2, 1, 1, 2, 3]);
  lineGeometry.computeVertexNormals();
  return lineGeometry;
}

/** Builds the meshes of a scenario's objects and visible markers. The scenario must be validated. */
export function createScenarioObjects(
  scenario: Readonly<Scenario>,
  geometries: readonly RoadGeometry[],
): ScenarioObjects {
  const group = new Group();
  group.name = 'objects';
  const byRoad = new Map(geometries.map((g) => [g.road.id, g]));
  const materials = {
    cone: new MeshLambertMaterial({ color: OBJECT_COLOURS.cone }),
    stoppedCar: new MeshLambertMaterial({ color: OBJECT_COLOURS.stoppedCar }),
    guardRail: new MeshLambertMaterial({ color: OBJECT_COLOURS.guardRail }),
    line: new MeshLambertMaterial({ color: OBJECT_COLOURS.line }),
  };
  const disposables: { dispose(): void }[] = Object.values(materials);
  const objects: Object3D[] = scenario.objects.map((object, index) => {
    const geometry = byRoad.get(object.road);
    if (!geometry) throw new Error(`object on unknown road "${object.road}"`);
    const shapes = objectShapes(object, geometry);
    const material = materials[object.kind];
    let node: Object3D;
    if (shapes.length === 1) {
      node = shapeMesh(shapes[0] as ObjectShape, material, disposables);
    } else {
      node = new Group();
      for (const shape of shapes) node.add(shapeMesh(shape, material, disposables));
    }
    node.name = `object-${index}-${object.kind}`;
    group.add(node);
    return node;
  });
  scenario.markers.forEach((marker) => {
    if (!marker.visible) return;
    const geometry = byRoad.get(marker.road);
    if (!geometry) throw new Error(`marker on unknown road "${marker.road}"`);
    const lineGeometry = markerLineGeometry(marker, geometry);
    disposables.push(lineGeometry);
    const line = new Mesh(lineGeometry, materials.line);
    line.name = `marker-${marker.id}`;
    line.receiveShadow = true;
    group.add(line);
  });
  return {
    group,
    objects,
    knockAway(index) {
      const node = objects[index];
      if (node && scenario.objects[index]?.kind === 'cone') node.visible = false;
    },
    restore() {
      for (const node of objects) node.visible = true;
    },
    dispose() {
      for (const d of disposables) d.dispose();
    },
  };
}
