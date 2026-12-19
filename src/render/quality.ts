/**
 * Quality presets (docs/spec.md, section 9): they change shadows, draw distance, pixel ratio and
 * how detailed the lighting, the ground, the sky, the distance, the car and the roadside objects are,
 * and the post-processing at high, never the physics,
 * the camera's field of view or where anything is drawn. Every cost of the look sits behind an
 * explicit field here (#108): low stays light, medium has the main look, high adds the extras.
 */

import type { MaterialTier } from './materials/tier';

export const QUALITY_PRESET_IDS = ['low', 'medium', 'high'] as const;
export type QualityPresetId = (typeof QUALITY_PRESET_IDS)[number];

/** The default preset: the frame-rate target is set at medium (spec, section 10). */
export const DEFAULT_QUALITY_PRESET: QualityPresetId = 'medium';

export interface QualityPreset {
  /** Whether the sun casts shadows. */
  shadows: boolean;
  /** Shadow map width and height, px. Ignored when `shadows` is false. */
  shadowMapSize: number;
  /** Distance at which the fog is opaque and the camera's far plane sits, m. */
  drawDistance: number;
  /** Upper bound on the renderer's pixel ratio (device pixels per CSS pixel). Dimensionless. */
  maxPixelRatio: number;
  /**
   * Materials of the car and the roadside objects (./materials/tier.ts): light ones without
   * generated maps, or physically based ones with them (car paint with a clear coat).
   */
  materialTier: MaterialTier;
  /** Mesh detail of the car: fewer segments on its curved parts and wheels when 'low'. */
  carDetail: 'low' | 'full';
  /** A little snow lying on the car's roof and at the base of the windscreen. */
  carSnow: boolean;
  /**
   * Share of the roadside conifers drawn, 0..1 (./trees.ts): an even thinning of the same forest,
   * so the trees drawn at low are a subset of those at medium.
   */
  treeDensity: number;
  /**
   * Distance up to which the conifers are drawn in full, with trunk and branch cards, m
   * (./trees.ts); beyond it they are flat impostors turned toward the camera. 0: impostors only.
   */
  treeDetailDistance: number;
  /** Softness of the shadow edges: the shadow filter's radius, shadow map texels. */
  shadowSoftness: number;
  /**
   * Physically based ground materials (roughness and normal maps, src/render/materials/); when
   * false, the road and terrain use cheap Lambert materials with the colour texture only.
   */
  physicalMaterials: boolean;
  /** Light from the sky's prefiltered environment map (src/render/sky.ts) on PBR materials. */
  environmentLighting: boolean;
  /** Finer snow maps with ice-crystal facets that glint in the sun. Needs physicalMaterials. */
  snowSparkle: boolean;
  /** Anisotropic filtering of the generated textures (samples); the GPU's maximum caps it. */
  textureAnisotropy: number;
  /** Soft, slowly drifting clouds in the sky (./sky.ts); a plain gradient sky when false. */
  skyClouds: boolean;
  /** Snow-capped mountain ranges around the horizon (./mountains.ts): one draw call. */
  distantMountains: boolean;
  /**
   * Post-processing (./post.ts): a soft glow (bloom) around what is far brighter than white, the
   * sun's disc and the brightest glints. Draws the scene into an off-screen buffer first.
   */
  bloom: boolean;
  /**
   * Anti-aliasing after the scene is drawn (./post.ts): 'smaa' also smooths the shimmer of thin
   * lines and glints inside surfaces, which the hardware's multisampling of edges does not.
   */
  postAntialias: 'none' | 'smaa';
  /**
   * Length of the tire tracks the car leaves in snow before they fade out, m (./tireTracks.ts). One draw call for all four wheels whatever the length.
   */
  trackLength: number;
  /** Most snow spray particles thrown by the wheels at once (./snowSpray.ts); 0 draws none. */
  sprayParticles: number;
}

