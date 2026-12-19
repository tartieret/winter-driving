import {
  Box3,
  Mesh,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  Quaternion,
  Vector3,
  type Material,
  type Object3D,
} from 'three';
import { describe, expect, it } from 'vitest';
import type { PerWheel, Quat } from '../physics/types';
import {
  GENERIC_SEDAN_DIMENSIONS,
  SedanModel,
  staticDeflection,
  wheelCentres,
  type SedanDimensions,
  type SedanPose,
} from './sedan';
import { TAILLIGHT_GLOW } from './materials/car';
import { hatchGlassRake, sideWindowOpenings } from './sedanGeometry';
import { renderSettingsFor } from './quality';

const dims = GENERIC_SEDAN_DIMENSIONS;

function pose(
  overrides: Partial<Pick<SedanPose, 'position' | 'orientation'>> = {},
  wheel: (i: number) => Partial<SedanPose['wheels'][0]> = () => ({}),
): SedanPose {
  const statics = [
    dims.staticCompressionFront,
    dims.staticCompressionFront,
    dims.staticCompressionRear,
    dims.staticCompressionRear,
  ];
  return {
    position: { x: 0, y: dims.cgHeight, z: 0 },
    orientation: { x: 0, y: 0, z: 0, w: 1 },
    ...overrides,
    wheels: statics.map((c, i) => ({
      steerAngle: 0,
      spinAngle: 0,
      suspensionCompression: c,
      ...wheel(i),
    })) as unknown as SedanPose['wheels'],
  };
}

function worldPosition(model: SedanModel, i: 0 | 1 | 2 | 3): Vector3 {
  model.root.updateMatrixWorld(true);
  return model.wheels[i].mount.getWorldPosition(new Vector3());
}

describe('generic sedan dimensions', () => {
  it('match docs/spec.md, section 4.4', () => {
    expect(dims.wheelbase).toBe(2.7);
    expect(dims.trackFront).toBe(1.57);
    expect(dims.trackRear).toBe(1.56);
    expect(dims.tireRadius).toBe(0.33);
    expect(dims.cgHeight).toBe(0.55);
    // 61 % static front axle load: the CG sits 39 % of the wheelbase behind the front axle.
    expect(dims.cgToFrontAxle).toBeCloseTo(1.053, 6);
  });

  it('use the static deflection g / (2πf)² of each axle', () => {
    expect(staticDeflection(1.4)).toBeCloseTo(0.1267, 4);
    expect(dims.staticCompressionRear).toBeLessThan(dims.staticCompressionFront);
  });
});

describe('wheel placement', () => {
  it('puts the front wheels forward (-Z) and the left wheels at -X, in FL, FR, RL, RR order', () => {
    const [fl, fr, rl, rr] = wheelCentres(dims);
    expect(fl.x).toBeCloseTo(-0.785, 9);
    expect(fr.x).toBeCloseTo(0.785, 9);
    expect(rl.x).toBeCloseTo(-0.78, 9);
    expect(rr.x).toBeCloseTo(0.78, 9);
    expect(fl.z).toBeCloseTo(-dims.cgToFrontAxle, 9);
    expect(rl.z - fl.z).toBeCloseTo(dims.wheelbase, 9);
    expect(fr.z).toBe(fl.z);
    expect(rr.z).toBe(rl.z);
    for (const w of [fl, fr, rl, rr]) expect(w.y).toBeCloseTo(dims.tireRadius - dims.cgHeight, 9);
  });

  it('follows the dimensions it is given', () => {
    const custom: SedanDimensions = {
      ...dims,
      wheelbase: 3,
      trackFront: 1.6,
      trackRear: 1.5,
      cgToFrontAxle: 1.2,
    };
    const model = new SedanModel(custom);
    const [fl, , rl, rr] = model.wheels.map((w) => w.mount.position) as unknown as Vector3[] &
      [Vector3, Vector3, Vector3, Vector3];
    expect(fl.x).toBeCloseTo(-0.8, 9);
    expect(rr.x).toBeCloseTo(0.75, 9);
    expect(fl.z).toBeCloseTo(-1.2, 9);
    expect(rl.z).toBeCloseTo(1.8, 9);
  });

  it('sits the tires on the ground at rest', () => {
    const model = new SedanModel();
    model.applyVehicleState(pose());
    for (const i of [0, 1, 2, 3] as const) {
      expect(worldPosition(model, i).y).toBeCloseTo(dims.tireRadius, 9);
    }
  });
});

