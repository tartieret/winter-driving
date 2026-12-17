import { describe, expect, it } from 'vitest';
import {
  conjugateQuat,
  crossVec3,
  multiplyQuat,
  quatFromAxisAngle,
  rotateVec3,
  rotateVec3Inverse,
  vec3,
} from './math';

describe('math', () => {
  it('cross product is right-handed', () => {
    expect(crossVec3(vec3(1, 0, 0), vec3(0, 1, 0))).toEqual(vec3(0, 0, 1));
  });

  it('a quarter turn about +Z takes +X to +Y', () => {
    const q = quatFromAxisAngle(vec3(0, 0, 1), Math.PI / 2);
    const r = rotateVec3(q, vec3(1, 0, 0));
    expect(r.x).toBeCloseTo(0, 15);
    expect(r.y).toBeCloseTo(1, 15);
    expect(r.z).toBeCloseTo(0, 15);
    const back = rotateVec3Inverse(q, r);
    expect(back.x).toBeCloseTo(1, 15);
    expect(back.y).toBeCloseTo(0, 15);
  });

  it('a·b rotates by b first, then a', () => {
    const a = quatFromAxisAngle(vec3(0, 0, 1), Math.PI / 2); // +X to +Y
    const b = quatFromAxisAngle(vec3(0, 1, 0), Math.PI / 2); // +Z to +X
    const r = rotateVec3(multiplyQuat(a, b), vec3(0, 0, 1));
    expect(r.x).toBeCloseTo(0, 15);
    expect(r.y).toBeCloseTo(1, 15);
    expect(r.z).toBeCloseTo(0, 15);
  });

  it('q·q* is the identity', () => {
    const q = quatFromAxisAngle(vec3(0, 0.6, 0.8), 1.3);
    const p = multiplyQuat(q, conjugateQuat(q));
    expect(p.w).toBeCloseTo(1, 15);
    expect(Math.hypot(p.x, p.y, p.z)).toBeCloseTo(0, 15);
  });
});