export const QUALITY_PRESETS: Readonly<Record<QualityPresetId, Readonly<QualityPreset>>> = {
  low: {
    shadows: false,
    shadowMapSize: 512,
    drawDistance: 300,
    maxPixelRatio: 1,
    materialTier: 'basic',
    carDetail: 'low',
    carSnow: false,
    treeDensity: 0.4,
    treeDetailDistance: 0,
    shadowSoftness: 1,
    physicalMaterials: false,
    environmentLighting: false,
    snowSparkle: false,
    textureAnisotropy: 4,
    skyClouds: false,
    distantMountains: true,
    bloom: false,
    postAntialias: 'none',
    trackLength: 60,
    sprayParticles: 0,
  },
  medium: {
    shadows: true,
    shadowMapSize: 1024,
    drawDistance: 600,
    maxPixelRatio: 1.5,
    materialTier: 'pbr',
    carDetail: 'full',
    carSnow: false,
    treeDensity: 1,
    treeDetailDistance: 80,
    shadowSoftness: 2,
    physicalMaterials: true,
    environmentLighting: true,
    snowSparkle: false,
    textureAnisotropy: 8,
    skyClouds: true,
    distantMountains: true,
    bloom: false,
    postAntialias: 'none',
    trackLength: 150,
    sprayParticles: 240,
  },
  high: {
    shadows: true,
    shadowMapSize: 2048,
    drawDistance: 1200,
    maxPixelRatio: 2,
    materialTier: 'pbr',
    carDetail: 'full',
    carSnow: true,
    treeDensity: 1,
    treeDetailDistance: 160,
    shadowSoftness: 3,
    physicalMaterials: true,
    environmentLighting: true,
    snowSparkle: true,
    textureAnisotropy: 16,
    skyClouds: true,
    distantMountains: true,
    bloom: true,
    postAntialias: 'smaa',
    trackLength: 300,
    sprayParticles: 640,
  },
};

/**
 * Distance where the fog starts, m. The same for every preset, so the view up to it is identical
 * on low, medium and high; a preset only moves where the fog becomes opaque (the draw distance).
 */
export const FOG_START = 60;

/** The concrete renderer settings one preset gives on one display. */
export interface RenderSettings {
  shadows: boolean;
  /**
   * Whether the car shows a soft dark blob on the ground under it. On when the sun casts no
   * shadows (low), so the tires still read as touching the snow.
   */
  contactShadow: boolean;
  shadowMapSize: number;
  /** Fog start and end distances, m. */
  fogNear: number;
  fogFar: number;
  /** Camera far plane, m. */
  cameraFar: number;
  /** Pixel ratio passed to the renderer. Dimensionless. */
  pixelRatio: number;
  /** As in `QualityPreset`. */
  materialTier: MaterialTier;
  carDetail: 'low' | 'full';
  carSnow: boolean;
  treeDensity: number;
  treeDetailDistance: number;
  shadowSoftness: number;
  physicalMaterials: boolean;
  environmentLighting: boolean;
  snowSparkle: boolean;
  textureAnisotropy: number;
  skyClouds: boolean;
  distantMountains: boolean;
  bloom: boolean;
  postAntialias: 'none' | 'smaa';
  trackLength: number;
  sprayParticles: number;
}

/** Parses a preset name, for example from a URL or stored settings; unknown names give undefined. */
export function parseQualityPreset(name: string | null | undefined): QualityPresetId | undefined {
  return QUALITY_PRESET_IDS.find((id) => id === name);
}

/**
 * The renderer settings for a preset. `devicePixelRatio` is the display's (window.devicePixelRatio);
 * the preset only caps it, so a low-density display is never upscaled.
 */
export function renderSettingsFor(id: QualityPresetId, devicePixelRatio: number): RenderSettings {
  const preset = QUALITY_PRESETS[id];
  const deviceRatio =
    Number.isFinite(devicePixelRatio) && devicePixelRatio > 0 ? devicePixelRatio : 1;
  return {
    shadows: preset.shadows,
    contactShadow: !preset.shadows,
    shadowMapSize: preset.shadowMapSize,
    fogNear: FOG_START,
    fogFar: preset.drawDistance,
    cameraFar: preset.drawDistance,
    pixelRatio: Math.min(deviceRatio, preset.maxPixelRatio),
    materialTier: preset.materialTier,
    carDetail: preset.carDetail,
    carSnow: preset.carSnow,
    treeDensity: preset.treeDensity,
    treeDetailDistance: preset.treeDetailDistance,
    shadowSoftness: preset.shadowSoftness,
    physicalMaterials: preset.physicalMaterials,
    environmentLighting: preset.environmentLighting,
    snowSparkle: preset.physicalMaterials && preset.snowSparkle,
    textureAnisotropy: preset.textureAnisotropy,
    skyClouds: preset.skyClouds,
    distantMountains: preset.distantMountains,
    bloom: preset.bloom,
    postAntialias: preset.postAntialias,
    trackLength: preset.trackLength,
    sprayParticles: preset.sprayParticles,
  };
}
