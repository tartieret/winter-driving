import { Mesh } from 'three';
import { describe, expect, it } from 'vitest';
import { tinyScenario } from '../scenarios/examples/tiny';
import { buildRoadGeometry, buildRoadSurfaceMesh } from '../scenarios/geometry';
import { buildRoadTextureData, createScenarioWorld, roadSurfaceGeometry } from './roadMesh';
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
    expect(names).toEqual(['road-main', 'terrain', 'objects']);
    for (const child of world.group.children.slice(0, 2)) expect(child).toBeInstanceOf(Mesh);
    expect(world.objects.objects).toHaveLength(tinyScenario.objects.length);
    expect(Number.isFinite(world.minY)).toBe(true);
    world.dispose();
  });

  it('generates deterministic textures with markings on dry asphalt', () => {
    const dry = buildRoadTextureData('dryAsphalt');
    expect(buildRoadTextureData('dryAsphalt')).toEqual(dry);
    const snow = buildRoadTextureData('packedSnow');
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
