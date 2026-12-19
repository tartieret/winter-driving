import type { ShaderMaterial } from 'three';
import { Fog, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { renderSettingsFor } from './quality';
import {
  LIGHT_INTENSITY,
  SHADOW_HALF_EXTENT,
  SUN_DIRECTION,
  applySceneSettings,
  createWinterScene,
  focusSunOn,
  snapToShadowTexels,
} from './scene';

describe('winter scene', () => {
  it('has fog, a sky, a hemisphere light, a sun and a ground plane at y = 0', () => {
    const winter = createWinterScene();
    expect(winter.scene.fog).toBeInstanceOf(Fog);
    expect(winter.scene.children).toContain(winter.hemisphere);
    expect(winter.scene.children).toContain(winter.sun);
    expect(winter.scene.children).toContain(winter.ground);
    winter.ground.geometry.computeBoundingBox();
    const box = winter.ground.geometry.boundingBox;
    if (!box) throw new Error('no bounding box');
    expect(box.min.y).toBeCloseTo(0, 9);
    expect(box.max.y).toBeCloseTo(0, 9);
    expect(winter.ground.receiveShadow).toBe(true);
  });

  it('applies a preset to the fog, the far plane and the sun shadows only', () => {
    const winter = createWinterScene();
    const fovBefore = winter.camera.fov;
    for (const id of ['low', 'high', 'medium'] as const) {
      const s = renderSettingsFor(id, 1);
      applySceneSettings(winter, s);
      const fog = winter.scene.fog as Fog;
      expect(fog.near).toBe(s.fogNear);
      expect(fog.far).toBe(s.fogFar);
      expect(winter.camera.far).toBe(s.cameraFar);
      expect(winter.sun.castShadow).toBe(s.shadows);
      expect(winter.sun.shadow.mapSize.x).toBe(s.shadowMapSize);
    }
    expect(winter.camera.fov).toBe(fovBefore);
  });

  it('keeps the sun direction when it follows the car, on the shadow map texel grid', () => {
    const winter = createWinterScene();
    const before = winter.sun.position.clone().sub(winter.sun.target.position);
    focusSunOn(winter, { x: 100, y: 5, z: -300 });
    const after = winter.sun.position.clone().sub(winter.sun.target.position);
    for (let i = 0; i < 3; i++)
      expect(after.getComponent(i)).toBeCloseTo(before.getComponent(i), 9);
    // The target moves less than one texel from the car, across the sun's view only.
    const texel = (2 * SHADOW_HALF_EXTENT) / winter.sun.shadow.mapSize.x;
    const offset = winter.sun.target.position.clone().sub(new Vector3(100, 5, -300));
    expect(offset.length()).toBeLessThan(texel);
    expect(Math.abs(offset.dot(new Vector3().copy(SUN_DIRECTION)))).toBeLessThan(1e-9);
  });

  it('snaps the shadow centre so it moves in whole texels as the car moves', () => {
    const texel = 0.05;
    const a = snapToShadowTexels({ x: 10.01, y: 0, z: 3 }, texel);
    const b = snapToShadowTexels({ x: 10.02, y: 0, z: 3 }, texel);
    const c = snapToShadowTexels({ x: 11.5, y: 0, z: 3 }, texel);
    // A small move keeps the same grid point (along the sun's direction it follows exactly).
    const along = new Vector3().copy(SUN_DIRECTION);
    const across = (p: Vector3) => p.clone().addScaledVector(along, -p.dot(along));
    expect(across(a).distanceTo(across(b))).toBeLessThan(1e-9);
    expect(across(a).distanceTo(across(c))).toBeGreaterThan(texel / 2);
  });

  it('applies the clouds and the distant mountains of a preset', () => {
    const winter = createWinterScene();
    expect(winter.scene.children).toContain(winter.mountains);
    const clouds = (): unknown =>
      (winter.sky.mesh.material as ShaderMaterial).uniforms['clouds']?.value;
    for (const id of ['low', 'medium', 'high'] as const) {
      const s = renderSettingsFor(id, 1);
      applySceneSettings(winter, s);
      expect(clouds()).toBe(s.skyClouds ? 1 : 0);
      expect(winter.mountains.visible).toBe(s.distantMountains);
    }
  });

  it('draws a sky dome whose horizon is the fog colour, and points the sun low', () => {
    const winter = createWinterScene();
    expect(winter.scene.children).toContain(winter.sky.mesh);
    expect((winter.scene.fog as Fog).color.getHex()).toBe(winter.sky.horizon.getHex());
    const elevationDeg = (Math.asin(SUN_DIRECTION.y) * 180) / Math.PI;
    expect(elevationDeg).toBeGreaterThan(10);
    expect(elevationDeg).toBeLessThan(30);
    const towards = winter.sun.position.clone().sub(winter.sun.target.position).normalize();
    expect(towards.y).toBeCloseTo(SUN_DIRECTION.y, 9);
  });

  it('applies the softness of the shadows and leaves the environment off without a renderer', () => {
    const winter = createWinterScene();
    for (const id of ['low', 'medium', 'high'] as const) {
      const s = renderSettingsFor(id, 1);
      applySceneSettings(winter, s);
      expect(winter.sun.shadow.radius).toBe(s.shadowSoftness);
      expect(winter.scene.environment).toBeNull();
      expect(winter.hemisphere.intensity).toBe(LIGHT_INTENSITY.hemisphere);
    }
  });
});
