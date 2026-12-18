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
 * Guard rails are drawn by ./guardRail.ts as a beam on posts (their node here is an empty group,
 * kept so the nodes stay in scenario order); drawing their collider boxes here as well hid the beam
 * and the posts inside a grey wall and cost a draw call per 2 m piece.
 *
 * Look (owner-review R31): orange highway cones with two white collars on a black base plate, a
 * grey stopped car, a white line. Materials: ./materials/objects.ts (one module per object type).
 */

import {
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  ConeGeometry,
  Group,
  Mesh,
  type Object3D,
} from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { roadSurfacePoint, sampleRoad, type RoadGeometry } from '../scenarios/geometry';
import type { Marker, Scenario } from '../scenarios/types';
import { objectShapes, type ObjectShape } from '../worker/world/objects';
import { CONE_V0, objectMaterials } from './materials/objects';
import { disposeTiered, useTieredMaterial, type TieredMaterial } from './materials/tier';

export { OBJECT_COLOURS } from './materials/objects';

/** Depth of a painted line along the road, m (a typical stop line is 0.3 to 0.6 m). */
export const MARKER_LINE_DEPTH = 0.4;
/** Height of a painted line above the road surface, m: enough to stay in front of it. */
const MARKER_LINE_LIFT = 0.02;
/** Segments around a cone. */
const CONE_SEGMENTS = 16;
/** Thickness of a cone's square base plate, m, and how far it reaches past the cone's foot. */
const CONE_BASE = { thickness: 0.03, overhang: 1.15 } as const;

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

/**
 * A traffic cone of the collider's radius and height, centred like the collider: the cone's
 * surface (open at its foot) on a thin square base plate, in one geometry whose texture v runs
 * from the plate (below `CONE_V0`) up the cone to its tip (1), for the colour map of
 * ./materials/objects.ts.
 */
export function coneGeometry(radius: number, halfHeight: number): BufferGeometry {
  const cone = new ConeGeometry(radius, 2 * halfHeight, CONE_SEGMENTS, 1, true);
  const uv = cone.getAttribute('uv') as BufferAttribute;
  for (let i = 0; i < uv.count; i++) uv.setY(i, CONE_V0 + (1 - CONE_V0) * uv.getY(i));
  const side = 2 * radius * CONE_BASE.overhang;
  const base = new BoxGeometry(side, CONE_BASE.thickness, side);
  base.translate(0, -halfHeight + CONE_BASE.thickness / 2, 0);
  const baseUv = base.getAttribute('uv') as BufferAttribute;
  for (let i = 0; i < baseUv.count; i++) baseUv.setXY(i, 0.5, CONE_V0 / 3);
  const merged = mergeGeometries([cone, base], false);
  cone.dispose();
  base.dispose();
  if (!merged) throw new Error('cone parts could not be merged');
  return merged;
}

function shapeMesh(shape: ObjectShape, material: TieredMaterial, geometry: BufferGeometry): Mesh {
  const mesh = useTieredMaterial(new Mesh(geometry), material);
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
  const materials = objectMaterials();
  const disposables: { dispose(): void }[] = [
    { dispose: () => disposeTiered(...Object.values(materials)) },
  ];
  // Cones of one size share one geometry.
  const coneGeometries = new Map<string, BufferGeometry>();
  const geometryOf = (shape: ObjectShape): BufferGeometry => {
    if (shape.kind === 'cone') {
      const key = `${shape.radius}:${shape.halfHeight}`;
      let g = coneGeometries.get(key);
      if (!g) {
        g = coneGeometry(shape.radius, shape.halfHeight);
        coneGeometries.set(key, g);
        disposables.push(g);
      }
      return g;
    }
    const box = new BoxGeometry(
      2 * shape.halfExtents.x,
      2 * shape.halfExtents.y,
      2 * shape.halfExtents.z,
    );
    disposables.push(box);
    return box;
  };
  const objects: Object3D[] = scenario.objects.map((object, index) => {
    const geometry = byRoad.get(object.road);
    if (!geometry) throw new Error(`object on unknown road "${object.road}"`);
    let node: Object3D;
    if (object.kind === 'guardRail') {
      // Drawn by ./guardRail.ts.
      node = new Group();
    } else {
      const shapes = objectShapes(object, geometry);
      const material = materials[object.kind];
      if (shapes.length === 1) {
        const shape = shapes[0] as ObjectShape;
        node = shapeMesh(shape, material, geometryOf(shape));
      } else {
        node = new Group();
        for (const shape of shapes) node.add(shapeMesh(shape, material, geometryOf(shape)));
      }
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
    const line = useTieredMaterial(new Mesh(lineGeometry), materials.line);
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
