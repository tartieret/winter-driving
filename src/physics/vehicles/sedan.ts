/**
 * The MVP's generic sedan (docs/spec.md, section 4.4). Not a real model, no brand.
 *
 * Every value is "(calibration)": a starting value tuned to the validation targets of spec section
 * 11 (W7). "(spec 4.4)" marks a value the spec table sets; "(estimate)" a value this file adds
 * where the spec is silent, with its reasoning.
 */

import { degreesToRadians } from '../units';
import { deriveChassis, type BodyBox, type Chassis, type VehicleParams } from './params';

export const SEDAN: Readonly<VehicleParams> = {
  mass: 1450, // kg, with driver (spec 4.4, calibration)
  yawInertia: 2400, // kg·m² (spec 4.4, calibration)
  // (estimate, calibration) Typical of a mid-size sedan; only the roll frequency depends on it.
  rollInertia: 550,
  // (estimate, calibration) Below the yaw inertia, as measured on most passenger cars (yaw exceeds
  // pitch by about 5 to 15 %, Heydinger et al., SAE 1999-01-1336). Against m·a·b ≈ 2515 kg·m² the
  // dynamic index is 0.87 (Milliken, Race Car Vehicle Dynamics, 16.4): the ride modes couple only
  // a little, at about 1.43 and 1.68 Hz against the axles' 1.4 and 1.6 Hz.
  pitchInertia: 2200,

  wheelbase: 2.7, // m (spec 4.4, calibration)
  trackFront: 1.57, // m (spec 4.4, calibration)
  trackRear: 1.56, // m (spec 4.4, calibration)
  cgHeight: 0.55, // m (spec 4.4, calibration)
  frontLoadShare: 0.61, // (spec 4.4, calibration)

  rollingRadius: 0.33, // m, 215/55 R17 (spec 4.4, calibration)
  // kg·m² (spec 4.4, calibration). The spec says "incl. driveline", but no single value can hold
  // the engine in every gear: 0.15 kg·m² reflected through 4.46 × 3.32 is about 33 kg·m² at the
  // front axle in first and 0.7 in sixth. So this is the wheel, tire, brake and half-shaft alone,
  // and the drivetrain (#13) adds `engineInertia` reflected through the engaged gear.
  wheelInertiaFront: 1.2,
  wheelInertiaRear: 0.9, // kg·m² (spec 4.4, calibration)

  // (estimate, calibration) Carcass stiffnesses, from which the relaxation lengths follow as the
  // slip stiffness over the carcass stiffness (Pacejka, Tire and Vehicle Dynamics, 3rd ed.,
  // chapter 7; src/physics/slip.ts). Chosen so that on dry asphalt at the static load the zero-slip
  // relaxation lengths sit in the usual passenger tire range (0.1 to 0.3 m long, 0.3 to 0.6 m
  // lateral): σx0 0.20 m front and 0.13 m rear, σy0 0.46 m front and 0.30 m rear. On packed snow
  // (slip curves about 5 times less steep) they are 0.04 and 0.13 m front. The deflection at the
  // friction limit, μ·Fz/Cc, is about 1.0 cm long and 1.6 cm lateral on dry asphalt for a front tire.
  tireCarcassStiffnessLong: 400_000, // N/m
  tireCarcassStiffnessLat: 250_000, // N/m
  // (estimate, calibration) Low-speed damping time τ: a damper of rate τ·Cc beside the carcass
  // spring, the same on every surface (damping ratio about 0.3 for a corner mass on the
  // longitudinal carcass). On a wheel's spin it acts against the equivalent mass I/R², with an
  // explicit decay factor per step of τ·Cc,x·R²·dt/I (0.97 rear at 1 ms, 1.94 at 2 ms, where a
  // free wheel would flip its spin every step); the vehicle integrates it implicitly
  // (../vehicle, ../drivetrain), so it is stable at any step (owner-review R15).
  lowSpeedSlipDampingTime: 0.02,

  suspensionFrequencyFront: 1.4, // Hz (spec 4.4, calibration)
  suspensionFrequencyRear: 1.6, // Hz (spec 4.4, calibration)
  dampingRatioFront: 0.3, // (spec 4.4, calibration)
  dampingRatioRear: 0.3, // (spec 4.4, calibration)
  // (estimate, calibration) Static compression is g/(2πf)², 0.13 m front and 0.10 m rear, so
  // 0.20 m leaves 7 to 10 cm of bump travel.
  suspensionTravel: 0.2,
  // (estimate, calibration) A stiff stop, still stable at the 1 ms step.
  bumpStopRateFactor: 10,
  // (estimate, calibration) Gives a roll gradient near 5°/g, typical of a sedan. The rear springs
  // alone give 35 kN·m/rad, so the 40 % rear share needs at least 87 kN·m/rad in total.
  rollStiffness: 100_000,
  rollStiffnessFrontShare: 0.6, // (spec 4.4, calibration)

  steeringRatio: 15, // (spec 4.4, calibration)
  maxRoadWheelAngle: degreesToRadians(35), // (spec 4.4, calibration)

  // Peak 200 N·m at 4000 rpm and a 6500 rpm limit (spec 4.4, calibration); the shape around the
  // peak is an estimate for a naturally aspirated 2 L engine (calibration).
  torqueCurve: [
    { rpm: 1000, torque: 120 },
    { rpm: 2000, torque: 160 },
    { rpm: 3000, torque: 185 },
    { rpm: 4000, torque: 200 },
    { rpm: 5000, torque: 195 },
    { rpm: 6000, torque: 178 },
    { rpm: 6500, torque: 165 },
  ],
  idleRpm: 800, // (estimate, calibration)
  revLimitRpm: 6500, // (spec 4.4, calibration)
  // (estimate, calibration) A 6-speed automatic (spec 4.4): about 55 km/h at the limiter in first.
  gearRatios: [4.46, 2.51, 1.56, 1.14, 0.85, 0.67],
  finalDriveRatio: 3.32, // (estimate, calibration)
  // Shift schedule (estimate, calibration): up at 3000 rpm with the throttle closed rising to 5800 at
  // full throttle, down at 1500 rpm rising to 3000 (kickdown). Every upshift lands above the
  // downshift point of the new gear at the same throttle, with the largest ratio step (1.78, first
  // to second) and a margin of at least 5 %, so the gearbox never hunts at a steady speed
  // (`validateShiftSchedule` in ../drivetrain checks it; owner-review R12).
  shiftUpRpm: 5800,
  shiftDownRpm: 1500,
  shiftUpRpmClosedThrottle: 3000,
  shiftDownRpmFullThrottle: 3000,
  // (estimate, calibration) Crankshaft, flywheel and clutch of a 2 L four-cylinder.
  engineInertia: 0.15,
  // (estimate, calibration) Friction and pumping losses with the throttle closed, about 8 % of
  // peak torque at idle rising to about 23 % at the limiter.
  engineDragTorqueAtIdle: 15,
  engineDragTorqueAtRevLimit: 45,
  // (estimate, calibration) The launch clutch takes up drive from just above idle and holds full
  // torque by 1800 rpm, so a gentle pull-away stays near 1000 to 1500 rpm.
  clutchEngageRpm: 1000,
  clutchLockRpm: 1800,
  // (estimate, calibration) 1.5 times the peak engine torque: it never slips once locked.
  clutchTorqueCapacity: 300,
  // (estimate, calibration) At full pedal the clutch takes up drive from 3000 rpm, so a full-throttle
  // launch pulls away near 3500 rpm, close to the torque peak; at 0.3 pedal near 1800 rpm.
  clutchLaunchRpmRise: 2000,
  // (estimate, calibration) At 0.3 pedal: about 60 % of full-throttle torque at 1200 rpm, 30 % at
  // 4000 rpm, 22 % at 6000 rpm, as a throttled engine fills its cylinders well only at low speed.
  partThrottleReferenceRpm: 4000,
  // (estimate, calibration) Torque interruption of a conventional automatic's shift.
  shiftTime: 0.3,
  // (estimate, calibration) Long enough to stop 1-2-1-2 cycling on a 7 to 8 % climb at a steady pedal.
  minTimeInGear: 5,
  drivenAxle: 'front', // open front differential (spec 4.4)

  brakeTorqueMaxFront: 1700, // N·m per wheel (spec 4.4, calibration)
  brakeTorqueMaxRear: 750, // N·m per wheel (spec 4.4, calibration)

  dragArea: 0.65, // m², Cd·A (spec 4.4, calibration)
};

/** The sedan's axle positions, corner hardpoints and suspension rates. */
export const SEDAN_CHASSIS: Readonly<Chassis> = deriveChassis(SEDAN);

/**
 * The sedan's body as one box (estimate, calibration; owner-review R22), the outline the renderer
 * draws (src/render/sedan.ts, `buildBody`): 0.95 m of front overhang ahead of the front axle and
 * 1.05 m behind the rear one (4.70 m long), 1.80 m wide, from the sills 0.22 m above the road to
 * the roof at 1.42 m, at rest on flat ground. The mirrors and the rounded corners are left out.
 */
export const SEDAN_BODY_BOX: Readonly<BodyBox> = (() => {
  const frontAxle = SEDAN.wheelbase * (1 - SEDAN.frontLoadShare); // ahead of the CG, m
  const nose = frontAxle + 0.95;
  const tail = frontAxle - SEDAN.wheelbase - 1.05;
  const sill = 0.22 - SEDAN.cgHeight;
  const roof = 1.42 - SEDAN.cgHeight;
  return {
    centre: { x: (nose + tail) / 2, y: 0, z: (sill + roof) / 2 },
    halfExtents: { x: (nose - tail) / 2, y: 1.8 / 2, z: (roof - sill) / 2 },
  };
})();
