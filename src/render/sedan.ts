/**
 * A generic low-poly sedan built from primitives (W11: no brand, no model file).
 *
 * Frames (src/physics/types.ts): the model is built facing world -Z with Y up, so the renderer
 * applies `VehicleState.position` and `orientation` to it directly. Its origin is the centre of
 * gravity. In the model's own axes, forward is -Z, left is -X and up is +Y.
 */
import {
  BoxGeometry,
  CylinderGeometry,
  ExtrudeGeometry,
  Group,
  Mesh,
  MeshLambertMaterial,
  Shape,
  type BufferGeometry,
  type Material,
} from 'three';
import type { PerWheel, VehicleState, WheelState } from '../physics/types';

/** Standard gravity, m/s². */
const GRAVITY = 9.80665;

/** The dimensions the model is placed from, m. */
export interface SedanDimensions {
  /** Distance between the front and rear axles, m. */
  wheelbase: number;
  /** Distance between the front wheel centres, m. */
  trackFront: number;
  /** Distance between the rear wheel centres, m. */
  trackRear: number;
  /** Tire rolling radius, m. */
  tireRadius: number;
  /** Tire section width, m. */
  tireWidth: number;
  /** Centre of gravity height above the ground at rest, m. */
  cgHeight: number;
  /** Horizontal distance from the centre of gravity forward to the front axle, m. */
  cgToFrontAxle: number;
  /**
   * Suspension compression at rest, front and rear, m. The wheel meshes sit at their design
   * height at this compression and move up by any extra compression.
   */
  staticCompressionFront: number;
  staticCompressionRear: number;
}

/** Static deflection of a linear suspension with natural frequency f: g / (2πf)², m. */
export function staticDeflection(naturalFrequencyHz: number): number {
  const omega = 2 * Math.PI * naturalFrequencyHz;
  return GRAVITY / (omega * omega);
}

/**
 * The generic sedan of docs/spec.md, section 4.4 (W11): wheelbase 2.70 m, tracks 1.57 / 1.56 m,
 * 215/55 R17 tires with a 0.33 m rolling radius, CG 0.55 m high, 61 % static front axle load (so
 * the CG sits 39 % of the wheelbase behind the front axle), suspension 1.4 Hz front, 1.6 Hz rear.
 * When the vehicle parameters module exists, pass its values instead of these copies.
 */
export const GENERIC_SEDAN_DIMENSIONS: Readonly<SedanDimensions> = {
  wheelbase: 2.7,
  trackFront: 1.57,
  trackRear: 1.56,
  tireRadius: 0.33,
  tireWidth: 0.215,
  cgHeight: 0.55,
  cgToFrontAxle: (1 - 0.61) * 2.7,
  staticCompressionFront: staticDeflection(1.4),
  staticCompressionRear: staticDeflection(1.6),
};

/** Paint and material colours (look and feel: docs/owner-review.md). */
export const SEDAN_COLOURS = {
  body: 0xb0362a,
  glass: 0x26343f,
  tire: 0x1c1c1c,
  rim: 0xa7adb3,
  headlight: 0xfff4d6,
  taillight: 0xd21f1f,
} as const;

/** One corner of the model: three nested objects, one per motion. */
export interface WheelRig {
  /** Positioned at the wheel centre; moves up and down with the suspension. */
  mount: Group;
  /** Child of `mount`; turns about the up axis by the steer angle. */
  steer: Group;
  /** Child of `steer`; turns about the axle by the spin angle. Holds the wheel meshes. */
  spin: Group;
}

/** What the model reads from the vehicle state. A full `VehicleState` satisfies it. */
export type SedanPose = Pick<VehicleState, 'position' | 'orientation'> & {
  wheels: PerWheel<Pick<WheelState, 'steerAngle' | 'spinAngle' | 'suspensionCompression'>>;
};

/**
 * Wheel centre positions in the model's frame (forward -Z, left -X, up +Y, origin at the CG) at
 * rest, in wheel order FL, FR, RL, RR.
 */
