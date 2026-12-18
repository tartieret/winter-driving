import { describe, expect, it } from 'vitest';
import {
  FOG_START,
  QUALITY_PRESET_IDS,
  QUALITY_PRESETS,
  parseQualityPreset,
  renderSettingsFor,
} from './quality';

describe('quality presets', () => {
  it('defines low, medium and high with explicit fields for every rendering cost', () => {
    expect(QUALITY_PRESET_IDS).toEqual(['low', 'medium', 'high']);
    for (const id of QUALITY_PRESET_IDS) {
      expect(Object.keys(QUALITY_PRESETS[id]).sort()).toEqual(
        [
          'carDetail',
          'carSnow',
          'drawDistance',
          'materialTier',
          'maxPixelRatio',
          'shadowMapSize',
          'shadows',
          'treeDensity',
          'treeDetailDistance',
          'environmentLighting',
          'physicalMaterials',
          'shadowSoftness',
          'snowSparkle',
          'textureAnisotropy',
          'skyClouds',
          'distantMountains',
          'bloom',
          'postAntialias',
          'trackLength',
          'sprayParticles',
        ].sort(),
      );
    }
  });

  it('keeps low light and puts the main look at medium, the snow on the car at high (#108)', () => {
    const { low, medium, high } = QUALITY_PRESETS;
    expect([low.materialTier, low.carDetail, low.carSnow]).toEqual(['basic', 'low', false]);
    expect([medium.materialTier, medium.carDetail, medium.carSnow]).toEqual(['pbr', 'full', false]);
    expect([high.materialTier, high.carDetail, high.carSnow]).toEqual(['pbr', 'full', true]);
    for (const id of QUALITY_PRESET_IDS) {
      const s = renderSettingsFor(id, 1);
      expect([s.materialTier, s.carDetail, s.carSnow]).toEqual([
        QUALITY_PRESETS[id].materialTier,
        QUALITY_PRESETS[id].carDetail,
        QUALITY_PRESETS[id].carSnow,
      ]);
    }
  });

  it('draws the mountains on every preset, clouds from medium, post-processing at high only (#108)', () => {
    const { low, medium, high } = QUALITY_PRESETS;
    expect([low.distantMountains, medium.distantMountains, high.distantMountains]).toEqual([
      true,
      true,
      true,
    ]);
    expect([low.skyClouds, medium.skyClouds, high.skyClouds]).toEqual([false, true, true]);
    expect([low.bloom, medium.bloom, high.bloom]).toEqual([false, false, true]);
    expect([low.postAntialias, medium.postAntialias, high.postAntialias]).toEqual([
      'none',
      'none',
      'smaa',
    ]);
    for (const id of QUALITY_PRESET_IDS) {
      const s = renderSettingsFor(id, 1);
      const p = QUALITY_PRESETS[id];
      expect([s.skyClouds, s.distantMountains, s.bloom, s.postAntialias]).toEqual([
        p.skyClouds,
        p.distantMountains,
        p.bloom,
        p.postAntialias,
      ]);
    }
  });

  it('draws fewer trees at low only (#108)', () => {
    const { low, medium, high } = QUALITY_PRESETS;
    expect(low.treeDensity).toBeGreaterThan(0);
    expect(low.treeDensity).toBeLessThan(medium.treeDensity);
    expect([medium.treeDensity, high.treeDensity]).toEqual([1, 1]);
    for (const id of QUALITY_PRESET_IDS)
      expect(renderSettingsFor(id, 1).treeDensity).toBe(QUALITY_PRESETS[id].treeDensity);
  });

  it('draws the trees in full nearer at medium and further at high, impostors only at low', () => {
    const { low, medium, high } = QUALITY_PRESETS;
    expect(low.treeDetailDistance).toBe(0);
    expect(medium.treeDetailDistance).toBeGreaterThanOrEqual(60);
    expect(high.treeDetailDistance).toBeGreaterThan(medium.treeDetailDistance);
    // Within the draw distance, so the fog never hides the switch to impostors entirely.
    expect(high.treeDetailDistance).toBeLessThan(high.drawDistance);
    for (const id of QUALITY_PRESET_IDS)
      expect(renderSettingsFor(id, 1).treeDetailDistance).toBe(
        QUALITY_PRESETS[id].treeDetailDistance,
      );
  });

  it('keeps low light, gives medium the main look and high the extras (#108)', () => {
    const { low, medium, high } = QUALITY_PRESETS;
    expect(low.physicalMaterials).toBe(false);
    expect(low.environmentLighting).toBe(false);
    expect(low.snowSparkle).toBe(false);
    expect(medium.physicalMaterials).toBe(true);
    expect(medium.environmentLighting).toBe(true);
    expect(medium.snowSparkle).toBe(false);
    expect(high.snowSparkle).toBe(true);
    expect(low.textureAnisotropy).toBeLessThanOrEqual(medium.textureAnisotropy);
    expect(medium.textureAnisotropy).toBeLessThanOrEqual(high.textureAnisotropy);
    expect(medium.shadowSoftness).toBeLessThanOrEqual(high.shadowSoftness);
    for (const id of QUALITY_PRESET_IDS) {
      const s = renderSettingsFor(id, 1);
      // Sparkle lives in the physically based snow maps: never without them.
      expect(s.snowSparkle && !s.physicalMaterials).toBe(false);
      expect(s.environmentLighting).toBe(QUALITY_PRESETS[id].environmentLighting);
    }
  });

  it('leaves tracks at every preset, longer at high, and throws snow spray from medium (#108)', () => {
    const { low, medium, high } = QUALITY_PRESETS;
    expect(low.trackLength).toBeGreaterThan(0);
    expect(low.trackLength).toBeLessThan(medium.trackLength);
    expect(medium.trackLength).toBeLessThan(high.trackLength);
    expect(low.sprayParticles).toBe(0);
    expect(medium.sprayParticles).toBeGreaterThan(0);
    expect(medium.sprayParticles).toBeLessThan(high.sprayParticles);
    for (const id of QUALITY_PRESET_IDS) {
      const s = renderSettingsFor(id, 1);
      expect([s.trackLength, s.sprayParticles]).toEqual([
        QUALITY_PRESETS[id].trackLength,
        QUALITY_PRESETS[id].sprayParticles,
      ]);
    }
  });

  it('never lowers a setting from low to medium to high', () => {
    const { low, medium, high } = QUALITY_PRESETS;
    expect(low.shadows).toBe(false);
    expect(medium.shadows).toBe(true);
    expect(high.shadows).toBe(true);
    expect(low.drawDistance).toBeLessThan(medium.drawDistance);
    expect(medium.drawDistance).toBeLessThan(high.drawDistance);
    expect(low.maxPixelRatio).toBeLessThanOrEqual(medium.maxPixelRatio);
    expect(medium.maxPixelRatio).toBeLessThanOrEqual(high.maxPixelRatio);
    expect(medium.shadowMapSize).toBeLessThanOrEqual(high.shadowMapSize);
  });

  it('caps the device pixel ratio without upscaling', () => {
    expect(renderSettingsFor('low', 2).pixelRatio).toBe(1);
    expect(renderSettingsFor('medium', 3).pixelRatio).toBe(1.5);
    expect(renderSettingsFor('high', 3).pixelRatio).toBe(2);
    expect(renderSettingsFor('high', 1).pixelRatio).toBe(1);
    expect(renderSettingsFor('high', Number.NaN).pixelRatio).toBe(1);
  });

  it('ends the fog and the camera far plane at the draw distance', () => {
    for (const id of QUALITY_PRESET_IDS) {
      const s = renderSettingsFor(id, 1);
      expect(s.fogFar).toBe(QUALITY_PRESETS[id].drawDistance);
      expect(s.cameraFar).toBe(QUALITY_PRESETS[id].drawDistance);
      expect(s.fogNear).toBeLessThan(s.fogFar);
    }
  });

  it('starts the fog at the same distance on every preset', () => {
    for (const id of QUALITY_PRESET_IDS) {
      expect(renderSettingsFor(id, 1).fogNear).toBe(FOG_START);
    }
  });

  it('shows the contact shadow exactly when the sun casts no shadows', () => {
    for (const id of QUALITY_PRESET_IDS) {
      const s = renderSettingsFor(id, 1);
      expect(s.contactShadow).toBe(!s.shadows);
    }
    expect(renderSettingsFor('low', 1).contactShadow).toBe(true);
  });

  it('parses preset names and rejects others', () => {
    expect(parseQualityPreset('high')).toBe('high');
    expect(parseQualityPreset('ultra')).toBeUndefined();
    expect(parseQualityPreset(null)).toBeUndefined();
  });
});
