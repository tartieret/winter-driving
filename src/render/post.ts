/**
 * Drawing a frame (#108): straight to the screen, or, when the preset asks for post-processing
 * (`bloom`, `postAntialias`: high only), through an effect composer from three's examples:
 *
 * 1. the scene into an off-screen buffer with high dynamic range and 4x multisampling (the same
 *    edge smoothing the canvas gives when drawn directly),
 * 2. a subtle bloom: only what is far brighter than white (the sun's disc, the brightest glints)
 *    spreads a soft glow; sunlit snow stays under the threshold,
 * 3. the tone curve and sRGB output (the renderer's own settings, ./scene.ts),
 * 4. SMAA, which also smooths the shimmer of thin lines and glints inside surfaces.
 *
 * The clouds' drift (./sky.ts) follows the page's clock here: looks only, nothing the physics
 * reads. The renderer's draw statistics (`renderer.info`) cover the whole frame, every pass.
 */
import { HalfFloatType, Vector2, WebGLRenderTarget, type WebGLRenderer } from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { SMAAPass } from 'three/examples/jsm/postprocessing/SMAAPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import type { RenderSettings } from './quality';
import { setFogForOutput, type WinterScene } from './scene';

/**
 * Bloom (look and feel: docs/owner-review.md): its strength, its spread (0..1) and the linear
 * luminance above which a pixel glows (sunlit snow peaks near 2 and the sun's reflection on a
 * polished track near 5, the snow's brightest glints near 15; the sun's disc is about 30).
 */
export const BLOOM = { strength: 0.35, radius: 0.15, threshold: 20 } as const;

/** Multisampling of the off-screen buffer (samples per pixel). */
const MSAA_SAMPLES = 4;

/** Whether a preset draws through the post-processing chain. */
export function usesPostProcessing(settings: Pick<RenderSettings, 'bloom' | 'postAntialias'>) {
  return settings.bloom || settings.postAntialias !== 'none';
}

/**
 * Frees a composer: every pass's own buffers, materials and textures (the bloom's blur targets,
 * SMAA's lookup textures), then the composer's two buffers and its copy pass. The composer's own
 * `dispose` frees only the latter.
 */
export function disposeComposer(composer: Pick<EffectComposer, 'passes' | 'dispose'>): void {
  for (const pass of composer.passes) pass.dispose();
  composer.dispose();
}

export class FrameRenderer {
  private composer: EffectComposer | null = null;
  /** The chain's shape: rebuilt only when it changes. */
  private chain = '';
  private readonly size = new Vector2();

  constructor(
    readonly renderer: WebGLRenderer,
    private readonly winter: WinterScene,
  ) {
    // Several passes make one frame: the statistics are reset once per frame, in `render`.
    renderer.info.autoReset = false;
  }

  /** Applies a preset's post-processing (after `applyRendererSettings`, which sets the pixel ratio). */
  apply(settings: RenderSettings): void {
    const chain = usesPostProcessing(settings) ? `${settings.bloom}:${settings.postAntialias}` : '';
    if (chain !== this.chain) {
      if (this.composer) disposeComposer(this.composer);
      this.composer = chain === '' ? null : this.buildComposer(settings);
      this.chain = chain;
    }
    setFogForOutput(this.winter, this.composer !== null, this.renderer.toneMappingExposure);
    this.resizeComposer();
  }

  /** Sizes the canvas's drawing buffer (CSS pixels, times the pixel ratio) and the chain's buffers. */
  setSize(width: number, height: number): void {
    this.renderer.setSize(width, height, false);
    this.resizeComposer();
  }

  /** Draws the scene through the camera, with the clouds where they have drifted to by now. */
  render(): void {
    this.renderer.info.reset();
    this.winter.sky.setTime(performance.now() / 1000);
    if (this.composer) this.composer.render();
    else this.renderer.render(this.winter.scene, this.winter.camera);
  }

  /** Frees the chain's buffers and programs. */
  dispose(): void {
    if (this.composer) disposeComposer(this.composer);
    this.composer = null;
    this.chain = '';
  }

  private buildComposer(settings: RenderSettings): EffectComposer {
    const { renderer, winter } = this;
    renderer.getSize(this.size);
    const ratio = renderer.getPixelRatio();
    const target = new WebGLRenderTarget(this.size.x * ratio, this.size.y * ratio, {
      type: HalfFloatType,
      samples: MSAA_SAMPLES,
    });
    target.texture.name = 'frame.scene';
    const composer = new EffectComposer(renderer, target);
    composer.addPass(new RenderPass(winter.scene, winter.camera));
    if (settings.bloom)
      composer.addPass(
        new UnrealBloomPass(this.size.clone(), BLOOM.strength, BLOOM.radius, BLOOM.threshold),
      );
    composer.addPass(new OutputPass());
    if (settings.postAntialias === 'smaa') composer.addPass(new SMAAPass());
    return composer;
  }

  private resizeComposer(): void {
    if (!this.composer) return;
    this.renderer.getSize(this.size);
    this.composer.setPixelRatio(this.renderer.getPixelRatio());
    this.composer.setSize(this.size.x, this.size.y);
  }
}