describe('applyVehicleState', () => {
  it('applies position and orientation to the body directly', () => {
    const model = new SedanModel();
    // Heading +90°: a quarter turn about world +Y, so the car faces world -X (to its old left).
    const half = Math.PI / 4;
    const q: Quat = { x: 0, y: Math.sin(half), z: 0, w: Math.cos(half) };
    model.applyVehicleState(pose({ position: { x: 3, y: 0.6, z: -4 }, orientation: q }));
    expect(model.root.position.toArray()).toEqual([3, 0.6, -4]);
    const forward = new Vector3(0, 0, -1).applyQuaternion(model.root.quaternion);
    expect(forward.x).toBeCloseTo(-1, 9);
    expect(forward.z).toBeCloseTo(0, 9);
    // The front left wheel is now ahead of the CG (world -X) and on the car's left (world +Z).
    const fl = worldPosition(model, 0);
    expect(fl.x).toBeLessThan(3);
    expect(fl.z).toBeGreaterThan(-4);
  });

  it('turns the steer pivot +left about +Y and leaves the rear wheels straight when they are', () => {
    const model = new SedanModel();
    model.applyVehicleState(pose({}, (i) => ({ steerAngle: i < 2 ? 0.3 : 0 })));
    const heading = new Vector3(0, 0, -1).applyQuaternion(
      model.wheels[0].steer.getWorldQuaternion(new Quaternion()),
    );
    // Steered left: the wheel's forward direction turns toward world -X (the car's left).
    expect(heading.x).toBeLessThan(0);
    expect(model.wheels[0].steer.rotation.y).toBe(0.3);
    expect(model.wheels[1].steer.rotation.y).toBe(0.3);
    expect(model.wheels[2].steer.rotation.y).toBe(0);
    expect(model.wheels[3].steer.rotation.y).toBe(0);
  });

  it('spins the wheel so its top moves forward (-Z) as the spin angle grows', () => {
    const model = new SedanModel();
    model.applyVehicleState(pose({}, () => ({ spinAngle: 0.2 })));
    const top = new Vector3(0, 1, 0).applyQuaternion(model.wheels[2].spin.quaternion);
    expect(top.z).toBeLessThan(0);
    expect(top.z).toBeCloseTo(-Math.sin(0.2), 9);
  });

  it('moves a wheel up by the compression beyond static, and down when extended', () => {
    const model = new SedanModel();
    const rest = wheelCentres(dims);
    model.applyVehicleState(
      pose({}, (i) => {
        if (i === 0) return { suspensionCompression: dims.staticCompressionFront + 0.04 };
        if (i === 3) return { suspensionCompression: dims.staticCompressionRear - 0.03 };
        return {};
      }),
    );
    expect(model.wheels[0].mount.position.y - rest[0].y).toBeCloseTo(0.04, 9);
    expect(model.wheels[3].mount.position.y - rest[3].y).toBeCloseTo(-0.03, 9);
    expect(model.wheels[1].mount.position.y).toBeCloseTo(rest[1].y, 9);
  });

  it('accepts a full VehicleState shape (type-level check)', () => {
    const wheels: PerWheel<SedanPose['wheels'][0]> = pose().wheels;
    expect(wheels).toHaveLength(4);
  });
});

describe('contact shadow', () => {
  it('is hidden by default and follows the car flat on the ground, turning with the heading', () => {
    const model = new SedanModel();
    expect(model.contactShadow.visible).toBe(false);
    model.setContactShadow(true);
    expect(model.contactShadow.visible).toBe(true);
    // Heading +90° with a small roll: the blob takes the heading but stays level.
    const yaw = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), Math.PI / 2);
    const roll = new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), 0.05);
    const q = yaw.multiply(roll);
    const cg = model.dimensions.cgHeight;
    model.applyVehicleState(
      pose({ position: { x: 3, y: cg, z: -4 }, orientation: { x: q.x, y: q.y, z: q.z, w: q.w } }),
    );
    expect(model.contactShadow.position.x).toBe(3);
    expect(model.contactShadow.position.y).toBeCloseTo(0.01, 9);
    expect(model.contactShadow.position.z).toBe(-4);
    expect(model.contactShadow.rotation.x).toBe(0);
    expect(model.contactShadow.rotation.z).toBe(0);
    expect(model.contactShadow.rotation.y).toBeCloseTo(Math.PI / 2, 9);
  });
});

/** A named part of the car's body; throws when it is missing. */
function part(model: SedanModel, name: string): Object3D {
  const found = model.body.getObjectByName(name);
  if (!found) throw new Error(`no ${name}`);
  return found;
}

