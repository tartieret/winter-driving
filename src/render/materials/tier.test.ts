import { Group, Mesh, MeshLambertMaterial, MeshStandardMaterial } from 'three';
import { describe, expect, it } from 'vitest';
import { applyMaterialTier, DEFAULT_MATERIAL_TIER, useTieredMaterial } from './tier';

describe('material tiers', () => {
  it('start at the default tier and swap every tiered mesh under a root', () => {
    const tiered = { basic: new MeshLambertMaterial(), pbr: new MeshStandardMaterial() };
    const root = new Group();
    const a = useTieredMaterial(new Mesh(), tiered);
    const plain = new Mesh(undefined, new MeshLambertMaterial());
    const child = new Group();
    const b = useTieredMaterial(new Mesh(), tiered, 'basic');
    child.add(b);
    root.add(a, plain, child);
    expect(a.material).toBe(tiered[DEFAULT_MATERIAL_TIER]);
    expect(b.material).toBe(tiered.basic);
    applyMaterialTier(root, 'basic');
    expect(a.material).toBe(tiered.basic);
    applyMaterialTier(root, 'pbr');
    expect(a.material).toBe(tiered.pbr);
    expect(b.material).toBe(tiered.pbr);
    // A mesh without tiers keeps its material.
    expect(plain.material).toBeInstanceOf(MeshLambertMaterial);
  });
});
