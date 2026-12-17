import { describe, expect, it } from 'vitest';
import { vehicleToWorldVector } from '../physics/frames';
import { DEV_CIRCLE_RADIUS, DEV_CIRCLE_SPEED, circleDriveState } from './devStream';
import { GENERIC_SEDAN_DIMENSIONS } from './sedan';

describe('synthetic circle stream (dev view)', () => {
  it('drives forward along a circle of the stated radius, turning left', () => {
    const dims = GENERIC_SEDAN_DIMENSIONS;
    const dt = 1e-3;
    for (const t of [0, 1.3, 7.9, 20]) {
      const s = circleDriveState(t, 0, dims);
      const next = circleDriveState(t + dt, 0, dims);
      expect(Math.hypot(s.position.x, s.position.z)).toBeCloseTo(DEV_CIRCLE_RADIUS, 9);
      const forward = vehicleToWorldVector(s.orientation, { x: 1, y: 0, z: 0 });
      const vx = (next.position.x - s.position.x) / dt;
      const vz = (next.position.z - s.position.z) / dt;
      expect(vx).toBeCloseTo(DEV_CIRCLE_SPEED * forward.x, 2);
      expect(vz).toBeCloseTo(DEV_CIRCLE_SPEED * forward.z, 2);
      expect(s.velocityWorld.x).toBeCloseTo(vx, 2);
      expect(s.velocityWorld.z).toBeCloseTo(vz, 2);
      expect(s.wheels[0].steerAngle).toBeGreaterThan(0);
      expect(s.wheels[0].spinAngle).toBeGreaterThanOrEqual(0);
      expect(s.wheels[0].spinAngle).toBeLessThan(2 * Math.PI);
    }
  });
});
