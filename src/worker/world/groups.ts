/**
 * Collision groups of the Rapier world (Rapier's 16-bit membership and filter masks, packed as
 * `membership << 16 | filter`). Two colliders, or a query and a collider, interact only when each
 * one's membership is in the other's filter.
 *
 * - The wheel rays see the ground only: a wheel never rolls onto a cone or a guard rail.
 * - The car's body box sees the objects only: the ground carries the car through its wheels.
 */

export const GROUP_GROUND = 0x0001;
export const GROUP_OBJECT = 0x0002;
export const GROUP_CAR = 0x0004;
export const ALL_GROUPS = 0xffff;

/** Packs a membership and a filter into Rapier's `InteractionGroups`. */
export const collisionGroups = (membership: number, filter: number): number =>
  (membership << 16) | filter;
