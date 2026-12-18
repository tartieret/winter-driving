/**
 * Three.js meshes for a scenario's roads and terrain (docs/spec.md, sections 6.1 and 9), built from
 * the plain arrays of src/scenarios/geometry.ts and src/scenarios/terrain.ts. The positions and
 * triangles are those arrays, unchanged, so what the driver sees is what the collider holds.
 *
 * Look (docs/owner-review.md): the road texture is generated in code, no image file. Two lanes
 * with a dashed yellow centre line and solid white edge lines (the usual BC two-lane highway
 * marking). On packed snow the markings show only in patches through the snow, with darker wheel
 * tracks in each lane; on dry asphalt the surface is dark grey with clear markings and a little
 * snow along the edges. The terrain is low-poly snow, flat shaded.
 *
 * Scenery beyond the road and terrain: shaded corners (vertex colours, ./shade.ts), guard rails
 * (./guardRail.ts) and bridges (./bridge.ts), each with its own materials in its own module.
 */
import {
  BufferAttribute,
  BufferGeometry,
  DataTexture,
  Group,
  LinearMipmapLinearFilter,
  LinearFilter,
  Mesh,
  MeshLambertMaterial,
  RepeatWrapping,
  ClampToEdgeWrapping,
  RGBAFormat,
  SRGBColorSpace,
  UnsignedByteType,
  type Material,
} from 'three';
import { SURFACE_IDS, type SurfaceId } from '../physics/types';
import {
  buildRoadGeometry,
  buildRoadSurfaceMesh,
  type RoadMeshOptions,
  type RoadSurfaceMesh,
} from '../scenarios/geometry';
import { buildTerrainMesh, valueNoise, type TerrainMesh } from '../scenarios/terrain';
import type { Scenario } from '../scenarios/types';
import { createBridges } from './bridge';
import { createGuardRails } from './guardRail';
import { createScenarioObjects, type ScenarioObjects } from './objects';
import { SCENE_COLOURS } from './scene';
import { shadeColours } from './shade';

/**
 * Length of road one texture repeat covers, m: two 3 m dashes with 6 m gaps. A broken yellow
 * centre line on a rural two-lane highway is 3 m painted, 6 m gap in the Alberta Highway Pavement
 * Marking Guide (2003) and the Ontario Traffic Manual Book 11; the 3 m / 9 m pattern applies to
 * white lane lines between lanes of the same direction on rural roads (Ontario), not to the
 * centre line. The BC MoTI manual could not be read here; see owner review R9.
 */
export const MARKING_PERIOD = 18;
/** Dash length and the gap after it, m. */
export const DASH_LENGTH = 3;
/** Painted line width, m. */
export const LINE_WIDTH = 0.12;

/** Texture size: across the road (u) and along one period (v), px; powers of two for mipmaps. */
const TEXTURE_WIDTH = 128;
const TEXTURE_HEIGHT = 512;

/** Road colours, sRGB 0..255 (look and feel: docs/owner-review.md). */
export const ROAD_COLOURS = {
  asphalt: [62, 64, 68],
  packedSnow: [214, 220, 226],
  wheelTrack: [176, 182, 189],
  white: [236, 236, 230],
  yellow: [222, 176, 40],
} as const;

type Rgb = readonly [number, number, number];

