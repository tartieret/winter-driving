/**
 * The car as drawn (W11: no brand, no model file): a compact five-door hatchback after the
 * proportions of a second-generation Toyota Matrix, unbranded (#158, owner-review R57), on the
 * wheelbase and tracks of the physics car (the generic sedan of docs/spec.md, section 4.4). Its
 * meshes are built in code (./sedanGeometry.ts) and its materials in one module
 * (./materials/car.ts; spec 9, #108). The module keeps its `sedan` names, which the rest of the
 * app imports.
 *
 * Frames (src/physics/types.ts): the model is built facing world -Z with Y up, so the renderer
 * applies `VehicleState.position` and `orientation` to it directly. Its origin is the centre of
 * gravity. In the model's own axes, forward is -Z, left is -X and up is +Y.
 *
 * The quality preset sets the mesh detail, the material tier and whether snow lies on the car
 * (`applyQuality`); the tail lamps glow brighter, and the high-mounted stop lamp lights, while
 * the driver input's brake is on. For the driver camera (`setDriverView`) the door mirrors are hidden and the cabin (./sedanInterior.ts)
 * frames the view. The model reads the vehicle state only, never writes it.
 */
import {
  DataTexture,
  Euler,
  Group,
  LinearFilter,
  Mesh,
  MeshBasicMaterial,
  PlaneGeometry,
  Quaternion,
  type BufferGeometry,
} from 'three';
import type { DriverInput, PerWheel, VehicleState, WheelState } from '../physics/types';
import {
  createCarMaterials,
  disposeCarMaterials,
  setBrakeGlow,
  type CarMaterials,
} from './materials/car';
import { applyMaterialTier, useTieredMaterial, type MaterialTier } from './materials/tier';
import type { RenderSettings } from './quality';
import {
  buildSedanGeometries,
  SEDAN_BODY,
  type SedanDetail,
  type SedanGeometries,
} from './sedanGeometry';
import { sedanInteriorGeometry } from './sedanInterior';
import { WheelEffects } from './wheelEffects';

export { SEDAN_COLOURS } from './materials/car';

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

/** Size of the contact shadow on the ground, m: the body's footprint plus a soft margin. */
export const CONTACT_SHADOW_SIZE = { width: 2.25, length: 4.8 } as const;
/** Darkness of the contact shadow at its centre, 0 to 1. */
const CONTACT_SHADOW_OPACITY = 0.55;
/** Height of the contact shadow above the ground under the car, m, so it does not flicker. */
const CONTACT_SHADOW_LIFT = 0.01;

/** One corner of the model: three nested objects, one per motion. */
export interface WheelRig {
  /** Positioned at the wheel centre; moves up and down with the suspension. */
  mount: Group;
  /** Child of `mount`; turns about the up axis by the steer angle. */
  steer: Group;
  /** Child of `steer`; turns about the axle by the spin angle. Holds the wheel meshes. */
  spin: Group;
}

/**
 * What the model reads from the vehicle state. A full `VehicleState` satisfies it. The driver
 * input's brake lights the tail lamps; without it they stay at their running glow.
 */
export type SedanPose = Pick<VehicleState, 'position' | 'orientation'> & {
  wheels: PerWheel<Pick<WheelState, 'steerAngle' | 'spinAngle' | 'suspensionCompression'>>;
  input?: Pick<DriverInput, 'brake'>;
};

/** The preset fields the model reads (`RenderSettings`), its wheel effects' included. */
export type SedanQuality = Pick<
  RenderSettings,
  'materialTier' | 'carDetail' | 'carSnow' | 'trackLength' | 'sprayParticles'
>;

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

const headingQuaternion = new Quaternion();
const headingEuler = new Euler();

export class SedanModel {
  /** The car's root object: apply the pose here. */
  readonly root = new Group();
  /** The body meshes (everything but the wheels). */
  readonly body = new Group();
  /** The four corners, in wheel order FL, FR, RL, RR. */
  readonly wheels: PerWheel<WheelRig>;
  readonly dimensions: Readonly<SedanDimensions>;
  /**
   * A soft dark blob on the ground under the car (quality preset low, where the sun casts no
   * shadows). Add it to the scene beside `root`: it follows the car's position and heading but
   * stays flat on the ground. Hidden until `setContactShadow(true)`.
   */
  readonly contactShadow: Mesh;
  /**
   * The tracks the wheels leave in snow and the snow they throw (./wheelEffects.ts). Add
   * `effects.group` to the scene beside `root`, and call `effects.update` with the full vehicle
   * state each frame (it needs the slip and contact the pose does not carry).
   */
  readonly effects: WheelEffects;

