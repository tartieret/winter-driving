import { describe, expect, it } from 'vitest';
import { createWheelPair, integrateWheelPair, integrateWheelSpin } from './wheel';

const DT = 0.001; // production step, s (spec 5)
const I = 1.2; // front wheel spin inertia, kg·m² (spec 4.4)

describe('integrateWheelSpin', () => {
  it('accelerates under a net torque with no resistance (semi-implicit Euler)', () => {
    expect(integrateWheelSpin(10, I, 120, 0, DT)).toBeCloseTo(10 + (120 * DT) / I, 12);
  });

  it('slows by the full brake impulse while the wheel keeps turning', () => {
    expect(integrateWheelSpin(10, I, 0, 1200, DT)).toBeCloseTo(10 - (1200 * DT) / I, 12);
    expect(integrateWheelSpin(-10, I, 0, 1200, DT)).toBeCloseTo(-10 + (1200 * DT) / I, 12);
  });

  it('stops a slow wheel at exactly zero and never reverses it', () => {
    for (const spin of [0.5, -0.5, 1e-9, -1e-9]) {
      expect(integrateWheelSpin(spin, I, 0, 1700, DT)).toBe(0);
    }
  });

  it('holds a stopped wheel at zero while the brake exceeds the other torques', () => {
    let spin = 0;
    for (let k = 0; k < 1000; k++) {
      // A tire reaction just under the brake torque, alternating direction: no chatter.
      spin = integrateWheelSpin(spin, I, (k % 2 === 0 ? 1 : -1) * 1699, 1700, DT);
      expect(spin).toBe(0);
    }
  });

  it('turns a braked wheel once the other torques exceed the brake', () => {
    const spin = integrateWheelSpin(0, I, 1000, 400, DT);
    expect(spin).toBeCloseTo((600 * DT) / I, 12);
  });
});

/** Friction conditions of `integrateWheelPair`, checked from the result. */
function checkPair(
  start: [number, number],
  m: [number, number, number],
  torque: [number, number],
  resist: [number, number],
): [number, number] {
  const [m00, m01, m11] = m;
  const pair = createWheelPair();
  pair.spin0 = start[0];
  pair.spin1 = start[1];
  integrateWheelPair(pair, m00, m01, m11, torque[0], torque[1], resist[0], resist[1], DT);
  // Free spin v = ω + dt·M⁻¹·T, and the impulse λ = M·(ω' - v).
  const det = m00 * m11 - m01 * m01;
  const v0 = start[0] + (DT * (m11 * torque[0] - m01 * torque[1])) / det;
  const v1 = start[1] + (DT * (-m01 * torque[0] + m00 * torque[1])) / det;
  const l0 = m00 * (pair.spin0 - v0) + m01 * (pair.spin1 - v1);
  const l1 = m01 * (pair.spin0 - v0) + m11 * (pair.spin1 - v1);
  const spins = [pair.spin0, pair.spin1];
  const impulses = [l0, l1];
  for (let i = 0; i < 2; i++) {
    const w = spins[i] ?? NaN;
    const l = impulses[i] ?? NaN;
    const b = (resist[i] ?? NaN) * DT;
    const tol = 1e-9 * (1 + b);
    expect(Math.abs(l)).toBeLessThanOrEqual(b + tol);
    // Sliding: the impulse is at its bound and opposes the spin.
    if (w !== 0) expect(l * Math.sign(w)).toBeCloseTo(-b, 9);
  }
  return [pair.spin0, pair.spin1];
}

describe('integrateWheelPair', () => {
  it('equals two independent wheels when uncoupled', () => {
    const pair = createWheelPair();
    pair.spin0 = 3;
    pair.spin1 = 0.2;
    integrateWheelPair(pair, I, 0, I, 50, -20, 400, 1700, DT);
    expect(pair.spin0).toBe(integrateWheelSpin(3, I, 50, 400, DT));
    expect(pair.spin1).toBe(integrateWheelSpin(0.2, I, -20, 1700, DT));
  });

  it('stops both wheels at exactly zero when the brakes can', () => {
    const J = 33 / 4; // a quarter of the engine inertia reflected in first gear, kg·m²
    expect(checkPair([0.05, 0.06], [I + J, J, I + J], [10, 10], [1700, 1700])).toEqual([0, 0]);
  });

  it('meets the friction conditions on every wheel, coupled or not', () => {
    // A deterministic spread of cases (no randomness in physics tests).
    let seed = 12345;
    const next = () => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed / 2147483648;
    };
    for (let n = 0; n < 2000; n++) {
      const J = next() < 0.2 ? 0 : 40 * next();
      const s0 = (next() - 0.5) * (next() < 0.3 ? 0.01 : 40);
      const s1 = (next() - 0.5) * (next() < 0.3 ? 0.01 : 40);
      const t0 = (next() - 0.5) * 3000;
      const t1 = (next() - 0.5) * 3000;
      const r0 = next() < 0.2 ? 0 : 2000 * next();
      const r1 = next() < 0.2 ? 0 : 2000 * next();
      checkPair([s0, s1], [I + J / 4, J / 4, I + J / 4], [t0, t1], [r0, r1]);
    }
  });

  it('lets one wheel of the coupled pair stay held while the other turns', () => {
    const J = 33 / 4;
    // Wheel 0 braked hard and at rest, wheel 1 free and driven: only wheel 1 turns.
    const [w0, w1] = checkPair([0, 0], [I + J, J, I + J], [100, 100], [1700, 0]);
    expect(w0).toBe(0);
    expect(w1).toBeGreaterThan(0);
  });
});
