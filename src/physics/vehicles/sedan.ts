/**
 * The MVP's generic sedan (docs/spec.md, section 4.4). Not a real model, no brand.
 *
 * Every value is "(calibration)": a starting value tuned to the validation targets of spec section
 * 11 (W7). "(spec 4.4)" marks a value the spec table sets; "(estimate)" a value this file adds
 * where the spec is silent, with its reasoning.
 */

import { degreesToRadians } from '../units';
import { deriveChassis, type Chassis, type VehicleParams } from './params';

export const SEDAN: Readonly<VehicleParams> = {
  mass: 1450, // kg, with driver (spec 4.4, calibration)
  yawInertia: 2400, // kg·m² (spec 4.4, calibration)
  // (estimate, calibration) Typical of a mid-size sedan; only the roll frequency depends on it.
  rollInertia: 550,
  // (estimate, calibration) m·a·b ≈ 2515 kg·m², a dynamic index near 1 as on most cars (Milliken,
  // Race Car Vehicle Dynamics, 16.4): the front and rear ride modes then barely couple, so each
  // axle rings at its own spec frequency.
  pitchInertia: 2500,

  wheelbase: 2.7, // m (spec 4.4, calibration)
  trackFront: 1.57, // m (spec 4.4, calibration)
  trackRear: 1.56, // m (spec 4.4, calibration)
  cgHeight: 0.55, // m (spec 4.4, calibration)
  frontLoadShare: 0.61, // (spec 4.4, calibration)

  rollingRadius: 0.33, // m, 215/55 R17 (spec 4.4, calibration)
  wheelInertiaFront: 1.2, // kg·m², including the driveline (spec 4.4, calibration)
  wheelInertiaRear: 0.9, // kg·m² (spec 4.4, calibration)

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
  shiftUpRpm: 5800, // (estimate, calibration)
  shiftDownRpm: 1500, // (estimate, calibration)
  drivenAxle: 'front', // open front differential (spec 4.4)

  brakeTorqueMaxFront: 1700, // N·m per wheel (spec 4.4, calibration)
  brakeTorqueMaxRear: 750, // N·m per wheel (spec 4.4, calibration)

  dragArea: 0.65, // m², Cd·A (spec 4.4, calibration)
};

/** The sedan's axle positions, corner hardpoints and suspension rates. */
export const SEDAN_CHASSIS: Readonly<Chassis> = deriveChassis(SEDAN);
