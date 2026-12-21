/**
 * Three.js meshes for a scenario's roads and terrain (docs/spec.md, sections 6.1 and 9), built from
 * the plain arrays of src/scenarios/geometry.ts and src/scenarios/terrain.ts. The positions and
 * triangles are those arrays, unchanged, so what the driver sees is what the collider holds.
 *
 * Look: the materials come from src/render/materials/ (one module per object type: road surfaces
 * by surface type, terrain), with textures generated in code (W19, no image file). The meshes
 * carry what those materials read: the road's surface per triangle (material groups in
 * SURFACE_IDS order), UVs across and along the road, world x and z in metres for the detail maps,
 * and vertex colours for the shaded corners (./shade.ts) and the snowfield's variation.
 *
 * Scenery beyond the road and terrain: shaded corners (vertex colours, ./shade.ts), guard rails
 * (./guardRail.ts) and bridges (./bridge.ts), each with its own materials in its own module.
 */
import { BufferAttribute, BufferGeometry, Group, Mesh } from 'three';
import { SURFACE_IDS } from '../physics/types';
import {
  buildRoadGeometry,
  buildRoadSurfaceMesh,
  type RoadGeometry,
  type RoadMeshOptions,
  type RoadSurfaceMesh,
} from '../scenarios/geometry';
import { buildTerrainMesh, type TerrainMesh } from '../scenarios/terrain';
import type { Scenario } from '../scenarios/types';
import { createBridges } from './bridge';
import { createGuardRails } from './guardRail';
import { MARKING_PERIOD, roadMaterials, type GroundMaterialTier } from './materials/road';
import { terrainColours, terrainMaterial } from './materials/terrain';
import { setTextureAnisotropy } from './materials/textures';
import { createScenarioObjects, type ScenarioObjects } from './objects';
import type { RenderSettings } from './quality';
import { shadeColours } from './shade';

/** World x and z of each vertex, m, as a 2-component attribute (world-space detail maps). */
function worldXZ(positions: Float32Array): Float32Array {
  const count = positions.length / 3;
  const xz = new Float32Array(2 * count);
  for (let v = 0; v < count; v++) {
    xz[2 * v] = positions[3 * v] as number;
    xz[2 * v + 1] = positions[3 * v + 2] as number;
  }
  return xz;
}

/** The ground's look settings, from a quality preset (./quality.ts). */
export type GroundLook = Pick<
  RenderSettings,
  'physicalMaterials' | 'snowSparkle' | 'textureAnisotropy'
>;

/** The look a world gets until `applySettings` (the medium preset's). */
const DEFAULT_LOOK: GroundLook = {
  physicalMaterials: true,
  snowSparkle: false,
  textureAnisotropy: 8,
};

/**
 * A BufferGeometry over a road surface mesh: positions as given, UVs from the lateral position and
 * the station, triangles grouped by surface (group i uses material i, in SURFACE_IDS order).
 */
export function roadSurfaceGeometry(mesh: RoadSurfaceMesh): BufferGeometry {
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(mesh.positions, 3));
  const vertexCount = mesh.positions.length / 3;
  const uv = new Float32Array(2 * vertexCount);
  for (let v = 0; v < vertexCount; v++) {
    uv[2 * v] = ((mesh.lateral[v] as number) + 1) / 2;
    uv[2 * v + 1] = (mesh.stations[v] as number) / MARKING_PERIOD;
  }
  geometry.setAttribute('uv', new BufferAttribute(uv, 2));
  geometry.setAttribute('uv1', new BufferAttribute(worldXZ(mesh.positions), 2));
  const triangleCount = mesh.triangleSurfaces.length;
  const sorted = new Uint32Array(mesh.indices.length);
  let written = 0;
  for (let s = 0; s < SURFACE_IDS.length; s++) {
    const start = written;
    for (let t = 0; t < triangleCount; t++) {
      if (mesh.triangleSurfaces[t] !== s) continue;
      sorted.set(mesh.indices.subarray(3 * t, 3 * t + 3), written);
      written += 3;
    }
    if (written > start) geometry.addGroup(start, written - start, s);
  }
  geometry.setIndex(new BufferAttribute(sorted, 1));
  geometry.computeVertexNormals();
  return geometry;
}

/**
 * A BufferGeometry over the terrain arrays, positions and triangles as given, with world x and z
 * in metres as its UVs (world-space maps, so their repeat never follows a road).
 */
