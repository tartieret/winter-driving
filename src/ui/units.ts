/**
 * Display units the driver can choose (settings). The physics stays in SI (m/s); only the readouts
 * convert.
 */

import { metresPerSecondToKmh } from '../physics/units';

/** Speed units offered in the settings: kilometres per hour (BC's unit, the default) or miles per hour. */
export const SPEED_UNITS = ['kmh', 'mph'] as const;
export type SpeedUnit = (typeof SPEED_UNITS)[number];
export const DEFAULT_SPEED_UNIT: SpeedUnit = 'kmh';

/** Kilometres in a mile (international mile, exact). */
const KM_PER_MILE = 1.609344;

/** Parses a stored unit name; anything else gives undefined. */
export function parseSpeedUnit(value: unknown): SpeedUnit | undefined {
  return SPEED_UNITS.find((u) => u === value);
}

/** A speed, m/s, in the chosen unit. */
export function speedInUnit(speed: number, unit: SpeedUnit): number {
  const kmh = metresPerSecondToKmh(speed);
  return unit === 'kmh' ? kmh : kmh / KM_PER_MILE;
}
