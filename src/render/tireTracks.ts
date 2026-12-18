/**
 * Tire tracks in snow (#108): each wheel leaves a ribbon on the ground where its contact point has
 * been, built from the interpolated render state (./wheelEffects.ts), never from the physics. The
 * snow a tyre presses is drawn a step darker and glossier (./materials/tracks.ts), with the tread's
 * imprint; a wheel that slides (sideways, or locked under braking) leaves a wider, smeared mark,
 * from the slip angle and slip ratio the snapshot carries. Tracks fade out over the last part of
 * `length` metres behind the car (a quality preset field), and are cleared on a restart.
 *
 * Geometry: a ring buffer of quads per wheel in one buffer geometry (one draw call for all four
 * wheels). A new quad rewrites its four vertices only (partial upload); the fade runs in the
 * shader, so ageing tracks cost nothing on the main thread. Nothing is allocated per frame.
 *
 * Looks only: the tracks have no collider and no grip of their own (Product Rule 1).
 */

import { BufferAttribute, BufferGeometry, Mesh } from 'three';
import { createTrackMaterials, type TrackUniforms } from './materials/tracks';
import {
  applyMaterialTier,
  disposeTiered,
  useTieredMaterial,
  type MaterialTier,
  type TieredMaterial,
} from './materials/tier';

/** Spacing of the points a track is built from, m of a wheel's travel. */
export const TRACK_SEGMENT_M = 0.2;
/**
 * Travel of a contact point between two updates beyond which the track breaks (a jump, not a
 * drive): `base` metres plus `speed` (faster than the car can go, m/s) times the time between them.
 */
export const TRACK_MAX_STEP = { base: 3, speed: 80 } as const;

/** The longest travel between updates `dtS` s apart that still joins a track, m. */
export function maxTrackStep(dtS: number): number {
  return TRACK_MAX_STEP.base + TRACK_MAX_STEP.speed * Math.max(dtS, 0);
}
/** Length of the tread imprint maps' repeat along the track, m (a block pitch of about 6.5 cm). */
export const TREAD_REPEAT_M = 0.26;
/** Length of the tyre's contact patch, m: the width of the mark a tyre sliding sideways leaves. */
export const CONTACT_PATCH_LENGTH_M = 0.16;
/** Height of the ribbon above the contact point, along the ground's normal, m. */
export const TRACK_LIFT_M = 0.012;
/** Extra segments per wheel beyond the track length, so a segment is reused only once faded. */
const SPARE_SEGMENTS = 8;

/** Slip angle at which a mark starts to smear, and the span over which it is fully smeared, rad. */
const SMEAR_SLIP_ANGLE = { start: 0.1, span: 0.25 } as const;
/** Slip ratio magnitude at which a mark starts to smear, and the span to fully smeared. */
const SMEAR_SLIP_RATIO = { start: 0.2, span: 0.5 } as const;
/** Width added to a fully smeared mark by the snow the sliding tyre pushes aside, share. */
const SMEAR_WIDENING = 0.35;
/** Vertical load at which a track has its nominal strength, N (a quarter of the sedan's weight). */
const NOMINAL_LOAD_N = 3500;

/** One wheel's contact with the ground this frame, all from the render state. */
export interface TrackSample {
  /** Contact point, world frame, m. */
  x: number;
  y: number;
  z: number;
  /** Ground normal (unit; the body's up axis is close enough), world frame. */
  upX: number;
  upY: number;
  upZ: number;
  /** Transient slip angle, rad, and slip ratio, dimensionless (`WheelState`). */
  slipAngle: number;
  slipRatio: number;
  /** Vertical tyre load, N. */
  load: number;
  /** Whether the tyre is on snow and touching it: only then is a track laid. */
  onSnow: boolean;
}

/** How smeared a mark is, 0 (rolling, a crisp tread print) to 1 (a full slide), from the slip. */
export function smearOf(slipAngle: number, slipRatio: number): number {
  const lateral = (Math.abs(slipAngle) - SMEAR_SLIP_ANGLE.start) / SMEAR_SLIP_ANGLE.span;
  const longitudinal = (Math.abs(slipRatio) - SMEAR_SLIP_RATIO.start) / SMEAR_SLIP_RATIO.span;
  return Math.min(1, Math.max(0, lateral, longitudinal));
}