describe('look and quality (#108)', () => {
  const meshes = (model: SedanModel): Mesh[] => {
    const out: Mesh[] = [];
    model.root.traverse((n) => {
      if (n instanceof Mesh) out.push(n);
    });
    return out;
  };

  it('stays under 30 k triangles at full detail, and has fewer at low', () => {
    const model = new SedanModel();
    model.applyQuality(renderSettingsFor('high', 1));
    const full = model.triangleCount();
    model.applyQuality(renderSettingsFor('low', 1));
    const low = model.triangleCount();
    expect(full).toBeLessThan(30_000);
    expect(low).toBeLessThan(full / 2);
    model.dispose();
  });

  it('draws in at most 17 meshes: one per material on the body, the door mirrors, the cabin, tyre and rim per wheel', () => {
    const model = new SedanModel();
    const all = meshes(model);
    expect(all.length).toBeLessThanOrEqual(17);
    for (const wheel of model.wheels) expect(wheel.spin.children).toHaveLength(2);
    // The cabin and the small high-mounted stop lamp cast no shadow.
    for (const mesh of all)
      expect(mesh.castShadow).toBe(
        mesh.name !== 'sedan-interior' && mesh.name !== 'sedan-stoplight',
      );
    // Only one of the door mirrors and the cabin is drawn at a time.
    expect(all.filter((m) => m.visible)).toHaveLength(
      all.length - 1 - (part(model, 'sedan-snow').visible ? 0 : 1),
    );
    model.dispose();
  });

  it('shows the cabin and hides the door mirrors for the driver camera only, across rebuilds', () => {
    const model = new SedanModel();
    const interior = (): Object3D => {
      const found = model.root.getObjectByName('sedan-interior');
      if (!found) throw new Error('no interior');
      return found;
    };
    expect(interior().visible).toBe(false);
    expect(part(model, 'sedan-mirrors').visible).toBe(true);
    model.setDriverView(true);
    expect(interior().visible).toBe(true);
    expect(part(model, 'sedan-mirrors').visible).toBe(false);
    // A change of detail rebuilds the meshes and keeps the view.
    model.applyQuality(renderSettingsFor('low', 1));
    expect(interior().visible).toBe(true);
    expect(part(model, 'sedan-mirrors').visible).toBe(false);
    expect(model.root.getObjectsByProperty('name', 'sedan-interior')).toHaveLength(1);
    model.setDriverView(false);
    expect(interior().visible).toBe(false);
    expect(part(model, 'sedan-mirrors').visible).toBe(true);
    model.dispose();
  });

  it('uses clear-coated paint at medium and high, a standard material at low', () => {
    const model = new SedanModel();
    const paint = (): Material => (part(model, 'sedan-paint') as Mesh).material as Material;
    model.applyQuality(renderSettingsFor('medium', 1));
    expect(paint()).toBeInstanceOf(MeshPhysicalMaterial);
    expect((paint() as MeshPhysicalMaterial).clearcoat).toBeGreaterThan(0);
    model.applyQuality(renderSettingsFor('low', 1));
    expect(paint()).toBeInstanceOf(MeshStandardMaterial);
    expect(paint()).not.toBeInstanceOf(MeshPhysicalMaterial);
    model.dispose();
  });

  it('shows the snow on the car at high only', () => {
    const model = new SedanModel();
    const snow = (): boolean => part(model, 'sedan-snow').visible;
    for (const id of ['low', 'medium', 'high'] as const) {
      model.applyQuality(renderSettingsFor(id, 1));
      expect(snow(), id).toBe(id === 'high');
    }
    model.dispose();
  });

  it('lights the tail lamps brighter while the brake is on, read from the driver input', () => {
    const model = new SedanModel();
    const glow = (): number =>
      ((part(model, 'sedan-taillights') as Mesh).material as MeshStandardMaterial)
        .emissiveIntensity;
    model.applyVehicleState(pose());
    expect(glow()).toBe(TAILLIGHT_GLOW.running);
    const state = { ...pose(), input: { brake: 0.6 } };
    model.applyVehicleState(state);
    expect(glow()).toBe(TAILLIGHT_GLOW.braking);
    expect(state.input.brake).toBe(0.6);
    model.applyVehicleState({ ...pose(), input: { brake: 0 } });
    expect(glow()).toBe(TAILLIGHT_GLOW.running);
    model.dispose();
  });

  it('keeps the high-mounted stop lamp dark until the brake is pressed', () => {
    const model = new SedanModel();
    const glow = (): number =>
      ((part(model, 'sedan-stoplight') as Mesh).material as MeshStandardMaterial).emissiveIntensity;
    model.applyVehicleState(pose());
    expect(glow()).toBe(0);
    model.applyVehicleState({ ...pose(), input: { brake: 0.6 } });
    expect(glow()).toBe(TAILLIGHT_GLOW.braking);
    model.applyVehicleState({ ...pose(), input: { brake: 0 } });
    expect(glow()).toBe(0);
    // Unlit, its lens is dark, not the tail lamps' bright red.
    const lens = ((part(model, 'sedan-stoplight') as Mesh).material as MeshStandardMaterial).color;
    expect(lens.r + lens.g + lens.b).toBeLessThan(0.5);
    model.dispose();
  });

  it('keeps the body over its wheels, clear of the ground, at the size of a compact hatchback', () => {
    const model = new SedanModel();
    model.applyVehicleState(pose());
    model.root.updateMatrixWorld(true);
    const box = new Box3().setFromObject(model.body);
    // Ground is y = 0 with the CG at cgHeight.
    expect(box.min.y).toBeGreaterThan(0.15);
    // A compact hatchback's size (owner-review R57): about 4.4 m long and 1.55 m high, 1.77 m
    // over the body sides (2.1 m at most with the door mirrors).
    expect(box.max.y).toBeGreaterThan(1.52);
    expect(box.max.y).toBeLessThan(1.6);
    expect(box.max.x - box.min.x).toBeLessThan(2.1);
    expect(box.max.z - box.min.z).toBeGreaterThan(4.35);
    expect(box.max.z - box.min.z).toBeLessThan(4.45);
    const tyre = new Box3().setFromObject(model.wheels[0].spin.children[0] as Mesh);
    expect(tyre.min.y).toBeCloseTo(0, 2);
    model.dispose();
  });
});

