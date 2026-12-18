import { Fog } from 'three';
import { describe, expect, it } from 'vitest';
import { renderSettingsFor } from './quality';
import { applySceneSettings, createWinterScene, focusSunOn } from './scene';

describe('winter scene', () => {
  it('has fog, a hemisphere light, a sun and a ground plane at y = 0', () => {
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

  it('keeps the sun direction when it follows the car', () => {
    const winter = createWinterScene();
    const before = winter.sun.position.clone().sub(winter.sun.target.position);
    focusSunOn(winter, { x: 100, y: 5, z: -300 });
    const after = winter.sun.position.clone().sub(winter.sun.target.position);
    expect(after.toArray()).toEqual(before.toArray());
    expect(winter.sun.target.position.toArray()).toEqual([100, 5, -300]);
  });
});