  private readonly restY: PerWheel<number>;
  private readonly staticCompression: PerWheel<number>;
  private readonly shadowParts: { dispose(): void }[] = [];
  private contactShadowTexture: DataTexture | undefined;
  private parts:
    { geometries: SedanGeometries; interior: BufferGeometry; materials: CarMaterials } | undefined;
  private detail: SedanDetail = 'full';
  private tier: MaterialTier = 'pbr';
  private snow = false;
  private driverView = false;

  constructor(dims: SedanDimensions = GENERIC_SEDAN_DIMENSIONS) {
    this.dimensions = { ...dims };
    this.root.name = 'sedan';
    this.body.name = 'sedan-body';
    this.root.add(this.body);
    this.contactShadow = this.buildContactShadow(dims);

    const centres = wheelCentres(dims);
    const rigs = centres.map((centre, index) => {
      const mount = new Group();
      mount.name = `wheel-${['FL', 'FR', 'RL', 'RR'][index]}`;
      mount.position.set(centre.x, centre.y, centre.z);
      const steer = new Group();
      const spin = new Group();
      mount.add(steer);
      steer.add(spin);
      this.root.add(mount);
      return { mount, steer, spin };
    });
    this.wheels = rigs as unknown as PerWheel<WheelRig>;
    this.effects = new WheelEffects(this.dimensions, centres);
    this.restY = centres.map((c) => c.y) as unknown as PerWheel<number>;
    this.staticCompression = [
      dims.staticCompressionFront,
      dims.staticCompressionFront,
      dims.staticCompressionRear,
      dims.staticCompressionRear,
    ];
    this.build();
  }

  /**
   * Applies the quality preset's car fields: mesh detail (rebuilt when it changes), material tier
   * and the snow on the roof.
   */
  applyQuality(quality: SedanQuality): void {
    if (quality.carDetail !== this.detail) {
      this.detail = quality.carDetail;
      this.build();
    }
    this.tier = quality.materialTier;
    applyMaterialTier(this.root, this.tier);
    this.snow = quality.carSnow;
    this.setSnowVisible();
    this.effects.applyQuality(quality);
  }

  /** Triangles of the car's meshes at the current detail (snow included when shown). */
  triangleCount(): number {
    let count = 0;
    this.root.traverse((node) => {
      if (!(node instanceof Mesh) || !node.visible) return;
      const g = node.geometry as BufferGeometry;
      count += (g.index ? g.index.count : g.getAttribute('position').count) / 3;
    });
    return count;
  }

