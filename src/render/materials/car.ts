/**
 * The car's materials (spec 9: one module per object type; #108). Each part has a light material
 * for the low preset and a physically based one for medium and high (./tier.ts): car paint with a
 * clear coat, tinted glass, black trim, emissive lamps, tyres with a generated tread normal map and
 * metallic rims. They look right with or without an environment map: the metallic parts keep
 * enough diffuse colour to read under the sun and sky lights alone, and pick up reflections when
 * the scene has an environment.
 *
 * The paint and the rims multiply their colour by per-vertex colours (black arch liners and
 * valances on the body, the dark brake disc behind the spokes), so each is one draw call.
 *
 * Colours are look and feel (docs/owner-review.md).
 */

import {
  Color,
  DoubleSide,
  MeshLambertMaterial,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  type DataTexture,
} from 'three';
import { cachedTexture, dataTexture, treadNormalMap, type TreadBand } from './proceduralMaps';
import { disposeTiered, type TieredMaterial } from './tier';

/** Paint and material colours, sRGB. */
export const SEDAN_COLOURS = {
  /**
   * A dark metallic red, one of the colours the hatchback the car is drawn after was commonly
   * sold in (owner-review R57).
   */
  body: 0x7c161d,
  glass: 0x1d262d,
  trim: 0x18191b,
  tire: 0x1e1e1f,
  rim: 0xc4c9ce,
  headlight: 0xfff4d6,
  taillight: 0xd21f1f,
  snow: 0xf4f7fa,
} as const;

/** The paint's clear coat strength and roughness, and environment reflection strength (medium and high). */
export const PAINT_LOOK = {
  clearcoat: 0.6,
  clearcoatRoughness: 0.1,
  envMapIntensity: 0.35,
} as const;

/** Tail lamp glow, as emissive intensity: lit (running lights) and with the brake fully on. */
export const TAILLIGHT_GLOW = { running: 0.35, braking: 2.2 } as const;
/**
 * The high-mounted stop lamp: its lens colour when unlit (dark red, like a real one under its
 * spoiler) and its glow with the brake on (dark, emissive 0, with the brake off).
 */
export const STOPLIGHT_LENS = 0x3a0d10;
/** Head lamp glow (daytime running lights), emissive intensity. */
export const HEADLIGHT_GLOW = 0.6;

/** The car's tiered materials, one per part. */
export interface CarMaterials {
  paint: TieredMaterial;
  glass: TieredMaterial;
  trim: TieredMaterial;
  headlight: TieredMaterial;
  taillight: TieredMaterial;
  stoplight: TieredMaterial;
  tire: TieredMaterial;
  rim: TieredMaterial;
  snow: TieredMaterial;
  /** The cabin seen from the driver's seat (../sedanInterior.ts): colours are per vertex. */
  interior: TieredMaterial;
}

/** The tread normal map for a tyre whose tread spans `band` of its lathe profile (cached). */
function treadTexture(band: TreadBand): DataTexture {
  const key = `tread:${band.v0.toFixed(4)}:${band.v1.toFixed(4)}`;
  return cachedTexture(key, () => dataTexture(treadNormalMap(band, 7), 'data'));
}

