/**
 * Conversions between SI and the non-SI units the app shows or the sources quote (docs/spec.md,
 * section 3). Each name says both units; a variable that holds a non-SI value carries its unit in
 * its name (`speedKmh`, `steerDeg`, `engineRpm`).
 */

const METRES_PER_SECOND_PER_KMH = 1000 / 3600;
const RADIANS_PER_DEGREE = Math.PI / 180;
const RADIANS_PER_SECOND_PER_RPM = (2 * Math.PI) / 60;

/** Speed, km/h to m/s. */
export function kmhToMetresPerSecond(speedKmh: number): number {
  return speedKmh * METRES_PER_SECOND_PER_KMH;
}

/** Speed, m/s to km/h. */
export function metresPerSecondToKmh(speed: number): number {
  return speed / METRES_PER_SECOND_PER_KMH;
}

/** Angle, degrees to rad. */
export function degreesToRadians(angleDeg: number): number {
  return angleDeg * RADIANS_PER_DEGREE;
}

/** Angle, rad to degrees. */
export function radiansToDegrees(angle: number): number {
  return angle / RADIANS_PER_DEGREE;
}

/** Rotation speed, revolutions per minute to rad/s. */
export function rpmToRadiansPerSecond(speedRpm: number): number {
  return speedRpm * RADIANS_PER_SECOND_PER_RPM;
}

/** Rotation speed, rad/s to revolutions per minute. */
export function radiansPerSecondToRpm(rate: number): number {
  return rate / RADIANS_PER_SECOND_PER_RPM;
}

/** Standard gravity used by the physics, m/s² (spec 4.1 and 5). */
export const GRAVITY = 9.81;