export function wheelCentres(dims: SedanDimensions): PerWheel<{ x: number; y: number; z: number }> {
  const y = dims.tireRadius - dims.cgHeight;
  const zFront = -dims.cgToFrontAxle;
  const zRear = dims.wheelbase - dims.cgToFrontAxle;
  return [
    { x: -dims.trackFront / 2, y, z: zFront },
    { x: dims.trackFront / 2, y, z: zFront },
    { x: -dims.trackRear / 2, y, z: zRear },
    { x: dims.trackRear / 2, y, z: zRear },
  ];
}

export class SedanModel {
  /** The car's root object: apply the pose here. */
  readonly root = new Group();
  /** The body meshes (everything but the wheels). */
  readonly body = new Group();
  /** The four corners, in wheel order FL, FR, RL, RR. */
  readonly wheels: PerWheel<WheelRig>;
  readonly dimensions: Readonly<SedanDimensions>;

  private readonly restY: PerWheel<number>;
  private readonly staticCompression: PerWheel<number>;
  private readonly geometries: BufferGeometry[] = [];
  private readonly materials: Material[] = [];

  constructor(dims: SedanDimensions = GENERIC_SEDAN_DIMENSIONS) {
    this.dimensions = { ...dims };
    this.root.name = 'sedan';
    this.body.name = 'sedan-body';
    this.root.add(this.body);
    this.buildBody(dims);

    const centres = wheelCentres(dims);
    const tire = this.material(SEDAN_COLOURS.tire);
    const rim = this.material(SEDAN_COLOURS.rim);
    const tireGeometry = this.geometry(
      new CylinderGeometry(dims.tireRadius, dims.tireRadius, dims.tireWidth, 16).rotateZ(
        Math.PI / 2,
      ),
    );
    const rimGeometry = this.geometry(
      new CylinderGeometry(
        dims.tireRadius * 0.62,
        dims.tireRadius * 0.62,
        dims.tireWidth * 1.04,
        8,
      ).rotateZ(Math.PI / 2),
    );
    // A bar across the rim makes the wheel's rotation visible.
    const spokeGeometry = this.geometry(
      new BoxGeometry(dims.tireWidth * 1.08, dims.tireRadius * 1.2, dims.tireRadius * 0.16),
    );

    const rigs = centres.map((centre, index) => {
      const mount = new Group();
      mount.name = `wheel-${['FL', 'FR', 'RL', 'RR'][index]}`;
      mount.position.set(centre.x, centre.y, centre.z);
      const steer = new Group();
      const spin = new Group();
      mount.add(steer);
      steer.add(spin);
      for (const mesh of [
        new Mesh(tireGeometry, tire),
        new Mesh(rimGeometry, rim),
        new Mesh(spokeGeometry, tire),
      ]) {
        mesh.castShadow = true;
        spin.add(mesh);
      }
      this.root.add(mount);
      return { mount, steer, spin };
    });
    this.wheels = rigs as unknown as PerWheel<WheelRig>;
    this.restY = centres.map((c) => c.y) as unknown as PerWheel<number>;
    this.staticCompression = [
      dims.staticCompressionFront,
      dims.staticCompressionFront,
      dims.staticCompressionRear,
      dims.staticCompressionRear,
    ];
  }

  /**
   * Sets the body pose and each wheel's steer, spin and suspension travel from the vehicle state.
   * Reads the state only (CLAUDE.md: rendering never writes physics state).
   */
  applyVehicleState(state: SedanPose): void {
    const { position: p, orientation: q } = state;
    this.root.position.set(p.x, p.y, p.z);
    this.root.quaternion.set(q.x, q.y, q.z, q.w);
    for (let i = 0; i < 4; i++) {
      const wheel = state.wheels[i as 0 | 1 | 2 | 3];
      const rig = this.wheels[i as 0 | 1 | 2 | 3];
      // Steer +left about the vehicle z axis, which is the model's +Y.
      rig.steer.rotation.y = wheel.steerAngle;
      // Rolling forward (toward -Z) turns the wheel about the model's -X axis.
      rig.spin.rotation.x = -wheel.spinAngle;
      // More compression than at rest moves the wheel up toward the body.
      rig.mount.position.y =
        this.restY[i as 0 | 1 | 2 | 3] +
        (wheel.suspensionCompression - this.staticCompression[i as 0 | 1 | 2 | 3]);
    }
  }

