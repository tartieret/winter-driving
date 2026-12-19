/**
 * Cameras (docs/spec.md, section 9): driver (default, since the technique is "look where you want
 * to go"), chase, and top-down for replay. The field of view is adjustable.
 *
 * Cameras read the interpolated vehicle state and move only Three.js objects. The chase camera's lag is a
 * rendering effect: it never touches the physics state (CLAUDE.md, Code Organisation).
 */
import { Euler, Quaternion, Vector3, type PerspectiveCamera } from 'three';
import { eulerFromOrientation, vehicleToWorldPosition, wrapAngle } from '../physics/frames';
import type { Quat, Vec3, VehicleState } from '../physics/types';
import { STRINGS } from '../ui/strings';
import type { SedanDimensions } from './sedan';

export const CAMERA_MODES = ['driver', 'chase', 'topDown'] as const;
export type CameraMode = (typeof CAMERA_MODES)[number];
export const DEFAULT_CAMERA_MODE: CameraMode = 'driver';

/** Display names, for the dev view and the app (`src/ui/strings.ts`, W10). */
export const CAMERA_LABELS: Readonly<Record<CameraMode, string>> = STRINGS.cameras;

/** The next camera in `CAMERA_MODES`, wrapping around. */
export function nextCameraMode(mode: CameraMode): CameraMode {
  const index = CAMERA_MODES.indexOf(mode);
  return CAMERA_MODES[(index + 1) % CAMERA_MODES.length] as CameraMode;
}

/** Parses a camera name (a URL parameter), or `undefined` when it is not one. */
export function parseCameraMode(value: string | null | undefined): CameraMode | undefined {
  return CAMERA_MODES.find((m) => m === value);
}

/** Vertical field of view limits and defaults, degrees (Three.js takes degrees). */
export const FOV_MIN_DEG = 40;
export const FOV_MAX_DEG = 90;
export const DEFAULT_FOV_DEG: Readonly<Record<CameraMode, number>> = {
  driver: 60,
  chase: 60,
  topDown: 50,
};

/** Clamps a vertical field of view to the allowed range, degrees. */
export function clampFovDeg(fovDeg: number): number {
  return Math.min(FOV_MAX_DEG, Math.max(FOV_MIN_DEG, fovDeg));
}

/**
 * Driver's eye height above the ground at rest, m: the taller seating of a compact hatchback
 * (the car drawn is 1.55 m high; #158, owner-review R57), against 1.2 m for a sedan.
 */
export const DRIVER_EYE_HEIGHT = 1.28;
/** Driver's eye distance behind the front axle, m. */
export const DRIVER_EYE_BEHIND_FRONT_AXLE = 1.45;
/** Driver's eye offset left of the centreline (left-hand drive, as in BC), m. */
export const DRIVER_EYE_LEFT = 0.37;

/** Chase camera: distance behind the CG and height above it, m, and the look-at height, m. */
export const CHASE_DISTANCE = 6;
export const CHASE_HEIGHT = 2.2;
export const CHASE_LOOK_HEIGHT = 0.8;
/** Time constant of the chase camera's heading lag behind the car's heading, s. */
export const CHASE_SMOOTHING_S = 0.2;

/** Top-down camera height above the CG, m. */
export const TOP_DOWN_HEIGHT = 28;

/**
 * The driver's eye in the vehicle frame (ISO 8855: x forward, y left, z up, origin at the CG), m.
 */
export function driverEyeVehicle(dims: SedanDimensions): Vec3 {
  return {
    x: dims.cgToFrontAxle - DRIVER_EYE_BEHIND_FRONT_AXLE,
    y: DRIVER_EYE_LEFT,
    z: DRIVER_EYE_HEIGHT - dims.cgHeight,
  };
}

/** A camera position and orientation in the world frame. */
export interface CameraPose {
  position: Vector3;
  quaternion: Quaternion;
}

const euler = new Euler(0, 0, 0, 'YXZ');
const angles = { heading: 0, pitch: 0, roll: 0 };
const scratch = { x: 0, y: 0, z: 0 };

/**
 * Sets `out` to the camera orientation looking along heading `heading` (rad, 0 facing world -Z,
 * +left), pitched by `pitch` (rad, ISO sign: + nose down), with no roll.
 */
function lookAlong(heading: number, pitch: number, out: Quaternion): Quaternion {
  // Three.js cameras look along their -Z, like the car at rest. Euler 'YXZ': heading = y, pitch = -x.
  return out.setFromEuler(euler.set(-pitch, heading, 0, 'YXZ'));
}

/**
 * The driver camera: at the driver's eye, fixed in the body (so it rises, dives and rolls with
 * the body's position), looking along the car's heading and pitch, with the horizon kept level
 * (no roll).
 */
export function driverCameraPose(
  state: Pick<VehicleState, 'position' | 'orientation'>,
  dims: SedanDimensions,
  out: CameraPose,
): CameraPose {
  const eye = vehicleToWorldPosition(
    state.position,
    state.orientation,
    driverEyeVehicle(dims),
    scratch,
  );
  out.position.set(eye.x, eye.y, eye.z);
  eulerFromOrientation(state.orientation, angles);
  lookAlong(angles.heading, angles.pitch, out.quaternion);
  return out;
}

/**
 * The top-down camera: straight above the CG, looking down, with world -Z at the top of the
 * screen. It does not turn with the car, so the car's yaw stays visible in a replay.
 */