/**
 * Width of the mark across the direction the contact patch moves, m: a tyre rolling straight
 * prints its tread width; one moving at slip angle α prints its width and patch length projected
 * across the motion, `w·|cos α| + L·|sin α|`, and a smeared mark adds the snow pushed aside.
 */
export function markWidth(tireWidth: number, slipAngle: number, smear: number): number {
  const a = Math.min(Math.abs(slipAngle), Math.PI / 2);
  return (
    (tireWidth * Math.cos(a) + CONTACT_PATCH_LENGTH_M * Math.sin(a)) * (1 + SMEAR_WIDENING * smear)
  );
}

/** Opacity of a track, 0..1: firmer under a heavier load, and stronger where the tyre slid. */
export function markStrength(load: number, smear: number): number {
  const loadShare = Math.min(Math.max(load / NOMINAL_LOAD_N, 0), 2);
  return Math.min(0.9, 0.55 + 0.15 * loadShare + 0.2 * smear);
}

/** Segments each wheel keeps for tracks `length` m long. */
export function segmentsPerWheel(length: number): number {
  return Math.ceil(Math.max(length, 0) / TRACK_SEGMENT_M) + SPARE_SEGMENTS;
}

/** One edge of the ribbon across a track: its two ends and their attributes. */
interface Edge {
  lx: number;
  ly: number;
  lz: number;
  rx: number;
  ry: number;
  rz: number;
  nx: number;
  ny: number;
  nz: number;
  /** u of the left end (the right end is 1 - u): pulled toward 0.5 as the mark smears. */
  u: number;
  /** v along the tread imprint. */
  v: number;
  shade: number;
  strength: number;
  distance: number;
}

function edge(): Edge {
  return {
    lx: 0,
    ly: 0,
    lz: 0,
    rx: 0,
    ry: 0,
    rz: 0,
    nx: 0,
    ny: 1,
    nz: 0,
    u: 0,
    v: 0,
    shade: 1,
    strength: 0,
    distance: 0,
  };
}

/** A wheel's track being laid. */
interface WheelTrack {
  /** Whether a track is being laid (the last point is valid). */
  laying: boolean;
  /** Whether `start` holds the edge the next segment starts from. */
  hasEdge: boolean;
  /** Last point laid, world frame, m. */
  px: number;
  py: number;
  pz: number;
  /**
   * Distance along the tread imprint, m: the wheel's travel while it rolls, less while it slides
   * (a sliding tyre drags its print into streaks instead of stamping block after block).
   */
  along: number;
  /** Next ring slot to write, 0..segments-1. */
  next: number;
  start: Edge;
  end: Edge;
}

function wheelTrack(): WheelTrack {
  return {
    laying: false,
    hasEdge: false,
    px: 0,
    py: 0,
    pz: 0,
    along: 0,
    next: 0,
    start: edge(),
    end: edge(),
  };
}

const VERTICES_PER_SEGMENT = 4;
/** The ribbon's vertex attributes and their sizes. */
const ATTRIBUTES: readonly (readonly [string, number])[] = [
  ['position', 3],
  ['normal', 3],
  ['uv', 2],
  ['color', 4],
  ['trackDistance', 1],
];

export class TireTracks {
  /** The ribbons of all four wheels: one mesh, one draw call. Add it to the scene. */
  readonly mesh: Mesh;
  /** The shader's distance uniforms, shared by both tiers' materials. */
  readonly uniforms: TrackUniforms = { head: { value: 0 }, length: { value: 1 } };

  private readonly materials: TieredMaterial;
  private readonly wheels = [wheelTrack(), wheelTrack(), wheelTrack(), wheelTrack()] as const;
  private readonly tireWidth: number;
  private segments = 0;
  private positions = new Float32Array(0);
  private normals = new Float32Array(0);
  private uvs = new Float32Array(0);
  private colours = new Float32Array(0);
  private distances = new Float32Array(0);

  constructor(tireWidth: number, length: number, tier: MaterialTier = 'pbr') {
    this.tireWidth = tireWidth;
    this.materials = createTrackMaterials(this.uniforms);
    this.mesh = useTieredMaterial(new Mesh(new BufferGeometry(), undefined), this.materials, tier);
    this.mesh.name = 'tire-tracks';
    // The ribbons span wherever the car has been: never culled by a stale bounding sphere.
    this.mesh.frustumCulled = false;
    this.mesh.receiveShadow = true;
    this.mesh.castShadow = false;
    this.setLength(length);
  }

  /** Track length before the fade ends, m. */
  get length(): number {
    return this.uniforms.length.value;
  }