describe('the hatchback shape (#158)', () => {
  it("flares its arches over the tyres, which sit on the physics car's wider track", () => {
    const model = new SedanModel();
    const paint = part(model, 'sedan-paint') as Mesh;
    const p = paint.geometry.getAttribute('position');
    const tyreFace = dims.trackFront / 2 + dims.tireWidth / 2;
    const axleZ = -dims.cgToFrontAxle;
    let widest = 0;
    for (let i = 0; i < p.count; i++) {
      const v = p.getY(i) + dims.cgHeight;
      if (Math.abs(p.getZ(i) - axleZ) < 0.15 && v > 0.65 && v < 0.85)
        widest = Math.max(widest, Math.abs(p.getX(i)));
    }
    expect(widest).toBeGreaterThan(tyreFace);
    model.dispose();
  });

  it('rakes its hatch glass like a sport wagon, not a van', () => {
    const rakeDeg = (hatchGlassRake(dims) * 180) / Math.PI;
    expect(rakeDeg).toBeGreaterThan(30);
    expect(rakeDeg).toBeLessThan(50);
  });

  it('has two side windows, the rear one kicking up toward the back', () => {
    const [front, rear] = sideWindowOpenings(dims);
    if (!front || !rear) throw new Error('missing windows');
    const lowest = (points: { x: number; y: number }[], pick: (u: number) => boolean): number =>
      Math.min(...points.filter((q) => pick(q.x)).map((q) => q.y));
    const rearMost = Math.min(...rear.map((q) => q.x));
    const frontMost = Math.max(...rear.map((q) => q.x));
    // The rear window's sill is higher at its back corner than at its front, by more than the
    // belt line's own rise along it.
    const sillFront = lowest(rear, (u) => u > frontMost - 0.05);
    const sillBack = lowest(rear, (u) => u < rearMost + 0.05);
    expect(sillBack - sillFront).toBeGreaterThan(0.06);
    // The front window starts lower than the rear one: the belt line rises toward the tail.
    expect(lowest(front, () => true)).toBeLessThan(sillFront);
  });

  it('puts the door mirrors on the doors, behind the base of the windscreen, beyond the body', () => {
    const model = new SedanModel();
    const box = new Box3().setFromObject(part(model, 'sedan-mirrors'));
    expect(box.max.x).toBeGreaterThan(0.95);
    expect(box.max.x).toBeLessThan(1.05);
    // Behind the front axle by about half a metre, ahead of the driver.
    expect(box.min.z).toBeGreaterThan(-dims.cgToFrontAxle + 0.4);
    expect(box.max.z).toBeLessThan(-dims.cgToFrontAxle + 1.0);
    model.dispose();
  });
});
