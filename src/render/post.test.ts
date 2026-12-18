import { describe, expect, it } from 'vitest';
import { BLOOM, usesPostProcessing } from './post';
import { QUALITY_PRESET_IDS, renderSettingsFor } from './quality';

describe('post-processing', () => {
  it('draws through the post-processing chain at high only', () => {
    const uses = QUALITY_PRESET_IDS.map((id) => usesPostProcessing(renderSettingsFor(id, 1)));
    expect(uses).toEqual([false, false, true]);
  });

  it('keeps the bloom subtle: only what is far brighter than white glows', () => {
    expect(BLOOM.threshold).toBeGreaterThan(2);
    expect(BLOOM.strength).toBeLessThan(1);
  });
});
