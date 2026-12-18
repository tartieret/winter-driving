import { Mesh, MeshLambertMaterial, MeshStandardMaterial, type Material } from 'three';
import { describe, expect, it } from 'vitest';
import { tinyScenario } from '../scenarios/examples/tiny';
import { buildRoadGeometry, buildRoadSurfaceMesh } from '../scenarios/geometry';
import { buildRoadTextureData } from './materials/road';
import { terrainColours } from './materials/terrain';
import { renderSettingsFor } from './quality';
import { createScenarioWorld, roadSurfaceGeometry } from './roadMesh';
import { SHADE_COLOUR } from './shade';
import type { Road } from '../scenarios/types';

describe('road and terrain meshes', () => {
  it('draws exactly the arrays the collider gets, triangles grouped by surface', () => {
    const mesh = buildRoadSurfaceMesh(
      buildRoadGeometry(tinyScenario.roads[0] as Road),
      tinyScenario.surfacePatches,
    );
    const geometry = roadSurfaceGeometry(mesh);
    expect(geometry.getAttribute('position').array).toBe(mesh.positions);
    const index = geometry.getIndex();
    if (!index) throw new Error('no index');
    expect(index.count).toBe(mesh.indices.length);
    // Same triangles, reordered by surface.
    const key = (a: ArrayLike<number>, t: number) => `${a[3 * t]},${a[3 * t + 1]},${a[3 * t + 2]}`;
    const original = new Set(
      Array.from({ length: mesh.indices.length / 3 }, (_, t) => key(mesh.indices, t)),
    );
    const drawn = new Set(Array.from({ length: index.count / 3 }, (_, t) => key(index.array, t)));
    expect(drawn).toEqual(original);
    expect(geometry.groups.map((g) => g.materialIndex)).toEqual([0, 1]);
    expect(geometry.groups.reduce((n, g) => n + g.count, 0)).toBe(index.count);
  });

  it('builds the tiny scenario world without a DOM', () => {
    const world = createScenarioWorld(tinyScenario);
    const names = world.group.children.map((c) => c.name);
    expect(names).toEqual(['road-main', 'terrain', 'guard-rails', 'bridges', 'objects']);
    for (const child of world.group.children.slice(0, 2)) expect(child).toBeInstanceOf(Mesh);
    expect(world.objects.objects).toHaveLength(tinyScenario.objects.length);
    expect(Number.isFinite(world.minY)).toBe(true);
    world.dispose();
  });

  it('shades the road and terrain along the shaded ranges only (visual only)', () => {
    const world = createScenarioWorld(tinyScenario);
    const road = world.group.getObjectByName('road-main') as Mesh;
    const colours = road.geometry.getAttribute('color');
    const mesh = world.roads[0];
    if (!mesh) throw new Error('no road');
    // Tiny: shaded from 130 m to 190 m, fading in over the 20 m before.
    for (let v = 0; v < mesh.stations.length; v++) {
      const station = mesh.stations[v] as number;
      const r = colours.getX(v);
      if (station >= 130) expect(r).toBeCloseTo(SHADE_COLOUR[0], 6);
      else if (station <= 110) expect(r).toBe(1);
    }
    const terrain = world.group.getObjectByName('terrain') as Mesh;
    const t = terrain.geometry.getAttribute('color');
    // The terrain's own colour (snowfield variation, plowed banks) without any shade.
    const unshaded = terrainColours(world.terrain, new Float32Array(3 * t.count).fill(1));
    let shadedCount = 0;
    for (let v = 0; v < t.count; v++)
      if (t.getX(v) < (unshaded[3 * v] as number) - 1e-6) shadedCount++;
    expect(shadedCount).toBeGreaterThan(0);
    expect(shadedCount).toBeLessThan(t.count);
    // Only the colour: the road's surface per triangle is untouched (packed snow past 40 m).
    expect(new Set(mesh.triangleSurfaces)).toEqual(new Set([0, 1]));
    world.dispose();
  });

  it('gives the meshes world-space UVs for the detail maps and switches look with the preset', () => {
    const world = createScenarioWorld(tinyScenario, {}, renderSettingsFor('low', 1));
    const road = world.group.getObjectByName('road-main') as Mesh;
    const terrain = world.group.getObjectByName('terrain') as Mesh;
    const roadMaterials = () => road.material as Material[];
    expect(roadMaterials().every((m) => m instanceof MeshLambertMaterial)).toBe(true);
    expect(terrain.material).toBeInstanceOf(MeshLambertMaterial);
    // uv1 on the road and uv on the terrain are world x and z, m.
    const position = road.geometry.getAttribute('position');
    const uv1 = road.geometry.getAttribute('uv1');
    expect(uv1.getX(5)).toBeCloseTo(position.getX(5), 4);
    expect(uv1.getY(5)).toBeCloseTo(position.getZ(5), 4);
    const terrainUv = terrain.geometry.getAttribute('uv');
    expect(terrainUv.getY(7)).toBeCloseTo(terrain.geometry.getAttribute('position').getZ(7), 4);
    world.applySettings(renderSettingsFor('medium', 1));
    expect(roadMaterials().every((m) => m instanceof MeshStandardMaterial)).toBe(true);
    expect(terrain.material).toBeInstanceOf(MeshStandardMaterial);
    const mediumTerrain = terrain.material;
    world.applySettings(renderSettingsFor('high', 1));
    expect(terrain.material).not.toBe(mediumTerrain);
    // The geometry the collider shares is untouched by the switch.
    expect(road.geometry.getAttribute('position').array).toBe(world.roads[0]?.positions);
    world.dispose();
  });

  it('generates deterministic textures with markings on dry asphalt', () => {
    const dry = buildRoadTextureData('dryAsphalt').albedo;
    expect(buildRoadTextureData('dryAsphalt').albedo).toEqual(dry);
    const snow = buildRoadTextureData('packedSnow').albedo;
    const brightness = (d: Uint8Array) => {
      let sum = 0;
      for (let i = 0; i < d.length; i += 4)
        sum += (d[i] as number) + (d[i + 1] as number) + (d[i + 2] as number);
      return sum / (d.length / 4) / 3;
    };
    expect(brightness(snow)).toBeGreaterThan(brightness(dry) + 80);
    // Yellow pixels (centre line) exist on both, fewer on snow (partly covered).
    const yellow = (d: Uint8Array) => {
      let n = 0;
      for (let i = 0; i < d.length; i += 4)
        if ((d[i] as number) > 150 && (d[i + 2] as number) < (d[i] as number) - 60) n++;
      return n;
    };
    expect(yellow(dry)).toBeGreaterThan(100);
    expect(yellow(snow)).toBeGreaterThan(0);
    expect(yellow(snow)).toBeLessThan(yellow(dry));
  });
});
