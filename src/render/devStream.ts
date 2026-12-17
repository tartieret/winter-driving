/**
 * A synthetic snapshot stream for the `?scene` development view: the sedan driving a steady
 * circle, or along a scenario road, generated without any physics. It only exercises the snapshot buffer, interpolation and
 * cameras until the physics worker and the app shell exist. Not a model of anything: the drill
 * scenes always run the real physics.
 */
import { orientationFromEuler, wrapAngle } from '../physics/frames';
import type { PerWheel, VehicleState, WheelState } from '../physics/types';
import { type RoadGeometry, roadSurfacePoint, sampleRoad } from '../scenarios/geometry';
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

/**
 * The synthetic state at simulation time `timeS`: driving along `road` at `DEV_CIRCLE_SPEED`,
 * `offset` m left of the centreline, from `startStation` to the road's end, then again from
 * `startStation`. The body follows the road's heading, grade and bank, the CG `cgHeight` above
 * the surface, the front wheels steered to the road's kinematic angle.
 */
export function roadDriveState(
  timeS: number,
  step: number,
  dims: SedanDimensions,
  road: RoadGeometry,
  startStation: number,
  offset: number,
): VehicleState {
  const speed = DEV_CIRCLE_SPEED;
  const span = Math.max(road.length - startStation, 1);
  const sample = sampleRoad(road, startStation + ((speed * timeS) % span));
  const point = roadSurfacePoint(sample, offset);
  const heading = wrapAngle(sample.heading);
  const pitch = -Math.atan(sample.grade);
  const roll = -sample.bank;
  const yawRate = speed * sample.curvature;
  const steerAngle = Math.atan(dims.wheelbase * sample.curvature);
  const base = circleDriveState(timeS, step, dims);
  const wheels = base.wheels.map((wheel, i) => ({
    ...wheel,
    steerAngle: i < 2 ? steerAngle : 0,
  })) as unknown as PerWheel<WheelState>;
  return {
    ...base,
    position: { x: point.x, y: point.y + dims.cgHeight, z: point.z },
    orientation: orientationFromEuler(heading, pitch, roll),
    velocityWorld: {
      x: -speed * Math.sin(heading),
      y: speed * sample.grade,
      z: -speed * Math.cos(heading),
    },
    angularVelocityWorld: { x: 0, y: yawRate, z: 0 },
    angularVelocity: { x: 0, y: 0, z: yawRate },
    acceleration: { x: 0, y: speed * yawRate, z: 0 },
    heading,
    roll,
    pitch,
    yawRateTarget: yawRate,
    steeringWheelAngle: steerAngle * 15,
    roadWheelAngle: steerAngle,
    wheels,
  };
}
