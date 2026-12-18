import { MeshLambertMaterial, MeshStandardMaterial } from 'three';
import { describe, expect, it } from 'vitest';
import { SURFACE_IDS } from '../../physics/types';
import { PLOWED_SNOW, SNOW_COLOUR } from './terrain';
import {
  DASH_LENGTH,
  MARKING_PERIOD,
  PAINT_FLOOR,
  ROAD_ROUGHNESS,
  ROAD_TEXTURE_HEIGHT,
  ROAD_TEXTURE_WIDTH,
  buildRoadDetailNormalData,
  buildRoadTextureData,
  paintVisibility,
  roadMaterial,
  roadMaterials,
} from './road';

/** The texture column whose centre is nearest `across` m (+ left) on a 7 m road. */
function column(across: number, roadWidth = 7): number {
  return Math.floor(((across + roadWidth / 2) / roadWidth) * ROAD_TEXTURE_WIDTH);
}

/** sRGB byte to linear 0..1. */
function linear(byte: number): number {
  const c = byte / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

/** Linear luminance of the texel at column i, row j. */
function luminance(data: Uint8Array, i: number, j: number): number {
  const p = 4 * (j * ROAD_TEXTURE_WIDTH + i);
  return (
    0.2126 * linear(data[p] as number) +
    0.7152 * linear(data[p + 1] as number) +
    0.0722 * linear(data[p + 2] as number)
  );
}

function roughnessOf(surface: 'packedSnow' | 'dryAsphalt'): Uint8Array {
  const { roughness } = buildRoadTextureData(surface);
  if (!roughness) throw new Error('roughness expected');
  return roughness;
}

/** Mean of one channel over the texture columns whose centre lies in [from, to] m across. */
function columnMean(data: Uint8Array, from: number, to: number, roadWidth = 7): number {
  let sum = 0;
  let n = 0;
  for (let i = 0; i < ROAD_TEXTURE_WIDTH; i++) {
    const across = ((i + 0.5) / ROAD_TEXTURE_WIDTH) * roadWidth - roadWidth / 2;
    if (across < from || across > to) continue;
    for (let j = 0; j < ROAD_TEXTURE_HEIGHT; j++) {
      sum += data[4 * (j * ROAD_TEXTURE_WIDTH + i) + 1] as number;
      n++;
    }
  }
  return sum / n / 255;
}

describe('road materials', () => {
  it('generates the same bytes for the same surface, every time', () => {
    for (const surface of SURFACE_IDS) {
      const a = buildRoadTextureData(surface);
      const b = buildRoadTextureData(surface);
      expect(b.albedo).toEqual(a.albedo);
      expect(b.roughness).toEqual(a.roughness);
      // The basic tier skips the roughness bytes and gets the same colour.
      const basic = buildRoadTextureData(surface, 7, false);
      expect(basic.roughness).toBeNull();
      expect(basic.albedo).toEqual(a.albedo);
      expect(buildRoadDetailNormalData(surface)).toEqual(buildRoadDetailNormalData(surface));
    }
  });

  it('polishes the wheel tracks of packed snow: glossier than the snow between them', () => {
    const roughness = roughnessOf('packedSnow');
    // Right lane centre at -1.75 m: tracks at -2.65 m and -0.85 m, the ridge between at -1.75 m.
    const track = columnMean(roughness, -0.95, -0.75);
    const ridge = columnMean(roughness, -1.85, -1.65);
    expect(track).toBeLessThan(ridge - 0.2);
    expect(track).toBeGreaterThan(ROAD_ROUGHNESS.wheelTrack - 0.1);
  });

  it('keeps the wheel paths of dry asphalt as rough as its middle: only a faint sheen at the edge', () => {
    const roughness = roughnessOf('dryAsphalt');
    const middle = columnMean(roughness, -1.5, -1.0);
    // Outer wheel paths: 2.65 m either side of the centre line, 0.38 m wide.
    const rightPath = columnMean(roughness, -2.85, -2.45);
    const leftPath = columnMean(roughness, 2.45, 2.85);
    expect(Math.abs(rightPath - middle)).toBeLessThan(0.03);
    expect(Math.abs(leftPath - middle)).toBeLessThan(0.03);
    // The sheen 0.45 to 0.55 m inside the edge: a little glossier, never a wet streak.
    const sheen = columnMean(roughness, 2.95, 3.05);
    expect(sheen).toBeLessThan(middle - 0.05);
    expect(sheen).toBeGreaterThan(middle - 0.25);
    expect(middle).toBeGreaterThan(0.75);
  });

  it('keeps the markings on packed snow partly covered but readable as lane cues (R9)', () => {
    const { albedo } = buildRoadTextureData('packedSnow');
    const centre = column(0);
    const edges = [column(3.2), column(-3.2)];
    let dashRows = 0;
    let centreShows = 0;
    let edgeShows = 0;
    const centreRedness: number[] = [];
    for (let j = 0; j < ROAD_TEXTURE_HEIGHT; j++) {
      const along = ((j + 0.5) / ROAD_TEXTURE_HEIGHT) * MARKING_PERIOD;
      if (along % (MARKING_PERIOD / 2) < DASH_LENGTH) {
        dashRows++;
        const p = 4 * (j * ROAD_TEXTURE_WIDTH + centre);
        // Yellow shows as red well above blue; snow is bluish grey.
        const redness = (albedo[p] as number) - (albedo[p + 2] as number);
        centreRedness.push(redness);
        if (redness > 30) centreShows++;
      }
      for (const edge of edges) {
        // The white line against the road 0.16 m (3 texels) inside it.
        const inside = edge + (edge < centre ? 3 : -3);
        if (luminance(albedo, edge, j) > luminance(albedo, inside, j) * 1.08) edgeShows++;
      }
    }
    // Before #108 the centre line showed on 67 of 170 dash rows and the edge lines on 85 of
    // 1024 rows; the markings must stay at least that visible.
    expect(centreShows / dashRows).toBeGreaterThan(0.9);
    expect(edgeShows / (2 * ROAD_TEXTURE_HEIGHT)).toBeGreaterThan(0.6);
    // Partly covered, not freshly painted: the strength varies along the line.
    const sorted = [...centreRedness].sort((a, b) => a - b);
    const p10 = sorted[Math.floor(0.1 * sorted.length)] as number;
    const p90 = sorted[Math.floor(0.9 * sorted.length)] as number;
    expect(p90 - p10).toBeGreaterThan(40);
    for (const blotch of [-1, -0.5, 0, 0.5, 1]) {
      expect(paintVisibility(blotch)).toBeGreaterThanOrEqual(PAINT_FLOOR);
      expect(paintVisibility(blotch)).toBeLessThan(0.95);
    }
  });

  it('draws packed snow a step greyer than the plowed snowbank beside it, so the edges read', () => {
    const { albedo } = buildRoadTextureData('packedSnow');
    // Between the wheel tracks of the right lane, away from the paint.
    let road = 0;
    for (let j = 0; j < ROAD_TEXTURE_HEIGHT; j++) road += luminance(albedo, column(-1.75), j);
    road /= ROAD_TEXTURE_HEIGHT;
    const snow = [(SNOW_COLOUR >> 16) & 255, (SNOW_COLOUR >> 8) & 255, SNOW_COLOUR & 255];
    const bank =
      0.2126 * linear(snow[0] as number) * PLOWED_SNOW[0] +
      0.7152 * linear(snow[1] as number) * PLOWED_SNOW[1] +
      0.0722 * linear(snow[2] as number) * PLOWED_SNOW[2];
    expect(road).toBeLessThan(bank * 0.9);
    // Still snow, not asphalt.
    expect(road).toBeGreaterThan(bank * 0.6);
  });

  it('uses Lambert with the colour texture on the basic tier, PBR with maps on the physical tier', () => {
    for (const surface of SURFACE_IDS) {
      const basic = roadMaterial(surface, 'basic');
      expect(basic).toBeInstanceOf(MeshLambertMaterial);
      expect((basic as MeshLambertMaterial).map).not.toBeNull();
      const physical = roadMaterial(surface, 'physical') as MeshStandardMaterial;
      expect(physical).toBeInstanceOf(MeshStandardMaterial);
      expect(physical.roughnessMap).not.toBeNull();
      expect(physical.normalMap?.channel).toBe(1);
      expect(physical.map).toBe((basic as MeshLambertMaterial).map);
      expect(physical.vertexColors).toBe(true);
      // Shared: the same object for every road mesh and every call.
      expect(roadMaterial(surface, 'physical')).toBe(physical);
    }
    expect(roadMaterials('physical').map((m) => m.name)).toEqual(
      SURFACE_IDS.map((s) => `road-${s}-physical`),
    );
  });
});
