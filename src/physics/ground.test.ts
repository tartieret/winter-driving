import { describe, expect, it } from 'vitest';
import { FlatGround, groundHit, PlaneGround } from './ground';

const down = { x: 0, y: -1, z: 0 };

describe('FlatGround', () => {
  it('hits the plane straight below with an upward normal', () => {
    const hit = groundHit();
    const g = new FlatGround(0.5, 'packedSnow');
    expect(g.castRay({ x: 3, y: 2, z: -4 }, down, 2, hit)).toBe(true);
    expect(hit.distance).toBeCloseTo(1.5, 12);
    expect(hit.point).toEqual({ x: 3, y: 0.5, z: -4 });
    expect(hit.normal).toEqual({ x: 0, y: 1, z: 0 });
    expect(hit.surface).toBe('packedSnow');
  });

  it('measures the distance along a slanted ray', () => {
    const hit = groundHit();
    const s = Math.SQRT1_2;
    expect(new FlatGround().castRay({ x: 0, y: 1, z: 0 }, { x: s, y: -s, z: 0 }, 2, hit)).toBe(
      true,
    );
    expect(hit.distance).toBeCloseTo(Math.SQRT2, 12);
    expect(hit.point.x).toBeCloseTo(1, 12);
  });

  it('misses beyond the maximum distance, from below, and when pointing away', () => {
    const hit = groundHit();
    const g = new FlatGround();
    expect(g.castRay({ x: 0, y: 2, z: 0 }, down, 1.9, hit)).toBe(false);
    expect(g.castRay({ x: 0, y: -0.1, z: 0 }, down, 5, hit)).toBe(false);
    expect(g.castRay({ x: 0, y: 1, z: 0 }, { x: 0, y: 1, z: 0 }, 5, hit)).toBe(false);
    expect(g.castRay({ x: 0, y: 1, z: 0 }, { x: 1, y: 0, z: 0 }, 5, hit)).toBe(false);
  });
});

describe('PlaneGround.withGrade', () => {
  it('climbs toward world -Z at the given grade', () => {
    const hit = groundHit();
    const g = PlaneGround.withGrade(0.1);
    expect(g.castRay({ x: 0, y: 5, z: -10 }, down, 10, hit)).toBe(true);
    expect(hit.point.y).toBeCloseTo(1, 12); // 10 m uphill, 10 % grade
    expect(hit.normal.y).toBeCloseTo(1 / Math.hypot(1, 0.1), 12);
    expect(hit.normal.z).toBeCloseTo(0.1 / Math.hypot(1, 0.1), 12);
    expect(g.castRay({ x: 0, y: 5, z: 10 }, down, 10, hit)).toBe(true);
    expect(hit.point.y).toBeCloseTo(-1, 12);
  });
});
