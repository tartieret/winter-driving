import type { BufferAttribute } from 'three';
import { describe, expect, it } from 'vitest';
import {
  CONTACT_PATCH_LENGTH_M,
  TRACK_SEGMENT_M,
  TireTracks,
  markStrength,
  markWidth,
  maxTrackStep,
  segmentsPerWheel,
  smearOf,
  type TrackSample,
} from './tireTracks';

const TIRE_WIDTH = 0.215;

function sample(x: number, z: number, extra: Partial<TrackSample> = {}): TrackSample {
  return {
    x,
    y: 0,
    z,
    upX: 0,
    upY: 1,
    upZ: 0,
    slipAngle: 0,
    slipRatio: 0,
    load: 3500,
    onSnow: true,
    ...extra,
  };
}

/** Quads with a non-zero alpha (laid segments) among all four wheels' rings. */
function laidSegments(tracks: TireTracks): number {
  const colour = tracks.mesh.geometry.getAttribute('color') as BufferAttribute;
  let n = 0;
  for (let v = 0; v < colour.count; v += 4) if (colour.getW(v) > 0) n++;
  return n;
}

/** Drives wheel 0 straight along -z from z = 0 for `metres`, in steps of `step` m. */
function drive(tracks: TireTracks, metres: number, step = 0.05, extra: Partial<TrackSample> = {}) {
  const steps = Math.round(metres / step);
  for (let k = 0; k <= steps; k++) tracks.add(0, sample(0, -k * step, extra), k * step);
  tracks.setHead(metres);
}

