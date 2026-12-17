/**
 * A synthetic snapshot stream for the `?scene` development view: the sedan driving a steady
 * circle, generated without any physics. It only exercises the snapshot buffer, interpolation and
 * cameras until the physics worker and the app shell exist. Not a model of anything: the drill
 * scenes always run the real physics.
 */
import { orientationFromEuler, wrapAngle } from '../physics/frames';
import type { PerWheel, VehicleState, WheelState } from '../physics/types';
import type { SedanDimensions } from './sedan';

/** Circle radius, m, and speed, m/s (about 29 km/h). The car circles to the left. */
export const DEV_CIRCLE_RADIUS = 20;
export const DEV_CIRCLE_SPEED = 8;

/**
 * The synthetic state at simulation time `timeS`: on a circle of radius `DEV_CIRCLE_RADIUS`
 * centred on the world origin, driving counter-clockwise seen from above at `DEV_CIRCLE_SPEED`,
 * the CG at its rest height, wheels rolling and the front wheels steered to the circle's
 * kinematic angle.
 */
export function circleDriveState(timeS: number, step: number, dims: SedanDimensions): VehicleState {
  const radius = DEV_CIRCLE_RADIUS;
  const speed = DEV_CIRCLE_SPEED;
  const yawRate = speed / radius;
  const heading = wrapAngle(yawRate * timeS);
  // Forward is (-sin ψ, 0, -cos ψ) and left (-cos ψ, 0, sin ψ); the centre is `radius` to the left.
  const position = {
    x: radius * Math.cos(heading),
    y: dims.cgHeight,
    z: -radius * Math.sin(heading),
  };
  const steerAngle = Math.atan(dims.wheelbase / radius);
  const spinRate = speed / dims.tireRadius;
  const spinAngle = (spinRate * timeS) % (2 * Math.PI);
  const wheel = (front: boolean): WheelState => ({
    steerAngle: front ? steerAngle : 0,
    spinRate,
    spinAngle,
    slipRatio: 0,
    slipAngle: 0,
    load: 0,
    forceLong: 0,
    forceLat: 0,
    frictionUse: 0,
    suspensionCompression: front ? dims.staticCompressionFront : dims.staticCompressionRear,
    inContact: true,
    surface: 'packedSnow',
    brakeTorque: 0,
    driveTorque: 0,
  });
  const wheels: PerWheel<WheelState> = [wheel(true), wheel(true), wheel(false), wheel(false)];
  const noWheels: PerWheel<boolean> = [false, false, false, false];
  return {
    time: timeS,
    step,
    position,
    orientation: orientationFromEuler(heading, 0, 0),
    velocityWorld: { x: -speed * Math.sin(heading), y: 0, z: -speed * Math.cos(heading) },
    angularVelocityWorld: { x: 0, y: yawRate, z: 0 },
    velocity: { x: speed, y: 0, z: 0 },
    angularVelocity: { x: 0, y: 0, z: yawRate },
    acceleration: { x: 0, y: speed * yawRate, z: 0 },
    speed,
    heading,
    bodySlipAngle: 0,
    roll: 0,
    pitch: 0,
    yawRateTarget: yawRate,
    steeringWheelAngle: steerAngle * 15,
    roadWheelAngle: steerAngle,
    wheels,
    frontFrictionUse: 0,
    rearFrictionUse: 0,
    powertrain: { engineRpm: 1500, engineTorque: 20, gear: 2, clutch: 1 },
    aids: {
      abs: {
        enabled: true,
        active: false,
        wheels: noWheels,
        phase: ['off', 'off', 'off', 'off'],
      },
      tcs: { enabled: true, active: false, wheels: noWheels, torqueCut: 0 },
      esc: { enabled: true, active: false, wheels: noWheels, torqueCut: 0, frictionEstimate: 0.3 },
    },
    input: {
      steer: 0.1,
      throttle: 0.1,
      brake: 0,
      handbrake: false,
      aids: { abs: true, tcs: true, esc: true },
    },
    collision: false,
  };
}
