/**
 * Vehicle parameters (docs/spec.md, section 4.4) and the chassis quantities derived from them.
 *
 * `VehicleParams` holds the numbers a car is described by; `deriveChassis` turns them into what the
 * body and suspension use (axle positions, corner hardpoints, spring, damper and anti-roll bar
 * rates). The drivetrain, brakes and aero fields are read by their own modules.
 *
 * Units are SI (m, s, kg, N, N·m, rad) unless the field name says otherwise (`Rpm`). Positions are
 * in the vehicle frame (ISO 8855: x forward, y left, z up, origin at the centre of gravity).
 */

import type { PerWheel, Vec3 } from '../types';
import { GRAVITY } from '../units';

/**
 * The car body's collision box (docs/spec.md, section 6.3), vehicle frame: what meets cones,
 * stopped cars and guard rails. The wheels meet only the ground, through their rays.
 */
export interface BodyBox {
  /** Centre of the box relative to the centre of gravity, m, vehicle frame. */
  centre: Vec3;
  /** Half the length (x), width (y) and height (z) of the box, m. */
  halfExtents: Vec3;
}

/** One point of the engine's full-throttle torque curve. */
export interface TorquePoint {
  /** Engine speed, rpm. */
  rpm: number;
  /** Full-throttle torque at the crankshaft, N·m. */
  torque: number;
}

/** Everything that describes one car. Every value of the MVP sedan is calibration (spec 4.4). */
export interface VehicleParams {
  // Mass and inertia
  /** Total mass with the driver, kg. All of it is sprung (spec 4.1: no unsprung bodies). */
  mass: number;
  /** Yaw inertia about the vehicle z axis through the centre of gravity, kg·m². */
  yawInertia: number;
  /** Roll inertia about the vehicle x axis through the centre of gravity, kg·m². */
  rollInertia: number;
  /** Pitch inertia about the vehicle y axis through the centre of gravity, kg·m². */
  pitchInertia: number;

  // Geometry
  /** Distance between the front and rear axles, m. */
  wheelbase: number;
  /** Distance between the front tire centrelines, m. */
  trackFront: number;
  /** Distance between the rear tire centrelines, m. */
  trackRear: number;
  /** Centre of gravity height above flat ground, at rest, m. */
  cgHeight: number;
  /** Share of the weight on the front axle at rest, 0..1. Dimensionless. */
  frontLoadShare: number;

  // Wheels
  /** Tire rolling radius, m. */
  rollingRadius: number;
  /**
   * Spin inertia of one front wheel, kg·m²: wheel, tire, hub, brake disc and half-shaft. The
   * engine and gearbox are not in it: the drivetrain reflects `engineInertia` through the engaged
   * gear (times the squared overall ratio), which in first is far larger than the wheel itself.
   */
  wheelInertiaFront: number;
  /** Spin inertia of one rear wheel, kg·m². */
  wheelInertiaRear: number;

  // Tires (transient slip, spec 4.2; src/physics/slip.ts)
  /**
   * Longitudinal carcass stiffness Cc,x, N/m: the tire's fore-aft spring between rim and contact
   * patch. The longitudinal relaxation length is the slip curve's slope over it, so it differs per
   * surface, load and slip (src/physics/slip.ts, `relaxationLengths`).
   */
  tireCarcassStiffnessLong: number;
  /** Lateral carcass stiffness Cc,y, N/m: the same sideways, for the lateral relaxation length. */
  tireCarcassStiffnessLat: number;
  /**
   * Time constant τ of the low-speed damping below 0.5 m/s, s: the tire's damper rate over its
   * spring rate (src/physics/slip.ts, `lowSpeedSlip`).
   */
  lowSpeedSlipDampingTime: number;

  // Suspension
  /** Undamped natural frequency of the front axle in heave, Hz. */
  suspensionFrequencyFront: number;
  /** Undamped natural frequency of the rear axle in heave, Hz. */
  suspensionFrequencyRear: number;
  /** Damping ratio of the front dampers, dimensionless. */
  dampingRatioFront: number;
  /** Damping ratio of the rear dampers, dimensionless. */
  dampingRatioRear: number;
  /** Wheel travel from full droop to the bump stop, m. */
  suspensionTravel: number;
  /** Bump stop rate as a multiple of the corner's spring rate, dimensionless. */
  bumpStopRateFactor: number;
  /** Total roll stiffness of springs and anti-roll bars together, N·m/rad. */
  rollStiffness: number;
  /** Share of the roll stiffness on the front axle, 0..1. Dimensionless. */
  rollStiffnessFrontShare: number;

  // Steering
  /** Steering wheel angle over road-wheel angle, dimensionless. */
  steeringRatio: number;
  /** Largest road-wheel steer angle, rad. */
  maxRoadWheelAngle: number;

