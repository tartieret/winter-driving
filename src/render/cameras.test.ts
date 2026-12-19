import { PerspectiveCamera, Quaternion, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { orientationFromEuler, worldToVehiclePosition } from '../physics/frames';
import type { Quat, Vec3 } from '../physics/types';
import {
  CAMERA_MODES,
  CHASE_DISTANCE,
  CHASE_HEIGHT,
  CHASE_SMOOTHING_S,
  CameraRig,
  DEFAULT_CAMERA_MODE,
  DRIVER_EYE_HEIGHT,
  FOV_MAX_DEG,
  FOV_MIN_DEG,
  TOP_DOWN_HEIGHT,
  clampFovDeg,
  driverCameraPose,
  driverEyeVehicle,
  nextCameraMode,
  parseCameraMode,
  smoothingFactor,
  topDownCameraPose,
  type CameraPose,
} from './cameras';
import { GENERIC_SEDAN_DIMENSIONS } from './sedan';

const dims = GENERIC_SEDAN_DIMENSIONS;

function pose(): CameraPose {
  return { position: new Vector3(), quaternion: new Quaternion() };
}

/** The direction a camera with orientation `q` looks along (its -Z), world frame. */
function viewDirection(q: Quaternion): Vector3 {
  return new Vector3(0, 0, -1).applyQuaternion(q);
}

/** The camera's up direction (its +Y), world frame. */
function upDirection(q: Quaternion): Vector3 {
  return new Vector3(0, 1, 0).applyQuaternion(q);
}

function carForward(q: Quat): Vector3 {
  return viewDirection(new Quaternion(q.x, q.y, q.z, q.w));
}

describe('camera modes', () => {
  it('starts on the driver camera and cycles driver, chase, top-down', () => {
    expect(DEFAULT_CAMERA_MODE).toBe('driver');
    expect(nextCameraMode('driver')).toBe('chase');
    expect(nextCameraMode('chase')).toBe('topDown');
    expect(nextCameraMode('topDown')).toBe('driver');
    for (const m of CAMERA_MODES) expect(parseCameraMode(m)).toBe(m);
    expect(parseCameraMode('orbit')).toBeUndefined();
    expect(parseCameraMode(null)).toBeUndefined();
  });

  it('clamps the field of view', () => {
    expect(clampFovDeg(10)).toBe(FOV_MIN_DEG);
    expect(clampFovDeg(200)).toBe(FOV_MAX_DEG);
    expect(clampFovDeg(65)).toBe(65);
  });
});

describe('driver camera', () => {
  it('sits at the driver eye: left seat, at a hatchback driver eye height, behind the front axle', () => {
    const eye = driverEyeVehicle(dims);
    expect(eye.y).toBeGreaterThan(0.2); // left of the centreline (ISO y left)
    expect(eye.z + dims.cgHeight).toBeCloseTo(DRIVER_EYE_HEIGHT, 12);
    expect(eye.x).toBeLessThan(dims.cgToFrontAxle - 0.5); // behind the front axle
    expect(eye.x).toBeGreaterThan(dims.cgToFrontAxle - dims.wheelbase); // ahead of the rear axle
  });

  it('places the eye in the vehicle frame whatever the heading', () => {
    for (const heading of [0, 0.7, Math.PI / 2, -2.5, Math.PI]) {
      const position = { x: 12, y: dims.cgHeight, z: -40 };
      const orientation = orientationFromEuler(heading, 0, 0);
      const p = driverCameraPose({ position, orientation }, dims, pose());
      const inVehicle = worldToVehiclePosition(position, orientation, p.position);
      const eye = driverEyeVehicle(dims);
      expect(inVehicle.x).toBeCloseTo(eye.x, 9);
      expect(inVehicle.y).toBeCloseTo(eye.y, 9);
      expect(inVehicle.z).toBeCloseTo(eye.z, 9);
      // Eye height above the ground is the same at every heading.
      expect(p.position.y).toBeCloseTo(DRIVER_EYE_HEIGHT, 9);
      // Looks along the car's heading, horizon level.
      const look = viewDirection(p.quaternion);
      expect(look.distanceTo(carForward(orientation))).toBeLessThan(1e-9);
      expect(upDirection(p.quaternion).y).toBeCloseTo(1, 9);
    }
  });

  it('sits on the left of the car in the world at rest (vehicle y left = world -X)', () => {
    const p = driverCameraPose(
      { position: { x: 0, y: dims.cgHeight, z: 0 }, orientation: { x: 0, y: 0, z: 0, w: 1 } },
      dims,
      pose(),
    );
    expect(p.position.x).toBeLessThan(-0.2);
    expect(viewDirection(p.quaternion).z).toBeCloseTo(-1, 12);
  });

  it('follows the body pitch but never its roll', () => {
    const position = { x: 0, y: dims.cgHeight, z: 0 };
    // ISO pitch + nose down, roll + right side down.
    const orientation = orientationFromEuler(0.4, 0.05, 0.08);
    const p = driverCameraPose({ position, orientation }, dims, pose());
    const look = viewDirection(p.quaternion);
    expect(look.y).toBeCloseTo(-Math.sin(0.05), 9);
    const up = upDirection(p.quaternion);
    // No roll: the camera's right axis stays horizontal.
    const right = new Vector3().crossVectors(look, up);
    expect(right.y).toBeCloseTo(0, 12);
    // The eye itself moves with the body roll (it is fixed in the car).
    const level = driverCameraPose(
      { position, orientation: orientationFromEuler(0.4, 0.05, 0) },
      dims,
      pose(),
    );
    expect(p.position.distanceTo(level.position)).toBeGreaterThan(0.01);
  });
});

describe('top-down camera', () => {
  it('looks straight down from above the car, world -Z at the top of the screen', () => {
    const position: Vec3 = { x: 5, y: 0.55, z: -7 };
    const p = topDownCameraPose(position, pose());
    expect(p.position.x).toBe(5);
    expect(p.position.z).toBe(-7);
    expect(p.position.y).toBeCloseTo(0.55 + TOP_DOWN_HEIGHT, 12);
    expect(viewDirection(p.quaternion).y).toBeCloseTo(-1, 12);
    const up = upDirection(p.quaternion);
    expect(up.z).toBeCloseTo(-1, 12);
  });
});

describe('camera rig', () => {
  it('applies each mode to the Three.js camera, with its own field of view', () => {
    const camera = new PerspectiveCamera();
    const rig = new CameraRig(camera, dims);
    const state = {
      position: { x: 3, y: dims.cgHeight, z: 4 },
      orientation: orientationFromEuler(0.3, 0, 0),
    };
    rig.update(state, 1 / 60);
    expect(rig.mode).toBe('driver');
    expect(camera.position.y).toBeCloseTo(DRIVER_EYE_HEIGHT, 9);
    rig.setFov(75);
    expect(camera.fov).toBe(75);

    rig.setMode('topDown');
    rig.update(state, 1 / 60);
    expect(camera.position.y).toBeCloseTo(dims.cgHeight + TOP_DOWN_HEIGHT, 9);
    expect(camera.fov).not.toBe(75);
    rig.setMode('driver');
    expect(camera.fov).toBe(75);
  });

  it('places the chase camera behind and above, and lags its heading in rendering only', () => {
    const camera = new PerspectiveCamera();
    const rig = new CameraRig(camera, dims, 'chase');
    const position = { x: 0, y: dims.cgHeight, z: 0 };
    const orientation = orientationFromEuler(0, 0, 0);
    const before = JSON.stringify({ position, orientation });
    rig.update({ position, orientation }, 1 / 60);
    // Heading 0 faces -Z: behind is +Z.
    expect(camera.position.z).toBeCloseTo(CHASE_DISTANCE, 9);
    expect(camera.position.x).toBeCloseTo(0, 9);
    expect(camera.position.y).toBeCloseTo(dims.cgHeight + CHASE_HEIGHT, 9);
    expect(viewDirection(camera.quaternion).z).toBeLessThan(0);

    // The car turns 90° left at once: the camera swings after it over a few time constants.
    const turned = orientationFromEuler(Math.PI / 2, 0, 0);
    rig.update({ position, orientation: turned }, CHASE_SMOOTHING_S);
    const partway = Math.atan2(camera.position.x, camera.position.z);
    expect(partway).toBeGreaterThan(0.3);
    expect(partway).toBeLessThan(Math.PI / 2 - 0.3);
    for (let i = 0; i < 120; i++) rig.update({ position, orientation: turned }, 1 / 60);
    // Behind a car facing -X is +X.
    expect(camera.position.x).toBeCloseTo(CHASE_DISTANCE, 3);
    expect(camera.position.z).toBeCloseTo(0, 3);
    expect(JSON.stringify({ position, orientation })).toBe(before);
  });

  it('smooths independently of the frame rate', () => {
    const k60 = smoothingFactor(1 / 60, 0.2);
    const k120 = smoothingFactor(1 / 120, 0.2);
    expect(1 - k60).toBeCloseTo((1 - k120) ** 2, 12);
    expect(smoothingFactor(0.1, 0)).toBe(1);
  });
});
