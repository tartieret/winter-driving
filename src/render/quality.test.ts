import { describe, expect, it } from 'vitest';
import {
  FOG_START,
  QUALITY_PRESET_IDS,
  QUALITY_PRESETS,
  parseQualityPreset,
  renderSettingsFor,
} from './quality';

describe('quality presets', () => {
  it('defines low, medium and high with explicit fields only', () => {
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

  it('draws fewer trees at low only (#108)', () => {
    const { low, medium, high } = QUALITY_PRESETS;
    expect(low.treeDensity).toBeGreaterThan(0);
    expect(low.treeDensity).toBeLessThan(medium.treeDensity);
    expect([medium.treeDensity, high.treeDensity]).toEqual([1, 1]);
    for (const id of QUALITY_PRESET_IDS)
      expect(renderSettingsFor(id, 1).treeDensity).toBe(QUALITY_PRESETS[id].treeDensity);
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
