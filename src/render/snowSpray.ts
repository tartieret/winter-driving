/**
 * Snow spray (#108): small white particles the wheels throw up from snow, more with speed and much
 * more with wheel slip (wheelspin, a locked wheel, a slide), quickly fading. ./wheelEffects.ts
 * decides what each wheel throws, from the interpolated render state; this module keeps the
 * particles: a fixed pool (a quality preset field: none at low), simple ballistic flight with air
 * drag, one `Points` draw call. The pool's arrays are allocated once: nothing per frame. A seeded
 * generator spreads the particles, so the same states give the same spray.
 *
 * Looks only: the particles touch nothing and nothing reads them back (Product Rule 1).
 */

import { BufferAttribute, BufferGeometry, Points } from 'three';
import { seededRandom } from './materials/noise';
import { createSprayMaterial } from './materials/spray';

/** Standard gravity, m/s². */
const GRAVITY = 9.80665;
/**
 * Air drag on a particle of loose snow, 1/s: its speed relative to the air decays as
 * exp(-drag · t), so it falls at about g / drag (2.5 m/s), as clumps of powder do.
 */
export const SPRAY_DRAG_PER_S = 4;
/** Lifetime of a particle, s: from `min` to `min + spread`. */
export const SPRAY_LIFE_S = { min: 0.6, spread: 0.6 } as const;
/** Opacity of a new particle, 0..1. */
const SPRAY_OPACITY = 0.75;
/** Distance a particle may fall below where it was thrown before it is gone (in the snow), m. */
const SPRAY_GROUND_MARGIN_M = 0.08;

/** The particles' vertex attributes and their sizes. */
const ATTRIBUTES: readonly (readonly [string, number])[] = [
  ['position', 3],
  ['color', 4],
];

export class SnowSpray {
  /** The particles: one draw call. Add it to the scene. */
  readonly points: Points;

  /** Particles alive, packed at the start of the pool. */
  private alive = 0;
  private capacity = 0;
  private positions = new Float32Array(0);
  private colours = new Float32Array(0);
  private velocities = new Float32Array(0);
  /** Per particle: age, lifetime, s; and the height below which it is gone, m. */
  private ages = new Float32Array(0);
  private lives = new Float32Array(0);
  private floors = new Float32Array(0);
  private readonly random = seededRandom(108);

  constructor(capacity: number) {
    this.points = new Points(new BufferGeometry(), createSprayMaterial());
    this.points.name = 'snow-spray';
    this.points.frustumCulled = false;
    this.setCapacity(capacity);
  }

  /** Particles alive now. */
  get count(): number {
    return this.alive;
  }

  /** Most particles at once (a quality preset field); 0 hides the spray. Clears the spray. */
  setCapacity(capacity: number): void {
    const n = Math.max(0, Math.floor(capacity));
    if (n !== this.capacity) {
      this.capacity = n;
      this.positions = new Float32Array(3 * n);
      this.colours = new Float32Array(4 * n);
      this.velocities = new Float32Array(3 * n);
      this.ages = new Float32Array(n);
      this.lives = new Float32Array(n);
      this.floors = new Float32Array(n);
      const old = this.points.geometry;
      const geometry = new BufferGeometry();
      geometry.setAttribute('position', new BufferAttribute(this.positions, 3));
      geometry.setAttribute('color', new BufferAttribute(this.colours, 4));
      this.points.geometry = geometry;
      old.dispose();
    }
    this.points.visible = n > 0;
    this.clear();
  }

  /** Most particles at once. */
  get maxParticles(): number {
    return this.capacity;
  }

  /** A random number in [0, 1) from the spray's own seeded generator. */
  rand(): number {
    return this.random();
  }

  /** Removes every particle. */
  clear(): void {
    this.alive = 0;
    this.points.geometry.setDrawRange(0, 0);
  }

  /**
   * Throws one particle from (x, y, z) at (vx, vy, vz), m and m/s, world frame. Does nothing when
   * the pool is full: the spray thins rather than growing.
   */
  emit(x: number, y: number, z: number, vx: number, vy: number, vz: number): void {
    if (this.alive >= this.capacity) return;
    const i = this.alive++;
    this.positions[3 * i] = x;
    this.positions[3 * i + 1] = y;
    this.positions[3 * i + 2] = z;
    this.velocities[3 * i] = vx;
    this.velocities[3 * i + 1] = vy;
    this.velocities[3 * i + 2] = vz;
    this.ages[i] = 0;
    this.lives[i] = SPRAY_LIFE_S.min + SPRAY_LIFE_S.spread * this.random();
    this.floors[i] = y - SPRAY_GROUND_MARGIN_M;
    this.colours[4 * i] = 1;
    this.colours[4 * i + 1] = 1;
    this.colours[4 * i + 2] = 1;
    this.colours[4 * i + 3] = SPRAY_OPACITY;
  }

  /** Moves the particles on by `dtS` s, removes those that have faded or landed, and uploads. */
  step(dtS: number): void {
    if (this.capacity === 0) return;
    const drag = Math.exp(-SPRAY_DRAG_PER_S * dtS);
    let i = 0;
    while (i < this.alive) {
      const age = (this.ages[i] as number) + dtS;
      const life = this.lives[i] as number;
      const y = this.positions[3 * i + 1] as number;
      if (age >= life || y < (this.floors[i] as number)) {
        this.remove(i);
        continue;
      }
      this.ages[i] = age;
      const p = 3 * i;
      const vx = (this.velocities[p] as number) * drag;
      const vy = (this.velocities[p + 1] as number) * drag - GRAVITY * dtS;
      const vz = (this.velocities[p + 2] as number) * drag;
      this.velocities[p] = vx;
      this.velocities[p + 1] = vy;
      this.velocities[p + 2] = vz;
      this.positions[p] = (this.positions[p] as number) + vx * dtS;
      this.positions[p + 1] = y + vy * dtS;
      this.positions[p + 2] = (this.positions[p + 2] as number) + vz * dtS;
      const left = 1 - age / life;
      this.colours[4 * i + 3] = SPRAY_OPACITY * left * Math.sqrt(left);
      i++;
    }
    const geometry = this.points.geometry;
    geometry.setDrawRange(0, this.alive);
    for (const [name, size] of ATTRIBUTES) {
      const attribute = geometry.getAttribute(name) as BufferAttribute;
      attribute.clearUpdateRanges();
      if (this.alive === 0) continue;
      attribute.addUpdateRange(0, this.alive * size);
      attribute.needsUpdate = true;
    }
  }

  /** Frees the GPU resources (the shared texture stays cached). */
  dispose(): void {
    this.points.geometry.dispose();
    (this.points.material as { dispose(): void }).dispose();
  }

  /** Removes particle `i` by moving the last alive particle into its place. */
  private remove(i: number): void {
    const last = --this.alive;
    if (i === last) return;
    for (let c = 0; c < 3; c++) {
      this.positions[3 * i + c] = this.positions[3 * last + c] as number;
      this.velocities[3 * i + c] = this.velocities[3 * last + c] as number;
    }
    for (let c = 0; c < 4; c++) this.colours[4 * i + c] = this.colours[4 * last + c] as number;
    this.ages[i] = this.ages[last] as number;
    this.lives[i] = this.lives[last] as number;
    this.floors[i] = this.floors[last] as number;
  }
}