describe('tire tracks (#108)', () => {
  it('prints the tread width when rolling and widens and smears as the wheel slides', () => {
    expect(smearOf(0, 0)).toBe(0);
    expect(smearOf(0.05, 0.1)).toBe(0);
    expect(smearOf(0.5, 0)).toBe(1);
    expect(smearOf(0, -1)).toBe(1);
    expect(markWidth(TIRE_WIDTH, 0, 0)).toBeCloseTo(TIRE_WIDTH, 9);
    // Sliding at 30°: width and patch length projected across the motion, plus the plowed snow.
    const slide = markWidth(TIRE_WIDTH, Math.PI / 6, smearOf(Math.PI / 6, 0));
    expect(slide).toBeGreaterThan(TIRE_WIDTH * 1.3);
    // Fully sideways, the mark is the contact patch's length (plus the plowed snow).
    expect(markWidth(TIRE_WIDTH, Math.PI / 2, 0)).toBeCloseTo(CONTACT_PATCH_LENGTH_M, 9);
    expect(markStrength(3500, 1)).toBeGreaterThan(markStrength(3500, 0));
    expect(markStrength(1e6, 1)).toBeLessThanOrEqual(0.9);
  });

  it('lays one segment per segment length of travel, as wide as the tread', () => {
    const tracks = new TireTracks(TIRE_WIDTH, 60);
    drive(tracks, 10);
    // A segment whenever the wheel is a segment length on from the last point laid.
    expect(laidSegments(tracks)).toBeGreaterThanOrEqual(Math.floor(10 / (TRACK_SEGMENT_M + 0.05)));
    expect(laidSegments(tracks)).toBeLessThanOrEqual(Math.floor(10 / TRACK_SEGMENT_M));
    const position = tracks.mesh.geometry.getAttribute('position') as BufferAttribute;
    // First quad: start left and start right straddle x = 0 by half the tread width.
    expect(position.getX(0) - position.getX(1)).toBeCloseTo(-TIRE_WIDTH, 5);
    // Lifted a little above the contact point.
    expect(position.getY(0)).toBeGreaterThan(0);
    expect(position.getY(0)).toBeLessThan(0.05);
    // Faces up: both triangles' winding gives +y.
    const index = tracks.mesh.geometry.getIndex();
    if (!index) throw new Error('no index');
    for (let t = 0; t < 2; t++) {
      const [a, b, c] = [0, 1, 2].map((k) => index.getX(3 * t + k));
      const p = (i: number) => [position.getX(i), position.getY(i), position.getZ(i)] as const;
      const [pa, pb, pc] = [p(a as number), p(b as number), p(c as number)];
      const ux = pb[0] - pa[0];
      const uz = pb[2] - pa[2];
      const vx = pc[0] - pa[0];
      const vz = pc[2] - pa[2];
      expect(uz * vx - ux * vz).toBeGreaterThan(0);
    }
  });

  it('marks a sliding wheel wider and smeared (the tread print pulled to one streak)', () => {
    const rolling = new TireTracks(TIRE_WIDTH, 60);
    drive(rolling, 2);
    const sliding = new TireTracks(TIRE_WIDTH, 60);
    drive(sliding, 2, 0.05, { slipAngle: 0.5 });
    const width = (t: TireTracks) => {
      const p = t.mesh.geometry.getAttribute('position') as BufferAttribute;
      return Math.abs(p.getX(0) - p.getX(1));
    };
    expect(width(sliding)).toBeGreaterThan(1.3 * width(rolling));
    const u = (t: TireTracks) => (t.mesh.geometry.getAttribute('uv') as BufferAttribute).getX(0);
    expect(u(rolling)).toBe(0);
    expect(u(sliding)).toBeGreaterThan(0.4);
  });

  it('lays nothing off snow or in the air, and breaks the track at a jump', () => {
    const tracks = new TireTracks(TIRE_WIDTH, 60);
    drive(tracks, 5, 0.05, { onSnow: false });
    expect(laidSegments(tracks)).toBe(0);
    tracks.add(1, sample(0, 0), 0);
    tracks.add(1, sample(0, -50), 0, maxTrackStep(0.016));
    expect(laidSegments(tracks)).toBe(0);
    // A slow frame (half a second at 30 m/s) still joins the track.
    tracks.add(1, sample(0, -65), 0, maxTrackStep(0.5));
    expect(laidSegments(tracks)).toBe(1);
  });

  it('reuses its ring: never more segments than it holds, and clears to nothing', () => {
    const tracks = new TireTracks(TIRE_WIDTH, 20);
    expect(tracks.segmentsPerWheel).toBe(segmentsPerWheel(20));
    drive(tracks, 100);
    expect(laidSegments(tracks)).toBe(tracks.segmentsPerWheel);
    tracks.clear();
    expect(laidSegments(tracks)).toBe(0);
    const position = tracks.mesh.geometry.getAttribute('position') as BufferAttribute;
    expect(Array.from(position.array as Float32Array).every((x) => x === 0)).toBe(true);
  });

  it('keeps the vertices of a laid segment and only moves the fade uniform as the car goes on', () => {
    const tracks = new TireTracks(TIRE_WIDTH, 60);
    drive(tracks, 5);
    const before = Float32Array.from(
      (tracks.mesh.geometry.getAttribute('position') as BufferAttribute).array,
    );
    tracks.setHead(500);
    expect(tracks.uniforms.head.value).toBe(500);
    expect(
      Array.from((tracks.mesh.geometry.getAttribute('position') as BufferAttribute).array),
    ).toEqual(Array.from(before));
    const distance = tracks.mesh.geometry.getAttribute('trackDistance') as BufferAttribute;
    expect(distance.getX(0)).toBeLessThan(distance.getX(4 * 10));
  });

  it('holds enough segments for its length at every preset, in one draw call', () => {
    for (const length of [60, 150, 300]) {
      const tracks = new TireTracks(TIRE_WIDTH, length);
      expect(tracks.segmentsPerWheel * TRACK_SEGMENT_M).toBeGreaterThanOrEqual(length);
      expect(tracks.mesh.geometry.getIndex()?.count).toBe(4 * tracks.segmentsPerWheel * 6);
      tracks.dispose();
    }
  });
});