  /** Frees the GPU resources of the model. */
  dispose(): void {
    for (const g of this.geometries) g.dispose();
    for (const m of this.materials) m.dispose();
  }

  private material(colour: number): MeshLambertMaterial {
    const material = new MeshLambertMaterial({ color: colour, flatShading: true });
    this.materials.push(material);
    return material;
  }

  private geometry<T extends BufferGeometry>(geometry: T): T {
    this.geometries.push(geometry);
    return geometry;
  }

  /**
   * Builds the body from two side profiles extruded across the car: the lower body with wheel
   * arches, and the glasshouse. Profiles are drawn with u forward and v up from the ground, in
   * metres, relative to the CG's horizontal position.
   */
  private buildBody(dims: SedanDimensions): void {
    const uFront = dims.cgToFrontAxle;
    const uRear = uFront - dims.wheelbase;
    const uNose = uFront + 0.95;
    const uTail = uRear - 1.05;
    const archRadius = dims.tireRadius + 0.11;
    const sill = 0.22;

    const lower = new Shape();
    lower.moveTo(uTail + 0.1, sill);
    lower.lineTo(uRear - archRadius, sill);
    lower.absarc(uRear, sill, archRadius, Math.PI, 0, true);
    lower.lineTo(uFront - archRadius, sill);
    lower.absarc(uFront, sill, archRadius, Math.PI, 0, true);
    lower.lineTo(uNose - 0.06, sill);
    lower.lineTo(uNose, 0.45);
    lower.lineTo(uNose - 0.04, 0.7);
    lower.lineTo(uFront - 0.2, 0.9);
    lower.lineTo(uRear - 0.2, 0.95);
    lower.lineTo(uTail + 0.15, 0.93);
    lower.lineTo(uTail, 0.76);
    lower.lineTo(uTail, 0.36);
    lower.closePath();

    const glass = new Shape();
    glass.moveTo(uRear - 0.1, 0.94);
    glass.lineTo(uFront - 0.25, 0.9);
    glass.lineTo(uFront - 1.05, 1.42);
    glass.lineTo(uRear + 0.4, 1.42);
    glass.closePath();

    const width = 1.8;
    const paint = this.material(SEDAN_COLOURS.body);
    this.addProfile(lower, width, paint, dims.cgHeight);
    this.addProfile(glass, 1.44, this.material(SEDAN_COLOURS.glass), dims.cgHeight);

    // Roof panel over the glasshouse.
    const roofLength = uFront - 1.05 - (uRear + 0.4);
    const roof = new Mesh(this.geometry(new BoxGeometry(1.4, 0.05, roofLength - 0.1)), paint);
    roof.position.set(0, 1.44 - dims.cgHeight, -(uRear + 0.4 + roofLength / 2));
    this.addBodyMesh(roof);

    // Lights, so the front and back read at a glance.
    const lampGeometry = this.geometry(new BoxGeometry(0.32, 0.1, 0.04));
    const headlight = this.material(SEDAN_COLOURS.headlight);
    const taillight = this.material(SEDAN_COLOURS.taillight);
    for (const side of [-1, 1]) {
      const head = new Mesh(lampGeometry, headlight);
      head.position.set(side * 0.62, 0.62 - dims.cgHeight, -(uNose - 0.03));
      this.addBodyMesh(head);
      const tail = new Mesh(lampGeometry, taillight);
      tail.position.set(side * 0.64, 0.82 - dims.cgHeight, -(uTail - 0.01));
      this.addBodyMesh(tail);
    }
  }

  /** Extrudes a side profile across the car, centred, with u forward mapped to the model's -Z. */
  private addProfile(shape: Shape, width: number, material: Material, cgHeight: number): void {
    const geometry = new ExtrudeGeometry(shape, {
      depth: width,
      bevelEnabled: false,
      curveSegments: 4,
    });
    // Shape x (u) to -Z, shape y (v) to +Y, extrusion z across the car to +X.
    geometry.translate(0, -cgHeight, -width / 2);
    geometry.rotateY(Math.PI / 2);
    this.addBodyMesh(new Mesh(this.geometry(geometry), material));
  }

  private addBodyMesh(mesh: Mesh): void {
    mesh.castShadow = true;
    this.body.add(mesh);
  }
}