export function topDownCameraPose(position: Vec3, out: CameraPose): CameraPose {
  out.position.set(position.x, position.y + TOP_DOWN_HEIGHT, position.z);
  out.quaternion.setFromEuler(euler.set(-Math.PI / 2, 0, 0, 'YXZ'));
  return out;
}

/** The chase camera's unsmoothed place for a car at `position` with heading `heading`, rad. */
export function chaseCameraTarget(position: Vec3, heading: number, out: Vector3): Vector3 {
  // Behind the car: opposite its forward direction (-sin ψ, 0, -cos ψ).
  return out.set(
    position.x + CHASE_DISTANCE * Math.sin(heading),
    position.y + CHASE_HEIGHT,
    position.z + CHASE_DISTANCE * Math.cos(heading),
  );
}

/** Blend factor of an exponential smoothing with time constant `tauS` over `dtS`, 0..1. */
export function smoothingFactor(dtS: number, tauS: number): number {
  if (tauS <= 0) return 1;
  return 1 - Math.exp(-Math.max(0, dtS) / tauS);
}

/**
 * Drives a Three.js perspective camera from the interpolated vehicle state, in one of the camera
 * modes. Reads the state only.
 *
 * The app shell must call `snap()` whenever it calls `SnapshotBuffer.startRun()` (scenario load,
 * reset): otherwise the chase camera keeps the old run's heading and swings round to the new one.
 */
export class CameraRig {
  private modeValue: CameraMode;
  private readonly fovDeg: Record<CameraMode, number> = { ...DEFAULT_FOV_DEG };
  private readonly pose: CameraPose = { position: new Vector3(), quaternion: new Quaternion() };
  private readonly lookAt = new Vector3();
  /** Smoothed chase heading, rad; `undefined` until the chase camera has a first frame. */
  private chaseHeading: number | undefined;

  constructor(
    readonly camera: PerspectiveCamera,
    readonly dimensions: SedanDimensions,
    mode: CameraMode = DEFAULT_CAMERA_MODE,
  ) {
    this.modeValue = mode;
    this.applyFov();
  }

  get mode(): CameraMode {
    return this.modeValue;
  }

  /** The vertical field of view of the current mode, degrees. */
  get fov(): number {
    return this.fovDeg[this.modeValue];
  }

  setMode(mode: CameraMode): void {
    if (mode === this.modeValue) return;
    this.modeValue = mode;
    this.chaseHeading = undefined;
    this.applyFov();
  }

  /** Sets the current mode's vertical field of view, degrees, clamped to the allowed range. */
  setFov(fovDeg: number): void {
    this.setFovFor(this.modeValue, fovDeg);
  }

  /** Sets one mode's vertical field of view, degrees, clamped; applied now if it is the current one. */
  setFovFor(mode: CameraMode, fovDeg: number): void {
    this.fovDeg[mode] = clampFovDeg(fovDeg);
    if (mode === this.modeValue) this.applyFov();
  }

  /**
   * Forgets the chase camera's smoothing state. Call it with every `SnapshotBuffer.startRun()`
   * (scenario load, reset) and after any jump of the car.
   */
  snap(): void {
    this.chaseHeading = undefined;
  }

  /** Places the camera for `state`. `dtS` is the wall time since the last frame, s. */
  update(state: Pick<VehicleState, 'position' | 'orientation'>, dtS: number): void {
    const camera = this.camera;
    switch (this.modeValue) {
      case 'driver':
        driverCameraPose(state, this.dimensions, this.pose);
        camera.position.copy(this.pose.position);
        camera.quaternion.copy(this.pose.quaternion);
        break;
      case 'topDown':
        topDownCameraPose(state.position, this.pose);
        camera.position.copy(this.pose.position);
        camera.quaternion.copy(this.pose.quaternion);
        break;
      case 'chase':
        this.updateChase(state.position, state.orientation, dtS);
        break;
    }
    camera.updateMatrixWorld();
  }

  private updateChase(position: Vec3, orientation: Quat, dtS: number): void {
    // Only the heading lags (so the car's yaw shows in a skid); the distance stays fixed.
    const heading = eulerFromOrientation(orientation, angles).heading;
    if (this.chaseHeading === undefined) {
      this.chaseHeading = heading;
    } else {
      const k = smoothingFactor(dtS, CHASE_SMOOTHING_S);
      this.chaseHeading = wrapAngle(this.chaseHeading + wrapAngle(heading - this.chaseHeading) * k);
    }
    chaseCameraTarget(position, this.chaseHeading, this.camera.position);
    this.camera.lookAt(this.lookAt.set(position.x, position.y + CHASE_LOOK_HEIGHT, position.z));
  }

  private applyFov(): void {
    this.camera.fov = this.fovDeg[this.modeValue];
    this.camera.updateProjectionMatrix();
  }
}

/**
 * Frames `camera` for the part of a `width` × `height` px canvas above a panel `coveredPx` tall
 * along its bottom (the replay viewer, src/ui/replayViewer.ts): the picture is drawn as if the
 * canvas ended at the panel's top edge, so the car the cameras centre stays in sight, and it goes
 * on under the panel. `coveredPx` of 0 (or less) restores the whole canvas.
 */
export function frameAbovePanel(
  camera: PerspectiveCamera,
  width: number,
  height: number,
  coveredPx: number,
): void {
  const visible = Math.round(height - Math.max(0, coveredPx));
  if (coveredPx <= 0 || visible < height * 0.25) {
    camera.clearViewOffset();
    camera.aspect = width / height;
  } else {
    camera.aspect = width / visible;
    camera.setViewOffset(width, visible, 0, 0, width, height);
  }
  camera.updateProjectionMatrix();
}