  /**
   * Sets the body pose and each wheel's steer, spin and suspension travel from the vehicle state.
   * Reads the state only (CLAUDE.md: rendering never writes physics state).
   */
  applyVehicleState(state: SedanPose): void {
    const { position: p, orientation: q } = state;
    this.root.position.set(p.x, p.y, p.z);
    this.root.quaternion.set(q.x, q.y, q.z, q.w);
    // The blob sits on the ground under the CG and turns with the heading only.
    headingEuler.setFromQuaternion(headingQuaternion.set(q.x, q.y, q.z, q.w), 'YXZ');
    this.contactShadow.position.set(p.x, p.y - this.dimensions.cgHeight + CONTACT_SHADOW_LIFT, p.z);
    this.contactShadow.rotation.set(0, headingEuler.y, 0);
    if (this.parts) setBrakeGlow(this.parts.materials, state.input?.brake ?? 0);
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

  /**
   * Switches between the view from the driver's seat (`true`: the cabin shown, the door mirrors
   * hidden) and the views from outside (`false`, the default). Call it with the camera mode on
   * every frame; it does nothing when the view is unchanged.
   */
  setDriverView(driverView: boolean): void {
    if (driverView === this.driverView) return;
    this.driverView = driverView;
    this.setCabinVisible();
  }

  /** Shows or hides the contact shadow (`RenderSettings.contactShadow`). */
  setContactShadow(visible: boolean): void {
    this.contactShadow.visible = visible;
  }

  /** Frees the GPU resources of the model. */
  dispose(): void {
    this.disposeParts();
    this.effects.dispose();
    for (const part of this.shadowParts) part.dispose();
    this.contactShadowTexture?.dispose();
  }

  /** (Re)builds the body and wheel meshes at the current detail, tier and snow. */
  private build(): void {
    this.disposeParts();
    const geometries = buildSedanGeometries(this.dimensions, this.detail);
    const materials = createCarMaterials(geometries.treadBand);
    const interiorGeometry = sedanInteriorGeometry(this.dimensions);
    this.parts = { geometries, interior: interiorGeometry, materials };
    const mesh = (name: string, geometry: BufferGeometry, key: keyof CarMaterials): Mesh => {
      const m = useTieredMaterial(new Mesh(geometry, undefined), materials[key], this.tier);
      m.name = name;
      m.castShadow = true;
      return m;
    };
    // The high-mounted stop lamp is its own mesh, dark until the brake is on; it is too small to
    // cast a shadow worth a shadow-pass draw call.
    const stopLamp = mesh('sedan-stoplight', geometries.stoplight, 'stoplight');
    stopLamp.castShadow = false;
    this.body.add(
      mesh('sedan-paint', geometries.paint, 'paint'),
      mesh('sedan-glass', geometries.glass, 'glass'),
      mesh('sedan-trim', geometries.trim, 'trim'),
      mesh('sedan-headlights', geometries.headlight, 'headlight'),
      mesh('sedan-taillights', geometries.taillight, 'taillight'),
      stopLamp,
      mesh('sedan-snow', geometries.snow, 'snow'),
      mesh('sedan-mirrors', geometries.mirrors, 'paint'),
    );
    // The cabin sits beside the body, not in it: it casts no shadow and is no part of the
    // body's outline.
    const interior = mesh('sedan-interior', interiorGeometry, 'interior');
    interior.castShadow = false;
    this.root.add(interior);
    this.wheels.forEach((rig, index) => {
      const left = index % 2 === 0;
      rig.spin.add(
        mesh('sedan-tire', geometries.tire, 'tire'),
        mesh('sedan-rim', left ? geometries.rimLeft : geometries.rimRight, 'rim'),
      );
    });
    this.setSnowVisible();
    this.setCabinVisible();
  }

  private setCabinVisible(): void {
    const mirrors = this.body.getObjectByName('sedan-mirrors');
    if (mirrors) mirrors.visible = !this.driverView;
    const interior = this.root.getObjectByName('sedan-interior');
    if (interior) interior.visible = this.driverView;
  }

  private setSnowVisible(): void {
    const snow = this.body.getObjectByName('sedan-snow');
    if (snow) snow.visible = this.snow;
  }

  private disposeParts(): void {
    if (!this.parts) return;
    this.body.clear();
    const interior = this.root.getObjectByName('sedan-interior');
    if (interior) this.root.remove(interior);
    for (const rig of this.wheels) rig.spin.clear();
    for (const g of Object.values(this.parts.geometries)) {
      if (g && typeof g === 'object' && 'dispose' in g) (g as BufferGeometry).dispose();
    }
    this.parts.interior.dispose();
    disposeCarMaterials(this.parts.materials);
    this.parts = undefined;
  }

  /** A flat rectangle under the car with an alpha that fades from the centre to the edges. */
  private buildContactShadow(dims: SedanDimensions): Mesh {
    const size = 32;
    const data = new Uint8Array(size * size * 4);
    for (let j = 0; j < size; j++) {
      for (let i = 0; i < size; i++) {
        // Rounded-rectangle distance from the centre: 0 at the centre, 1 at the edge. Full
        // darkness out to 0.6 (under the body and the tires), then a smooth fade to the edge.
        const u = ((i + 0.5) / size) * 2 - 1;
        const v = ((j + 0.5) / size) * 2 - 1;
        const r = Math.min(1, (u ** 4 + v ** 4) ** 0.25);
        const t = Math.min(1, Math.max(0, (1 - r) / 0.4));
        data[(j * size + i) * 4 + 3] = Math.round(255 * t * t * (3 - 2 * t));
      }
    }
    const texture = new DataTexture(data, size, size);
    // DataTexture samples the nearest texel by default, which shows as bands; blend instead.
    texture.magFilter = LinearFilter;
    texture.minFilter = LinearFilter;
    texture.needsUpdate = true;
    this.contactShadowTexture = texture;
    const material = new MeshBasicMaterial({
      color: 0x000000,
      map: texture,
      transparent: true,
      opacity: CONTACT_SHADOW_OPACITY,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    });
    const geometry = new PlaneGeometry(CONTACT_SHADOW_SIZE.width, CONTACT_SHADOW_SIZE.length)
      .rotateX(-Math.PI / 2)
      // Centred under the body, which sits slightly behind the CG.
      .translate(
        0,
        0,
        dims.wheelbase / 2 -
          dims.cgToFrontAxle -
          (SEDAN_BODY.frontOverhang - SEDAN_BODY.rearOverhang) / 2,
      );
    this.shadowParts.push(material, geometry);
    const mesh = new Mesh(geometry, material);
    mesh.name = 'sedan-contact-shadow';
    mesh.position.y = CONTACT_SHADOW_LIFT;
    mesh.visible = false;
    return mesh;
  }
}
