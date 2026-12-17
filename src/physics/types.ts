/**
 * Contract: what the vehicle model consumes and produces (docs/workflow.md, section 6).
 *
 * Rendering, the HUD, telemetry, replay, scoring and the coach read these types; only the physics
 * writes them. Units are SI (m, s, kg, N, N·m, rad) unless a field name says otherwise.
 *
 * Frames (docs/spec.md, section 3; W5):
 * - **World:** the Three.js frame, right-handed, Y up, metres.
 * - **Vehicle:** ISO 8855, origin at the centre of gravity, x forward, y left, z up. Positive
 *   steering angle, yaw rate and lateral force turn or push the car to the left.
 * - **Wheel:** ISO 8855 axes turned by the road-wheel steer angle about the vehicle z axis: x along
 *   the wheel's heading, y to its left.
 *
 * Conversions between the world and vehicle frames live in `src/physics/frames.ts` only.
 */

/** A vector in the frame its field documents. */
export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

/** A unit quaternion. */
export interface Quat {
  x: number;
  y: number;
  z: number;
  w: number;
}

/** Surfaces of the MVP (docs/spec.md, section 4.3). Phase 2 adds more. */
export type SurfaceId = 'dryAsphalt' | 'packedSnow';

/** The car's driver aids. Each can be switched off in drills (docs/spec.md, section 4.5). */
export interface AidSwitches {
  abs: boolean;
  tcs: boolean;
  esc: boolean;
}

/**
 * The driver's input after the input layer's visible smoothing (src/input/), as the physics
 * receives it. The physics never alters it (Product Rule 2).
 */
export interface DriverInput {
  /** Steering wheel position, -1..1, +1 full left (ISO 8855 sign). Dimensionless. */
  steer: number;
  /** Accelerator pedal, 0..1. Dimensionless. */
  throttle: number;
  /** Brake pedal, 0..1. Dimensionless. */
  brake: number;
  /** Handbrake lever. Not used by MVP drills. */
  handbrake: boolean;
  /** Which aids are switched on. */
  aids: AidSwitches;
}

/** Wheel order in every per-wheel array: front left, front right, rear left, rear right. */
export const WHEEL_IDS = ['FL', 'FR', 'RL', 'RR'] as const;
export type WheelId = (typeof WHEEL_IDS)[number];
/** Index of a wheel in per-wheel arrays. */
export const WHEEL_INDEX: Readonly<Record<WheelId, 0 | 1 | 2 | 3>> = { FL: 0, FR: 1, RL: 2, RR: 3 };

/** Four values in wheel order (FL, FR, RL, RR). */
export type PerWheel<T> = readonly [T, T, T, T];

/** One corner: tire, wheel spin and suspension. */
export interface WheelState {
  /** Road-wheel steer angle about the vehicle z axis, rad, +left. Zero at the rear. */
  steerAngle: number;
  /** Wheel spin rate about its axle, rad/s, positive when rolling forward. */
  spinRate: number;
  /** Wheel rotation angle for rendering, rad, wrapped to [0, 2π). */
  spinAngle: number;
  /**
   * Transient longitudinal slip ratio κ' (Pacejka, relaxation length), dimensionless, positive
   * when driving (wheel faster than the road), negative when braking. -1 is a locked wheel.
   */
  slipRatio: number;
  /** Transient slip angle α' (Pacejka, relaxation length), rad, in the wheel frame (ISO 8855). */
  slipAngle: number;
  /** Vertical tire load Fz, N, never negative. Zero when the wheel is off the ground. */
  load: number;
  /** Longitudinal tire force, N, wheel frame x, positive forward. */
  forceLong: number;
  /** Lateral tire force, N, wheel frame y, positive to the left. */
  forceLat: number;
  /**
   * Share of the available friction in use, |F| / (μ(Fz)·Fz), dimensionless, 0..1 (the combined
   * slip model never exceeds the friction ellipse). The HUD grip meter shows it (spec 8.1).
   */
  frictionUse: number;
  /** Suspension compression from full extension, m, positive when compressed. */
  suspensionCompression: number;
  /** Whether the tire touches the ground this step. */
  inContact: boolean;
  /** Surface under the tire; the last one touched when airborne. */
  surface: SurfaceId;
  /** Brake torque applied at this wheel after ABS, TCS and ESC, N·m, never negative. */
  brakeTorque: number;
  /** Drive torque delivered to this wheel by the driveline, N·m, positive forward. */
  driveTorque: number;
}

