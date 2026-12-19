import { DoubleSide, Mesh, MeshBasicMaterial, Raycaster, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { driverEyeVehicle } from './cameras';
import { GENERIC_SEDAN_DIMENSIONS, SedanModel } from './sedan';
import { sedanInteriorGeometry } from './sedanInterior';

const dims = GENERIC_SEDAN_DIMENSIONS;
const eyeV = driverEyeVehicle(dims);
/** The driver's eye in the model frame (forward -Z, left -X, up +Y). */
const eye = new Vector3(-eyeV.y, eyeV.z, -eyeV.x);
const DEG = Math.PI / 180;

/** The ray from the eye, `azDeg` right of straight ahead and `elDeg` up. */
function ray(azDeg: number, elDeg: number): Raycaster {
  const dir = new Vector3(
    Math.sin(azDeg * DEG) * Math.cos(elDeg * DEG),
    Math.sin(elDeg * DEG),
    -Math.cos(azDeg * DEG) * Math.cos(elDeg * DEG),
  );
  return new Raycaster(eye, dir, 0, 3);
}

/** Whether a ray from the eye, `azDeg` right of straight ahead and `elDeg` up, hits the cabin. */
function hits(mesh: Mesh, azDeg: number, elDeg: number): boolean {
  return ray(azDeg, elDeg).intersectObject(mesh).length > 0;
}

describe('the cabin from the driver seat (#108)', () => {
  const geometry = sedanInteriorGeometry(dims);
  const mesh = new Mesh(geometry, new MeshBasicMaterial({ side: DoubleSide }));

  it('is cheap: a few hundred triangles at most, with a colour per vertex', () => {
    const count = geometry.getAttribute('position').count;
    expect(count / 3).toBeLessThan(400);
    expect(geometry.getAttribute('color').count).toBe(count);
  });

  it('keeps the view ahead clear, from just above the hood to well above the horizon', () => {
    // The hood's front edge is about 12° below the horizon, the base of the windscreen (where the
    // dashboard meets it) about 16° below; the hood in between stays visible.
    for (let az = -20; az <= 20; az += 2) {
      for (let el = -14; el <= 24; el += 1)
        expect(hits(mesh, az, el), `${az}°, ${el}°`).toBe(false);
    }
  });

  it('frames the view: dashboard below, header above, the A-pillar on the left, the mirror to the right', () => {
    expect(hits(mesh, 0, -25)).toBe(true);
    expect(hits(mesh, 10, -28)).toBe(true);
    expect(hits(mesh, 0, 29)).toBe(true);
    expect(hits(mesh, -36, 1)).toBe(true);
    expect(hits(mesh, -30, -10)).toBe(true);
    expect(hits(mesh, 32, 12)).toBe(true);
  });

  it('leaves no gap at a wide field of view: the dashboard low down, the header over the pillars', () => {
    // A 75° vertical view at 16:9 reaches about 54° to each side and 37° down: the dashboard
    // covers the bottom across the windscreen (beyond 50° to the left is the side window), and
    // the header the top past both A-pillars.
    for (let az = -50; az <= 60; az += 2) {
      expect(hits(mesh, az, -40), `${az}°, -40°`).toBe(true);
      expect(hits(mesh, az, -30), `${az}°, -30°`).toBe(true);
    }
    for (let az = -44; az <= 44; az += 2) expect(hits(mesh, az, 40), `${az}°, 40°`).toBe(true);
    // Looking down steeply, the cabin is met before the body's paint: the exterior's belt line
    // runs through the cabin (./sedanGeometry.ts), and its paint must not show below the dashboard.
    const car = new SedanModel(dims);
    car.setDriverView(true);
    car.root.updateMatrixWorld(true);
    const parts: Mesh[] = [];
    car.root.traverse((node) => {
      if (node instanceof Mesh && node.visible) {
        node.material = new MeshBasicMaterial({ side: DoubleSide });
        parts.push(node);
      }
    });
    for (let az = -40; az <= 50; az += 5) {
      for (const el of [-36, -40, -45, -50, -55]) {
        const first = ray(az, el).intersectObjects(parts, false)[0];
        expect(first?.object.name, `${az}°, ${el}°`).toBe('sedan-interior');
      }
    }
    car.dispose();
  });

  it('stays inside the car: nothing behind the eye or beyond the body sides', () => {
    geometry.computeBoundingBox();
    const box = geometry.boundingBox;
    if (!box) throw new Error('no box');
    expect(box.max.z).toBeLessThan(eye.z);
    expect(box.min.x).toBeGreaterThan(-0.9);
    expect(box.max.x).toBeLessThan(0.9);
  });
});