  // Engine and gearbox (read by the drivetrain)
  /** Full-throttle torque curve, rpm ascending; linear in between, flat outside. */
  torqueCurve: readonly TorquePoint[];
  /** Idle speed, rpm. */
  idleRpm: number;
  /** Rev limiter, rpm. */
  revLimitRpm: number;
  /** Forward gear ratios, first to top, dimensionless. */
  gearRatios: readonly number[];
  /** Final drive ratio, dimensionless. */
  finalDriveRatio: number;
  /**
   * Automatic gearbox: shift up above this engine speed at full throttle, rpm. The upshift point
   * falls linearly with the throttle to `shiftUpRpmClosedThrottle` with the throttle closed.
   */
  shiftUpRpm: number;
  /**
   * Automatic gearbox: shift down below this engine speed with the throttle closed, rpm. The
   * downshift point rises linearly with the throttle to `shiftDownRpmFullThrottle` (kickdown).
   */
  shiftDownRpm: number;
  /** Automatic gearbox: shift up above this engine speed with the throttle closed, rpm. */
  shiftUpRpmClosedThrottle: number;
  /** Automatic gearbox: shift down below this engine speed at full throttle (kickdown), rpm. */
  shiftDownRpmFullThrottle: number;
  /**
   * Spin inertia of the engine's rotating parts (crankshaft, flywheel, clutch input), kg·m², about
   * the crankshaft. The drivetrain reflects it to the driven wheels through the engaged gear.
   */
  engineInertia: number;
  /** Closed-throttle drag torque of the engine at idle speed, N·m (≥ 0, opposes rotation). */
  engineDragTorqueAtIdle: number;
  /**
   * Closed-throttle drag torque at the rev limiter, N·m (≥ 0). Linear in engine speed between idle
   * and the limiter: engine braking on the driven wheels.
   */
  engineDragTorqueAtRevLimit: number;
  /**
   * Launch clutch (no torque converter, spec 4.4): engine speed at which the clutch starts to take
   * up drive when pulling away with the pedal barely pressed, rpm (raised with the pedal by
   * `clutchLaunchRpmRise`). Below it the clutch transmits nothing.
   */
  clutchEngageRpm: number;
  /**
   * Engine speed at which the launch clutch reaches its full torque capacity, rpm. The capacity
   * rises linearly from 0 at `clutchEngageRpm`; the clutch slips while the torque across it
   * exceeds the capacity and locks once the engine and gearbox input speeds meet.
   */
  clutchLockRpm: number;
  /** Largest torque the launch clutch transmits, N·m, at the crankshaft. */
  clutchTorqueCapacity: number;
  /**
   * Rise of the launch clutch's engagement and lock speeds at full pedal, rpm, linear in the pedal:
   * a gentle launch takes up drive just above idle, a full-throttle launch lets the engine rev
   * toward its torque peak first (an automatic's launch map). Rolling, a locked clutch also holds
   * on the gearbox input speed (`clutchEngageRpm` to `clutchLockRpm`), whatever the pedal; an open
   * one with the engine below the gearbox speed is closed by a rev-match (../drivetrain).
   */
  clutchLaunchRpmRise: number;
  /**
   * Engine speed at which part-throttle torque is the pedal's share of full-throttle torque, rpm.
   * Below it a part-open throttle already gives a larger share (the cylinders fill at low speed),
   * above it a smaller one.
   */
  partThrottleReferenceRpm: number;
  /** Time a gear change takes, s, during which no drive torque reaches the wheels. */
  shiftTime: number;
  /**
   * Shortest time in a gear before the gearbox reverses its last shift, s (a downshift after an
   * upshift or the other way round), unless the engine would fall below the closed-throttle
   * downshift point or past the upshift point. Stops 1-2-1-2 cycling on a steady climb.
   */
  minTimeInGear: number;
  /** Driven axle. The MVP sedan has an open front differential. */
  drivenAxle: 'front' | 'rear';

  // Brakes
  /** Largest brake torque on one front wheel, N·m. */
  brakeTorqueMaxFront: number;
  /** Largest brake torque on one rear wheel, N·m. */
  brakeTorqueMaxRear: number;

  // Aerodynamics
  /** Drag coefficient times frontal area, Cd·A, m². */
  dragArea: number;
}

/** One corner of the suspension, in the vehicle frame. */
export interface CornerSetup {
  /**
   * Top of the suspension axis, m, vehicle frame. The suspension ray starts here and runs along the
   * body's -z axis. It sits where the wheel centre is at full bump, so the ray always starts above
   * the road while the suspension has travel left.
   */
  hardpoint: Vec3;
  /** Ray length from the hardpoint to the road at full droop (zero compression), m. */
  maxLength: number;
  /** Compression at which the bump stop engages, m (the suspension travel). */
  bumpStopCompression: number;
  /** Spring rate at the wheel, N/m. */
  springRate: number;
  /** Damper rate at the wheel, N·s/m. */
  damperRate: number;
  /** Bump stop rate beyond `bumpStopCompression`, N/m. */
  bumpStopRate: number;
  /** Anti-roll bar rate of this corner's axle, N/m of compression difference across the axle. */
  antiRollBarRate: number;
  /** Static load at rest on flat ground, N. */
  staticLoad: number;
  /** Static compression at rest on flat ground, m. */
  staticCompression: number;
}