/** Activity of one aid, for the HUD lights (spec 8.1) and telemetry (spec 8.3). */
export interface AidActivity {
  /** Switched on by the driver or the drill. */
  enabled: boolean;
  /** Intervening this step. */
  active: boolean;
  /** Per wheel: intervening on this wheel this step (wheel order FL, FR, RL, RR). */
  wheels: PerWheel<boolean>;
}

/** ABS modulator phase of one wheel (spec 4.5), for ABS chatter audio and telemetry. */
export type AbsPhase = 'off' | 'build' | 'hold' | 'release';

export interface AidsState {
  abs: AidActivity & {
    /** Modulator phase per wheel. */
    phase: PerWheel<AbsPhase>;
  };
  tcs: AidActivity & {
    /** Engine torque cut, 0..1 (0 no cut, 1 full cut). Dimensionless. */
    torqueCut: number;
  };
  esc: AidActivity & {
    /** Engine torque cut, 0..1. Dimensionless. */
    torqueCut: number;
    /** ESC's own estimate of available friction μ, dimensionless (not the true surface value). */
    frictionEstimate: number;
  };
}

/** Engine and gearbox. */
export interface PowertrainState {
  /** Engine speed, rpm (revolutions per minute). */
  engineRpm: number;
  /** Engine torque output after TCS and ESC cuts, N·m. */
  engineTorque: number;
  /** Current gear: -1 reverse, 0 neutral, 1..6 forward. */
  gear: number;
  /** Launch clutch engagement, 0..1 (1 fully engaged). Dimensionless. */
  clutch: number;
}

/** The complete state of the car after one physics step. */
export interface VehicleState {
  /** Simulation time since the run started, s. */
  time: number;
  /** Number of physics steps since the run started. */
  step: number;

  /** Centre of gravity position, m, world frame. */
  position: Vec3;
  /** Body orientation, world frame. */
  orientation: Quat;
  /** Centre of gravity velocity, m/s, world frame. */
  velocityWorld: Vec3;
  /** Body angular velocity, rad/s, world frame. */
  angularVelocityWorld: Vec3;

  /** Centre of gravity velocity, m/s, vehicle frame (x forward, y left, z up). */
  velocity: Vec3;
  /** Body angular velocity, rad/s, vehicle frame (x roll, y pitch, z yaw; ISO 8855 signs). */
  angularVelocity: Vec3;
  /** Centre of gravity acceleration, m/s², vehicle frame (gravity excluded). */
  acceleration: Vec3;
  /** Speed over the ground, |velocity|, m/s. */
  speed: number;
  /** Heading: yaw angle of the vehicle x axis in the ground plane, rad, +left (counter-clockwise from above). */
  heading: number;
  /** Body slip angle β = atan2(vy, vx), rad, +left; 0 below 1 m/s. */
  bodySlipAngle: number;
  /** Roll angle, rad, ISO 8855 (+ right side down). */
  roll: number;
  /** Pitch angle, rad, ISO 8855 (+ nose down). */
  pitch: number;
  /**
   * Intended yaw rate from the linear bicycle model, r = Vx·δ / (L + K·Vx²), capped at μ·g/Vx with
   * ESC's friction estimate, rad/s, +left. Computed whether or not ESC is on (spec 4.5, 8.2, 8.3).
   */
  yawRateTarget: number;

  /** Steering wheel angle, rad, +left (input steer times the full-lock steering wheel angle). */
  steeringWheelAngle: number;
  /** Mean road-wheel angle of the front axle, rad, +left. */
  roadWheelAngle: number;

  /** Per wheel, in the order FL, FR, RL, RR. */
  wheels: PerWheel<WheelState>;
  /** Axle friction use, the higher of its two wheels' frictionUse, 0..1 (spec 8.2). */
  frontFrictionUse: number;
  /** Axle friction use of the rear axle, 0..1. */
  rearFrictionUse: number;

  powertrain: PowertrainState;
  aids: AidsState;

  /** The input the physics used this step (spec 8.1: steering and pedal display). */
  input: DriverInput;

  /** Whether the body touched a static collider this step (spec 6.3). */
  collision: boolean;
}