export function terrainGeometry(mesh: TerrainMesh): BufferGeometry {
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(mesh.positions, 3));
  geometry.setAttribute('uv', new BufferAttribute(worldXZ(mesh.positions), 2));
  geometry.setIndex(new BufferAttribute(mesh.indices, 1));
  geometry.computeVertexNormals();
  return geometry;
}

/** The meshes of a scenario's world, and the arrays they were built from. */
export interface ScenarioWorld {
  group: Group;
  /** The road geometries the meshes were built on, in `Scenario.roads` order. */
  geometries: RoadGeometry[];
  roads: RoadSurfaceMesh[];
  terrain: TerrainMesh;
  /** The objects (cones, stopped cars, guard rails) and visible markers (./objects.ts). */
  objects: ScenarioObjects;
  /** Lowest terrain or road height, m. */
  minY: number;
  /** Switches the road and terrain materials to a quality preset's look. */
  applySettings(look: GroundLook): void;
  /** Frees the meshes' geometry; the shared materials and textures stay for the next world. */
  dispose(): void;
}

/**
 * Builds the road, terrain, object and marker meshes of a scenario, drawn with `look` (a quality
 * preset's; medium's when omitted). The scenario must be validated.
 */
export function createScenarioWorld(
  scenario: Scenario,
  options: RoadMeshOptions = {},
  look: GroundLook = DEFAULT_LOOK,
): ScenarioWorld {
  const group = new Group();
  group.name = 'scenario-world';
  const geometries = scenario.roads.map(buildRoadGeometry);
  const tier = (l: GroundLook): GroundMaterialTier => (l.physicalMaterials ? 'physical' : 'basic');
  setTextureAnisotropy(look.textureAnisotropy);
  // Vertex colours carry the shaded corners (white elsewhere), multiplied with the texture.
  const materials = roadMaterials(tier(look));
  const shaded = scenario.scenery.shaded;
  const roads = geometries.map((g) => buildRoadSurfaceMesh(g, scenario.surfacePatches, options));
  const disposables: { dispose(): void }[] = [];
  const roadMeshes: Mesh[] = [];
  let minY = Infinity;
  roads.forEach((mesh, i) => {
    const geometry = roadSurfaceGeometry(mesh);
    const roadId = scenario.roads[i]?.id ?? '';
    geometry.setAttribute(
      'color',
      new BufferAttribute(
        shadeColours(shaded, mesh.stations, () => roadId),
        3,
      ),
    );
    disposables.push(geometry);
    const road = new Mesh(geometry, materials);
    road.name = `road-${scenario.roads[i]?.id ?? i}`;
    road.receiveShadow = true;
    roadMeshes.push(road);
    group.add(road);
    for (let k = 1; k < mesh.positions.length; k += 3)
      minY = Math.min(minY, mesh.positions[k] as number);
  });
  const terrain = buildTerrainMesh(geometries, scenario.terrain, scenario.surfacePatches, options);
  const terrainGeo = terrainGeometry(terrain);
  const roadIds = scenario.roads.map((road) => road.id);
  const terrainShade = shadeColours(
    shaded,
    terrain.stations,
    (v) => roadIds[terrain.roadIndices[v] as number] ?? '',
  );
  terrainGeo.setAttribute('color', new BufferAttribute(terrainColours(terrain, terrainShade), 3));
  disposables.push(terrainGeo);
  const terrainMesh = new Mesh(
    terrainGeo,
    terrainMaterial(tier(look), look.physicalMaterials && look.snowSparkle),
  );
  terrainMesh.name = 'terrain';
  terrainMesh.receiveShadow = true;
  group.add(terrainMesh);
  for (let k = 1; k < terrain.positions.length; k += 3)
    minY = Math.min(minY, terrain.positions[k] as number);
  const rails = createGuardRails(scenario, geometries);
  const bridges = createBridges(scenario, geometries);
  group.add(rails.group, bridges.group);
  disposables.push(rails, bridges);
  const objects = createScenarioObjects(scenario, geometries);
  disposables.push(objects);
  group.add(objects.group);
  return {
    group,
    geometries,
    roads,
    terrain,
    objects,
    minY,
    applySettings(next) {
      setTextureAnisotropy(next.textureAnisotropy);
      const roadLook = roadMaterials(tier(next));
      for (const road of roadMeshes) road.material = roadLook;
      terrainMesh.material = terrainMaterial(
        tier(next),
        next.physicalMaterials && next.snowSparkle,
      );
    },
    dispose() {
      for (const d of disposables) d.dispose();
    },
  };
}