/** Quantities derived from `VehicleParams` that the body and suspension use. */
export interface Chassis {
  /** Distance from the centre of gravity forward to the front axle, m. */
  cgToFrontAxle: number;
  /** Distance from the centre of gravity back to the rear axle, m. */
  cgToRearAxle: number;
  /** Principal inertias about the vehicle axes (x roll, y pitch, z yaw), kg·m². */
  inertia: Vec3;
  /** Corners in wheel order FL, FR, RL, RR. */
  corners: PerWheel<CornerSetup>;
  /** Roll stiffness of the front springs alone, N·m/rad. */
  springRollStiffnessFront: number;
  /** Roll stiffness of the rear springs alone, N·m/rad. */
  springRollStiffnessRear: number;
}

/**
 * Derives the chassis from the parameters.
 *
 * - Axle positions from the static load share: a = L·(1 - share), b = L·share.
 * - Spring rate per corner from the axle frequency and the corner's static mass:
 *   k = m_corner·(2πf)². The static compression is then g/(2πf)², the same for any mass.
 * - Damper rate c = 2ζ·√(k·m_corner).
 * - Anti-roll bars make up the roll stiffness each axle needs beyond its springs. An axle's spring
 *   roll stiffness is k·t²/2; a bar of rate k_bar (force per metre of compression difference)
 *   adds k_bar·t². Throws if the springs alone already exceed an axle's share.
 * - Hardpoints sit at the wheel centre's height at full bump, so that at rest on flat ground the
 *   centre of gravity is at `cgHeight` with the body level.
 */
export function deriveChassis(p: VehicleParams): Chassis {
  const a = p.wheelbase * (1 - p.frontLoadShare);
  const b = p.wheelbase * p.frontLoadShare;

  const axle = (front: boolean) => {
    const share = front ? p.frontLoadShare : 1 - p.frontLoadShare;
    const frequency = front ? p.suspensionFrequencyFront : p.suspensionFrequencyRear;
    const zeta = front ? p.dampingRatioFront : p.dampingRatioRear;
    const track = front ? p.trackFront : p.trackRear;
    const rollShare = front ? p.rollStiffnessFrontShare : 1 - p.rollStiffnessFrontShare;
    const cornerMass = (p.mass * share) / 2;
    const omega = 2 * Math.PI * frequency;
    const springRate = cornerMass * omega * omega;
    const springRoll = (springRate * track * track) / 2;
    const barRoll = rollShare * p.rollStiffness - springRoll;
    if (barRoll < 0) {
      throw new Error(
        `${front ? 'Front' : 'Rear'} springs give ${springRoll.toFixed(0)} N·m/rad of roll ` +
          `stiffness, more than the axle's share of ${(rollShare * p.rollStiffness).toFixed(0)}.`,
      );
    }
    const staticCompression = GRAVITY / (omega * omega);
    return {
      x: front ? a : -b,
      halfTrack: track / 2,
      cornerMass,
      springRate,
      springRoll,
      damperRate: 2 * zeta * Math.sqrt(springRate * cornerMass),
      antiRollBarRate: barRoll / (track * track),
      staticCompression,
    };
  };

  const corner = (ax: ReturnType<typeof axle>, left: boolean): CornerSetup => {
    // Ray length to the road at rest: wheel radius plus the travel left before the bump stop.
    const staticLength = p.rollingRadius + p.suspensionTravel - ax.staticCompression;
    return {
      hardpoint: { x: ax.x, y: left ? ax.halfTrack : -ax.halfTrack, z: staticLength - p.cgHeight },
      maxLength: p.rollingRadius + p.suspensionTravel,
      bumpStopCompression: p.suspensionTravel,
      springRate: ax.springRate,
      damperRate: ax.damperRate,
      bumpStopRate: p.bumpStopRateFactor * ax.springRate,
      antiRollBarRate: ax.antiRollBarRate,
      staticLoad: ax.cornerMass * GRAVITY,
      staticCompression: ax.staticCompression,
    };
  };

  const front = axle(true);
  const rear = axle(false);
  return {
    cgToFrontAxle: a,
    cgToRearAxle: b,
    inertia: { x: p.rollInertia, y: p.pitchInertia, z: p.yawInertia },
    corners: [corner(front, true), corner(front, false), corner(rear, true), corner(rear, false)],
    springRollStiffnessFront: front.springRoll,
    springRollStiffnessRear: rear.springRoll,
  };
}