/** Builds the car's materials. `tread` is where the tread sits on the tyre's profile. */
export function createCarMaterials(tread: TreadBand): CarMaterials {
  const lamp = (colour: number, glow: number, lens = colour): TieredMaterial => ({
    basic: new MeshStandardMaterial({
      color: lens,
      emissive: new Color(colour),
      emissiveIntensity: glow,
      roughness: 0.3,
    }),
    pbr: new MeshPhysicalMaterial({
      color: lens,
      emissive: new Color(colour),
      emissiveIntensity: glow,
      roughness: 0.15,
      clearcoat: 1,
      clearcoatRoughness: 0.05,
    }),
  });
  return {
    paint: {
      basic: new MeshStandardMaterial({
        color: SEDAN_COLOURS.body,
        roughness: 0.45,
        metalness: 0.05,
        vertexColors: true,
      }),
      pbr: new MeshPhysicalMaterial({
        color: SEDAN_COLOURS.body,
        roughness: 0.42,
        metalness: 0.05,
        // A thinner clear coat and a dimmed sky reflection: at the driver's grazing view of the
        // hood a full coat and full reflection read as a pale glare, not red paint.
        clearcoat: PAINT_LOOK.clearcoat,
        clearcoatRoughness: PAINT_LOOK.clearcoatRoughness,
        envMapIntensity: PAINT_LOOK.envMapIntensity,
        vertexColors: true,
      }),
    },
    glass: {
      basic: new MeshStandardMaterial({ color: SEDAN_COLOURS.glass, roughness: 0.2 }),
      // Tinted glass that mirrors the sky: a smooth, partly metallic surface over a dark tint, so
      // the environment map's sky shows on the windscreen and the hatch glass.
      pbr: new MeshStandardMaterial({
        color: SEDAN_COLOURS.glass,
        roughness: 0.03,
        metalness: 0.4,
        envMapIntensity: 1.8,
      }),
    },
    trim: {
      basic: new MeshLambertMaterial({ color: SEDAN_COLOURS.trim }),
      pbr: new MeshStandardMaterial({ color: SEDAN_COLOURS.trim, roughness: 0.6 }),
    },
    headlight: lamp(SEDAN_COLOURS.headlight, HEADLIGHT_GLOW),
    taillight: lamp(SEDAN_COLOURS.taillight, TAILLIGHT_GLOW.running),
    stoplight: lamp(SEDAN_COLOURS.taillight, 0, STOPLIGHT_LENS),
    tire: {
      basic: new MeshLambertMaterial({ color: SEDAN_COLOURS.tire }),
      pbr: new MeshStandardMaterial({
        color: SEDAN_COLOURS.tire,
        roughness: 0.92,
        normalMap: treadTexture(tread),
        envMapIntensity: 0.4,
      }),
    },
    rim: {
      basic: new MeshStandardMaterial({
        color: SEDAN_COLOURS.rim,
        roughness: 0.4,
        metalness: 0.3,
        vertexColors: true,
      }),
      pbr: new MeshStandardMaterial({
        color: SEDAN_COLOURS.rim,
        roughness: 0.28,
        metalness: 0.65,
        envMapIntensity: 1.2,
        vertexColors: true,
      }),
    },
    snow: {
      basic: new MeshLambertMaterial({ color: SEDAN_COLOURS.snow }),
      pbr: new MeshStandardMaterial({ color: SEDAN_COLOURS.snow, roughness: 0.85 }),
    },
    // Matte (Lambert) at every tier: a physically based dashboard seen at the driver's grazing
    // angle picks up the low sun as a pale sheen across the bottom of the view.
    interior: {
      basic: new MeshLambertMaterial({ vertexColors: true, side: DoubleSide }),
      pbr: new MeshLambertMaterial({ vertexColors: true, side: DoubleSide }),
    },
  };
}

/**
 * Sets the tail lamps' and the high-mounted stop lamp's glow from the brake pedal, 0..1 (read from the vehicle state's driver
 * input; the model never writes it).
 */
export function setBrakeGlow(materials: CarMaterials, brake: number): void {
  const b = Math.min(Math.max(Number.isFinite(brake) ? brake : 0, 0), 1);
  // Real brake lamps switch on with the pedal switch: full glow from a light press.
  const on = Math.min(b / 0.1, 1);
  const glow = TAILLIGHT_GLOW.running + (TAILLIGHT_GLOW.braking - TAILLIGHT_GLOW.running) * on;
  for (const m of [materials.taillight.basic, materials.taillight.pbr]) {
    (m as MeshStandardMaterial).emissiveIntensity = glow;
  }
  // The high-mounted stop lamp has no running light: dark until the brake is pressed.
  for (const m of [materials.stoplight.basic, materials.stoplight.pbr]) {
    (m as MeshStandardMaterial).emissiveIntensity = TAILLIGHT_GLOW.braking * on;
  }
}

/** Frees the car's materials (the cached tread map is shared and kept). */
export function disposeCarMaterials(materials: CarMaterials): void {
  disposeTiered(...Object.values(materials));
}