  /** Segments each wheel's ring holds. */
  get segmentsPerWheel(): number {
    return this.segments;
  }

  /**
   * Sets the track length (a quality preset field), m; 0 draws no track. A length that needs a
   * different ring size clears the tracks.
   */
  setLength(length: number): void {
    const segments = segmentsPerWheel(length);
    this.uniforms.length.value = Math.max(length, TRACK_SEGMENT_M);
    // A zero length draws no track.
    this.mesh.visible = length > 0;
    if (segments === this.segments) return;
    this.segments = segments;
    const vertices = 4 * segments * VERTICES_PER_SEGMENT;
    this.positions = new Float32Array(3 * vertices);
    this.normals = new Float32Array(3 * vertices);
    this.uvs = new Float32Array(2 * vertices);
    this.colours = new Float32Array(4 * vertices);
    this.distances = new Float32Array(vertices);
    const index = new Uint32Array(4 * segments * 6);
    for (let s = 0; s < 4 * segments; s++) {
      const v = s * VERTICES_PER_SEGMENT;
      // Start left 0, start right 1, end left 2, end right 3; both triangles face the normal.
      index.set([v, v + 1, v + 2, v + 1, v + 3, v + 2], 6 * s);
    }
    const old = this.mesh.geometry;
    const geometry = new BufferGeometry();
    geometry.setIndex(new BufferAttribute(vertices > 65535 ? index : new Uint16Array(index), 1));
    geometry.setAttribute('position', new BufferAttribute(this.positions, 3));
    geometry.setAttribute('normal', new BufferAttribute(this.normals, 3));
    geometry.setAttribute('uv', new BufferAttribute(this.uvs, 2));
    geometry.setAttribute('color', new BufferAttribute(this.colours, 4));
    geometry.setAttribute('trackDistance', new BufferAttribute(this.distances, 1));
    this.mesh.geometry = geometry;
    old.dispose();
    this.clear();
  }

  /** Switches between the light and the physically based material. */
  setTier(tier: MaterialTier): void {
    applyMaterialTier(this.mesh, tier);
  }

  /** Removes every track (a restart, a jump in a replay). */
  clear(): void {
    this.positions.fill(0);
    this.colours.fill(0);
    for (const w of this.wheels) {
      w.laying = false;
      w.hasEdge = false;
      w.next = 0;
      w.along = 0;
    }
    const geometry = this.mesh.geometry;
    for (const name of ['position', 'color'] as const) {
      const attribute = geometry.getAttribute(name) as BufferAttribute | undefined;
      if (!attribute) continue;
      attribute.clearUpdateRanges();
      attribute.needsUpdate = true;
    }
  }

  /** Ends wheel `wheel`'s track here: the next sample starts a new one (lifted, off snow, a jump). */
  breakTrack(wheel: number): void {
    const w = this.wheels[wheel];
    if (!w) return;
    w.laying = false;
    w.hasEdge = false;
  }

