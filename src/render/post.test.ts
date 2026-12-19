import { WebGLRenderTarget, type Color, type Fog, type WebGLRenderer } from 'three';
import type { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BLOOM, FrameRenderer, usesPostProcessing } from './post';
import { QUALITY_PRESET_IDS, renderSettingsFor } from './quality';
import { EXPOSURE, createWinterScene } from './scene';
import { acesFilmic } from './sky';

/** Just what the frame renderer asks of a WebGL renderer before it draws: no GPU in Vitest. */
function stubRenderer(): WebGLRenderer {
  return {
    info: { autoReset: true, reset: () => undefined },
    toneMappingExposure: EXPOSURE,
    getPixelRatio: () => 1,
    getSize: (target: { set(x: number, y: number): unknown }) => target.set(320, 200),
    setSize: () => undefined,
  } as unknown as WebGLRenderer;
}

/** Every pass and both buffers of the chain, each with its `dispose` watched. */
function watchChain(frame: FrameRenderer) {
  const composer = (frame as unknown as { composer: EffectComposer | null }).composer;
  if (!composer) throw new Error('no post-processing chain');
  const passes = composer.passes.map((pass) => vi.spyOn(pass, 'dispose'));
  const targets = [composer.renderTarget1, composer.renderTarget2].map((target) =>
    vi.spyOn(target, 'dispose'),
  );
  return { passes, targets, count: composer.passes.length };
}

/** SMAA builds its lookup textures from images; Node has no Image, and none is drawn here. */
class NoImage {
  src = '';
}

describe('post-processing', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('draws through the post-processing chain at high only', () => {
    const uses = QUALITY_PRESET_IDS.map((id) => usesPostProcessing(renderSettingsFor(id, 1)));
    expect(uses).toEqual([false, false, true]);
  });

  it('keeps the bloom subtle: only what is far brighter than white glows', () => {
    expect(BLOOM.threshold).toBeGreaterThan(2);
    expect(BLOOM.strength).toBeLessThan(1);
  });

  describe('frees the whole chain', () => {
    const build = () => {
      vi.stubGlobal('Image', NoImage);
      const frame = new FrameRenderer(stubRenderer(), createWinterScene());
      frame.apply(renderSettingsFor('high', 1));
      return frame;
    };

    it('when a preset change rebuilds it', () => {
      const frame = build();
      const chain = watchChain(frame);
      // Scene, bloom, output and SMAA.
      expect(chain.count).toBe(4);
      frame.apply(renderSettingsFor('medium', 1));
      for (const spy of [...chain.passes, ...chain.targets]) expect(spy).toHaveBeenCalledTimes(1);
    });

    it('when the frame renderer is disposed', () => {
      const frame = build();
      const chain = watchChain(frame);
      const anyTarget = vi.spyOn(WebGLRenderTarget.prototype, 'dispose');
      frame.dispose();
      for (const spy of [...chain.passes, ...chain.targets]) expect(spy).toHaveBeenCalledTimes(1);
      // The bloom's own blur buffers go too (they are not the composer's).
      expect(anyTarget.mock.calls.length).toBeGreaterThan(2);
      frame.dispose();
      for (const spy of chain.passes) expect(spy).toHaveBeenCalledTimes(1);
    });
  });

  it("gives the fog the sky's horizon colour as it shows on screen, on every path", () => {
    vi.stubGlobal('Image', NoImage);
    const winter = createWinterScene();
    const frame = new FrameRenderer(stubRenderer(), winter);
    const fog = () => (winter.scene.fog as Fog).color.getHex();
    const background = () => (winter.scene.background as Color).getHex();
    // Straight to the screen, three mixes the fog in after the tone curve, the sky before it.
    frame.apply(renderSettingsFor('medium', 1));
    const mapped = acesFilmic(winter.sky.horizon, EXPOSURE).getHex();
    expect(fog()).toBe(mapped);
    expect(background()).toBe(mapped);
    expect(mapped).not.toBe(winter.sky.horizon.getHex());
    // Through the post-processing buffer, the output pass maps the fog and the sky alike.
    frame.apply(renderSettingsFor('high', 1));
    expect(fog()).toBe(winter.sky.horizon.getHex());
    expect(background()).toBe(winter.sky.horizon.getHex());
    frame.dispose();
  });
});