function mix(a: Rgb, b: Rgb, t: number): [number, number, number] {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

/** Coverage of a painted line of width `width` centred at `centre`, both in metres across. */
function lineCoverage(x: number, centre: number, width: number, pixel: number): number {
  const d = Math.abs(x - centre) - width / 2;
  return Math.min(Math.max(0.5 - d / pixel, 0), 1);
}

/**
 * The texture of one road surface for a reference 7 m two-lane road: u runs from the right edge
 * (0) to the left edge (1), v along one `MARKING_PERIOD`. Plain bytes, so it builds without a DOM.
 */
export function buildRoadTextureData(surface: SurfaceId, roadWidth = 7): Uint8Array {
  const data = new Uint8Array(4 * TEXTURE_WIDTH * TEXTURE_HEIGHT);
  const snowy = surface === 'packedSnow';
  const base: Rgb = snowy ? ROAD_COLOURS.packedSnow : ROAD_COLOURS.asphalt;
  const pixelAcross = roadWidth / TEXTURE_WIDTH;
  const half = roadWidth / 2;
  const lane = half;
  for (let j = 0; j < TEXTURE_HEIGHT; j++) {
    const along = ((j + 0.5) / TEXTURE_HEIGHT) * MARKING_PERIOD;
    for (let i = 0; i < TEXTURE_WIDTH; i++) {
      const across = ((i + 0.5) / TEXTURE_WIDTH) * roadWidth - half; // m, + left
      // Noise is sampled on circles along v so every pattern tiles over the period.
      const angle = (2 * Math.PI * along) / MARKING_PERIOD;
      const ringPx = TEXTURE_HEIGHT / (2 * Math.PI);
      const grain =
        valueNoise(7, i + ringPx * Math.cos(angle), ringPx * Math.sin(angle), 2.5) *
        (snowy ? 0.025 : 0.06);
      let colour: [number, number, number] = [
        base[0] * (1 + grain),
        base[1] * (1 + grain),
        base[2] * (1 + grain),
      ];
      // Snow cover over the paint: high values of `blotch` mean thin cover.
      const cx = 40 * Math.cos(angle);
      const cz = 40 * Math.sin(angle);
      const blotch =
        valueNoise(23, cx + across * 2.5, cz, 2.2) * 0.6 +
        valueNoise(29, cx, cz + across * 4, 0.9) * 0.4;
      if (snowy) {
        // Wheel tracks: two per lane, 1.8 m apart, packed darker.
        for (const laneCentre of [lane / 2, -lane / 2]) {
          for (const track of [laneCentre - 0.9, laneCentre + 0.9]) {
            const t = Math.max(0, 1 - Math.abs(across - track) / 0.35);
            colour = mix(colour, ROAD_COLOURS.wheelTrack, t * t * (0.55 + 0.25 * blotch));
          }
        }
      } else {
        // Dry road: a little drifted snow within 0.4 m of each edge.
        const edgeDistance = half - Math.abs(across);
        const drift = Math.max(0, 1 - edgeDistance / 0.4) * (0.6 + 0.4 * blotch);
        colour = mix(colour, ROAD_COLOURS.packedSnow, Math.min(drift, 1));
      }
      // Paint: edge lines 0.3 m inside each edge, a dashed centre line.
      const edgeLines =
        lineCoverage(across, half - 0.3, LINE_WIDTH, pixelAcross) +
        lineCoverage(across, -(half - 0.3), LINE_WIDTH, pixelAcross);
      const dash = along % (MARKING_PERIOD / 2) < DASH_LENGTH ? 1 : 0;
      const centreLine = dash * lineCoverage(across, 0, LINE_WIDTH, pixelAcross);
      // On snow the paint shows through only where the cover is thin.
      const visible = snowy ? Math.min(Math.max((blotch - 0.05) * 2.2, 0), 0.75) : 0.95;
      colour = mix(colour, ROAD_COLOURS.white, Math.min(edgeLines, 1) * visible);
      colour = mix(colour, ROAD_COLOURS.yellow, centreLine * visible);
      const k = 4 * (j * TEXTURE_WIDTH + i);
      data[k] = Math.round(Math.min(Math.max(colour[0], 0), 255));
      data[k + 1] = Math.round(Math.min(Math.max(colour[1], 0), 255));
      data[k + 2] = Math.round(Math.min(Math.max(colour[2], 0), 255));
      data[k + 3] = 255;
    }
  }
  return data;
}

function roadTexture(surface: SurfaceId): DataTexture {
  const texture = new DataTexture(
    buildRoadTextureData(surface),
    TEXTURE_WIDTH,
    TEXTURE_HEIGHT,
    RGBAFormat,
    UnsignedByteType,
  );
  texture.colorSpace = SRGBColorSpace;
  texture.wrapS = ClampToEdgeWrapping;
  texture.wrapT = RepeatWrapping;
  texture.magFilter = LinearFilter;
  texture.minFilter = LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.anisotropy = 4;
  texture.needsUpdate = true;
  return texture;
}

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

/** A BufferGeometry over the terrain arrays, positions and triangles as given. */
export function terrainGeometry(mesh: TerrainMesh): BufferGeometry {
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(mesh.positions, 3));
  geometry.setIndex(new BufferAttribute(mesh.indices, 1));
  geometry.computeVertexNormals();
  return geometry;
}

/** The meshes of a scenario's world, and the arrays they were built from. */
export interface ScenarioWorld {
  group: Group;
  roads: RoadSurfaceMesh[];
  terrain: TerrainMesh;
  /** The objects (cones, stopped cars, guard rails) and visible markers (./objects.ts). */
  objects: ScenarioObjects;
  /** Lowest terrain or road height, m. */
  minY: number;
  dispose(): void;
}

/**
 * Builds the road, terrain, object and marker meshes of a scenario. The scenario must be validated.
 */
export function createScenarioWorld(
  scenario: Scenario,
  options: RoadMeshOptions = {},
): ScenarioWorld {
  const group = new Group();
  group.name = 'scenario-world';
  const geometries = scenario.roads.map(buildRoadGeometry);
  // Vertex colours carry the shaded corners (white elsewhere), multiplied with the texture.
  const materials: Material[] = SURFACE_IDS.map(
    (surface) => new MeshLambertMaterial({ map: roadTexture(surface), vertexColors: true }),
  );
  const shaded = scenario.scenery.shaded;
  const roads = geometries.map((g) => buildRoadSurfaceMesh(g, scenario.surfacePatches, options));
  const disposables: { dispose(): void }[] = [...materials];
  for (const material of materials) {
    const map = (material as MeshLambertMaterial).map;
    if (map) disposables.push(map);
  }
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
    group.add(road);
    for (let k = 1; k < mesh.positions.length; k += 3)
      minY = Math.min(minY, mesh.positions[k] as number);
  });
  const terrain = buildTerrainMesh(geometries, scenario.terrain, scenario.surfacePatches, options);
  const terrainGeo = terrainGeometry(terrain);
  const roadIds = scenario.roads.map((road) => road.id);
  terrainGeo.setAttribute(
    'color',
    new BufferAttribute(
      shadeColours(
        shaded,
        terrain.stations,
        (v) => roadIds[terrain.roadIndices[v] as number] ?? '',
      ),
      3,
    ),
  );
  const terrainMaterial = new MeshLambertMaterial({
    color: SCENE_COLOURS.snow,
    flatShading: true,
    vertexColors: true,
  });
  disposables.push(terrainGeo, terrainMaterial);
  const terrainMesh = new Mesh(terrainGeo, terrainMaterial);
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
    roads,
    terrain,
    objects,
    minY,
    dispose() {
      for (const d of disposables) d.dispose();
    },
  };
}