  /**
   * Lays wheel `wheel`'s track up to `sample`. `distance` is the car's travelled distance now, m
   * (the fade's measure, `TrackUniforms.head`); call `setHead` with it once per frame. A step longer
   * than `maxStep` m from the last point is a jump: the track breaks there.
   */
  add(
    wheel: number,
    sample: TrackSample,
    distance: number,
    maxStep: number = TRACK_MAX_STEP.base,
  ): void {
    const w = this.wheels[wheel];
    if (!w) return;
    if (!sample.onSnow) {
      this.breakTrack(wheel);
      return;
    }
    if (!w.laying) {
      w.laying = true;
      w.hasEdge = false;
      w.px = sample.x;
      w.py = sample.y;
      w.pz = sample.z;
      return;
    }
    let dx = sample.x - w.px;
    let dy = sample.y - w.py;
    let dz = sample.z - w.pz;
    const step = Math.hypot(dx, dy, dz);
    if (step > maxStep) {
      w.hasEdge = false;
      w.px = sample.x;
      w.py = sample.y;
      w.pz = sample.z;
      return;
    }
    if (step < TRACK_SEGMENT_M) return;
    // Direction of travel, flattened onto the ground.
    const { upX, upY, upZ } = sample;
    const along = dx * upX + dy * upY + dz * upZ;
    dx -= along * upX;
    dy -= along * upY;
    dz -= along * upZ;
    const flat = Math.hypot(dx, dy, dz);
    if (flat < 1e-6) return;
    dx /= flat;
    dy /= flat;
    dz /= flat;
    // Left of the travel: up × direction.
    const leftX = upY * dz - upZ * dy;
    const leftY = upZ * dx - upX * dz;
    const leftZ = upX * dy - upY * dx;
    const smear = smearOf(sample.slipAngle, sample.slipRatio);
    const half = markWidth(this.tireWidth, sample.slipAngle, smear) / 2;
    const strength = markStrength(sample.load, smear);
    const u = 0.5 - 0.5 * (1 - 0.85 * smear);
    const shade = 1 - 0.12 * smear;
    if (!w.hasEdge) {
      this.setEdge(w.start, w.px, w.py, w.pz, sample, leftX, leftY, leftZ, half);
      w.start.u = u;
      w.start.v = w.along / TREAD_REPEAT_M;
      w.start.shade = shade;
      w.start.strength = strength;
      w.start.distance = distance;
      w.hasEdge = true;
    }
    w.along += step * (1 - 0.9 * smear);
    const e = w.end;
    this.setEdge(e, sample.x, sample.y, sample.z, sample, leftX, leftY, leftZ, half);
    e.u = u;
    e.v = w.along / TREAD_REPEAT_M;
    e.shade = shade;
    e.strength = strength;
    e.distance = distance;
    this.writeSegment(wheel, w.next, w.start, e);
    w.next = (w.next + 1) % this.segments;
    // The end edge starts the next segment.
    const start = w.start;
    w.start = e;
    w.end = start;
    w.px = sample.x;
    w.py = sample.y;
    w.pz = sample.z;
    // Keep v small enough for float precision on a long drive (whole tread repeats only).
    const repeats = TREAD_REPEAT_M * 1000;
    if (w.along > repeats) {
      w.along -= repeats;
      w.start.v -= 1000;
    }
  }

  /** Sets the car's travelled distance now, m: tracks laid more than `length` before it are gone. */
  setHead(distance: number): void {
    this.uniforms.head.value = distance;
  }

  /** Frees the GPU resources (the shared textures stay cached). */
  dispose(): void {
    this.mesh.geometry.dispose();
    disposeTiered(this.materials);
  }

  private setEdge(
    e: Edge,
    x: number,
    y: number,
    z: number,
    sample: TrackSample,
    leftX: number,
    leftY: number,
    leftZ: number,
    half: number,
  ): void {
    const cx = x + sample.upX * TRACK_LIFT_M;
    const cy = y + sample.upY * TRACK_LIFT_M;
    const cz = z + sample.upZ * TRACK_LIFT_M;
    e.lx = cx + leftX * half;
    e.ly = cy + leftY * half;
    e.lz = cz + leftZ * half;
    e.rx = cx - leftX * half;
    e.ry = cy - leftY * half;
    e.rz = cz - leftZ * half;
    e.nx = sample.upX;
    e.ny = sample.upY;
    e.nz = sample.upZ;
  }

  private writeSegment(wheel: number, slot: number, a: Edge, b: Edge): void {
    const vertex = (wheel * this.segments + slot) * VERTICES_PER_SEGMENT;
    for (let c = 0; c < VERTICES_PER_SEGMENT; c++) {
      // Corners: start left, start right, end left, end right.
      const e = c < 2 ? a : b;
      const left = c % 2 === 0;
      const k = vertex + c;
      this.positions[3 * k] = left ? e.lx : e.rx;
      this.positions[3 * k + 1] = left ? e.ly : e.ry;
      this.positions[3 * k + 2] = left ? e.lz : e.rz;
      this.normals[3 * k] = e.nx;
      this.normals[3 * k + 1] = e.ny;
      this.normals[3 * k + 2] = e.nz;
      this.uvs[2 * k] = left ? e.u : 1 - e.u;
      this.uvs[2 * k + 1] = e.v;
      this.colours[4 * k] = e.shade;
      this.colours[4 * k + 1] = e.shade;
      this.colours[4 * k + 2] = e.shade;
      this.colours[4 * k + 3] = e.strength;
      this.distances[k] = e.distance;
    }
    const geometry = this.mesh.geometry;
    for (const [name, size] of ATTRIBUTES) {
      const attribute = geometry.getAttribute(name) as BufferAttribute;
      attribute.addUpdateRange(vertex * size, VERTICES_PER_SEGMENT * size);
      attribute.needsUpdate = true;
    }
  }
}
