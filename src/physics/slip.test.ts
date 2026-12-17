import { describe, expect, it } from 'vitest';
import {
  ALPHA_MAX,
  KAPPA_MAX,
  KAPPA_MIN,
  LOW_SPEED_DAMPING_SPEED,
  createTransientSlip,
  lowSpeedDampingWeight,
  lowSpeedSlip,
  resetTransientSlip,
  stepTransientSlip,
  type TransientSlip,
} from './slip';
import { SURFACES } from './surfaces';
import { computeTireForces, createTireForces } from './tire';
import { GRAVITY } from './units';
import { SEDAN } from './vehicles/sedan';

/** The production step, s (spec 5). */
const DT = 0.001;
const R = SEDAN.rollingRadius;
const SX = SEDAN.relaxationLengthLong;
const SY = SEDAN.relaxationLengthLat;
const TAU = SEDAN.lowSpeedSlipDampingTime;

function inBounds(s: TransientSlip): boolean {
  return (
    Number.isFinite(s.kappa) &&
    Number.isFinite(s.alpha) &&
    s.kappa >= KAPPA_MIN &&
    s.kappa <= KAPPA_MAX &&
    Math.abs(s.alpha) <= ALPHA_MAX
  );
}

describe('stepTransientSlip', () => {
  it('converges to the steady slips, with the WheelState signs', () => {
    const s = createTransientSlip();
    const Vx = 10;
    const Vy = -0.5;
    const omega = (Vx * 1.05) / R; // driving: wheel 5 % faster than the road
    for (let i = 0; i < 2000; i++) stepTransientSlip(s, Vx, Vy, omega, R, SX, SY, DT);
    expect(s.kappa).toBeCloseTo(0.05, 12);
    expect(s.alpha).toBeCloseTo(0.05, 12); // α = -Vy/|Vx|, Pacejka's sign
    // Locked wheel rolling forward: κ = -1.
    for (let i = 0; i < 2000; i++) stepTransientSlip(s, Vx, 0, 0, R, SX, SY, DT);
    expect(s.kappa).toBeCloseTo(-1, 12);
    // Locked wheel rolling backward: κ = +1 (the force still opposes the motion).
    for (let i = 0; i < 2000; i++) stepTransientSlip(s, -Vx, 0, 0, R, SX, SY, DT);
    expect(s.kappa).toBeCloseTo(1, 12);
  });

  it('responds to a step change in slip as a first-order lag over the relaxation length', () => {
    for (const Vx of [0.5, 5, 30]) {
      const s = createTransientSlip();
      const kappaSteady = 0.1;
      const alphaSteady = 0.05;
      const omega = (Vx * (1 + kappaSteady)) / R;
      const Vy = -alphaSteady * Vx;
      let distance = 0;
      let at63Long = NaN;
      let at63Lat = NaN;
      for (let i = 0; i < 400_000 && distance < 5 * SY; i++) {
        stepTransientSlip(s, Vx, Vy, omega, R, SX, SY, DT);
        distance += Vx * DT;
        // Exact first-order response, κ'(d) = κss·(1 - e^(-d/σ)), at every step.
        expect(s.kappa).toBeCloseTo(kappaSteady * (1 - Math.exp(-distance / SX)), 12);
        expect(s.alpha).toBeCloseTo(alphaSteady * (1 - Math.exp(-distance / SY)), 12);
        if (Number.isNaN(at63Long) && s.kappa >= kappaSteady * (1 - Math.exp(-1))) {
          at63Long = distance;
        }
        if (Number.isNaN(at63Lat) && s.alpha >= alphaSteady * (1 - Math.exp(-1))) {
          at63Lat = distance;
        }
      }
      // 63 % of the step after one relaxation length, whatever the speed (to one step's travel).
      expect(Math.abs(at63Long - SX)).toBeLessThanOrEqual(Vx * DT + 1e-12);
      expect(Math.abs(at63Lat - SY)).toBeLessThanOrEqual(Vx * DT + 1e-12);
    }
  });

  it('stays bounded and finite at 0 m/s', () => {
    const s = createTransientSlip();
    // At rest with nothing moving the states hold (an undeflected or deflected tire stays put).
    s.kappa = 0.03;
    s.alpha = -0.02;
    for (let i = 0; i < 1000; i++) stepTransientSlip(s, 0, 0, 0, R, SX, SY, DT);
    expect(s).toEqual({ kappa: 0.03, alpha: -0.02 });
    // Wheel spin and a sideways slide at zero forward speed: steady slips are infinite, the
    // states stop at their bounds.
    for (let i = 0; i < 10_000; i++) {
      stepTransientSlip(s, 0, 2, 20, R, SX, SY, DT);
      expect(inBounds(s)).toBe(true);
    }
    expect(s.kappa).toBe(KAPPA_MAX);
    expect(s.alpha).toBe(-ALPHA_MAX);
    for (let i = 0; i < 10_000; i++) stepTransientSlip(s, 0, -2, -20, R, SX, SY, DT);
    expect(s.kappa).toBe(KAPPA_MIN);
    expect(s.alpha).toBe(ALPHA_MAX);
  });

  it('stays bounded and finite when the wheel reverses', () => {
    for (const wheel of ['rolling', 'locked', 'spinning'] as const) {
      const s = createTransientSlip();
      // Vx sweeps from +5 to -5 m/s and back, crossing 0 exactly, with some lateral slide.
      const n = 20_000;
      for (let i = 0; i <= 2 * n; i++) {
        const Vx = 5 * Math.cos((Math.PI * i) / n);
        const omega = wheel === 'rolling' ? Vx / R : wheel === 'locked' ? 0 : 30;
        stepTransientSlip(s, Vx, 0.3 * Vx + 0.1, omega, R, SX, SY, DT);
        expect(inBounds(s)).toBe(true);
        if (wheel === 'rolling') expect(Math.abs(s.kappa)).toBeLessThan(1e-12);
      }
    }
  });

  it('is deterministic and writes into the caller-owned object', () => {
    const run = () => {
      const s = createTransientSlip();
      const trace: number[] = [];
      for (let i = 0; i < 5000; i++) {
        const Vx = 3 * Math.sin(i * 0.003) + 0.2;
        const out = stepTransientSlip(s, Vx, Math.cos(i * 0.01), (Vx + 0.4) / R, R, SX, SY, DT);
        expect(out).toBe(s);
        trace.push(s.kappa, s.alpha);
      }
      return trace;
    };
    expect(run()).toEqual(run());
  });

  it('rejects a relaxation length or step that is not positive', () => {
    const s = createTransientSlip();
    expect(() => stepTransientSlip(s, 1, 0, 0, R, 0, SY, DT)).toThrow(RangeError);
    expect(() => stepTransientSlip(s, 1, 0, 0, R, SX, -1, DT)).toThrow(RangeError);
    expect(() => stepTransientSlip(s, 1, 0, 0, R, SX, SY, NaN)).toThrow(RangeError);
  });

  it('does not hide a non-finite input', () => {
    const s = stepTransientSlip(createTransientSlip(), NaN, 0, 0, R, SX, SY, DT);
    expect(Number.isNaN(s.kappa)).toBe(true);
  });

  it('resets to an undeflected tire', () => {
    const s = { kappa: 0.4, alpha: 0.1 };
    expect(resetTransientSlip(s)).toBe(s);
    expect(s).toEqual({ kappa: 0, alpha: 0 });
  });
});

describe('lowSpeedDampingWeight', () => {
  it('is 1 at rest, fades smoothly and is 0 from 0.5 m/s up', () => {
    expect(lowSpeedDampingWeight(0)).toBe(1);
    expect(lowSpeedDampingWeight(0.25)).toBeCloseTo(0.5, 12);
    expect(lowSpeedDampingWeight(-0.25)).toBeCloseTo(0.5, 12);
    expect(lowSpeedDampingWeight(LOW_SPEED_DAMPING_SPEED)).toBe(0);
    expect(lowSpeedDampingWeight(10)).toBe(0);
    let previous = 1;
    for (let v = 0; v <= 0.5; v += 0.001) {
      const w = lowSpeedDampingWeight(v);
      expect(w).toBeLessThanOrEqual(previous);
      previous = w;
    }
  });
});

describe('lowSpeedSlip', () => {
  it('equals the states from 0.5 m/s up and adds damping below', () => {
    const s = { kappa: 0.02, alpha: -0.01 };
    const out = createTransientSlip();
    expect(lowSpeedSlip(s, 0.5, 0.3, 0, R, SX, SY, TAU, out)).toBe(out);
    expect(out).toEqual(s);
    // At rest, a locked wheel moving forward at 1 mm/s gets a slip that pushes back on it.
    lowSpeedSlip(s, 0.001, 0.001, 0, R, SX, SY, TAU, out);
    expect(out.kappa).toBeCloseTo(0.02 - (TAU / SX) * 0.001 * lowSpeedDampingWeight(0.001), 15);
    expect(out.alpha).toBeCloseTo(-0.01 - (TAU / SY) * 0.001 * lowSpeedDampingWeight(0.001), 15);
    expect(s).toEqual({ kappa: 0.02, alpha: -0.01 }); // pure: the states are not touched
  });

  it('stays within the state bounds', () => {
    const out = createTransientSlip();
    lowSpeedSlip({ kappa: KAPPA_MAX, alpha: ALPHA_MAX }, 0, -100, 1e4, R, SX, SY, TAU, out);
    expect(out).toEqual({ kappa: KAPPA_MAX, alpha: ALPHA_MAX });
    lowSpeedSlip({ kappa: KAPPA_MIN, alpha: -ALPHA_MAX }, 0, 100, -1e4, R, SX, SY, TAU, out);
    expect(out).toEqual({ kappa: KAPPA_MIN, alpha: -ALPHA_MAX });
  });
});

/**
 * A wheel on the road whose hub is held still, set spinning: the tire winds up like a spring and
 * must bring the wheel to rest without chattering, with an explicit (semi-implicit Euler) spin
 * update at the production step and no drivetrain inertia (a wheel in neutral, the worst case).
 * The doubled load stands for weight transfer under hard braking, which stiffens the tire.
 */
describe('a single wheel at rest on the road', () => {
  for (const surfaceId of ['dryAsphalt', 'packedSnow'] as const) {
    const front = (SEDAN.mass * SEDAN.frontLoadShare * GRAVITY) / 2;
    const rear = (SEDAN.mass * (1 - SEDAN.frontLoadShare) * GRAVITY) / 2;
    for (const [name, inertia, Fz, Fz0] of [
      ['front', SEDAN.wheelInertiaFront, front, front],
      ['rear', SEDAN.wheelInertiaRear, rear, rear],
      ['front, doubled load', SEDAN.wheelInertiaFront, 2 * front, front],
    ] as const) {
      it(`settles without oscillating (${surfaceId}, ${name} wheel)`, () => {
        const surface = SURFACES[surfaceId];
        const slip = createTransientSlip();
        const damped = createTransientSlip();
        const forces = createTireForces();
        let omega = 1; // rad/s, 0.33 m/s at the tread
        let signChanges = 0;
        for (let i = 0; i < 2000; i++) {
          stepTransientSlip(slip, 0, 0, omega, R, SX, SY, DT);
          lowSpeedSlip(slip, 0, 0, omega, R, SX, SY, TAU, damped);
          computeTireForces(surface, Fz, Fz0, damped.kappa, damped.alpha, forces);
          const next = omega - (DT * R * forces.fx) / inertia;
          if (next * omega < 0 && Math.abs(omega) > 1e-4) signChanges++;
          omega = next;
          expect(Number.isFinite(omega)).toBe(true);
        }
        expect(Math.abs(omega)).toBeLessThan(1e-6);
        // Well damped: at most two zero crossings, no step-to-step chatter.
        expect(signChanges).toBeLessThanOrEqual(2);
      });
    }
  }
});

/**
 * A quarter car braked on an 8 % grade of packed snow (the setting of V12, whose full check is
 * #24): the corner mass of the front wheel, its inertia, half pedal (brake 0.5), semi-implicit
 * Euler at 1 ms. x and v point uphill; the car faces uphill.
 */
function brakedOnSlope(dampingTime: number, seconds: number) {
  const m = (SEDAN.mass * SEDAN.frontLoadShare) / 2;
  const inertia = SEDAN.wheelInertiaFront;
  const theta = Math.atan(0.08);
  const Fz = m * GRAVITY * Math.cos(theta);
  const brakeTorque = 0.5 * SEDAN.brakeTorqueMaxFront;
  const surface = SURFACES.packedSnow;
  const slip = createTransientSlip();
  const damped = createTransientSlip();
  const forces = createTireForces();
  let x = 0;
  let v = 0;
  let omega = 0;
  let maxDrift = 0;
  let maxSpeed = 0;
  let maxSpeedAfter3s = 0;
  const steps = Math.round(seconds / DT);
  for (let i = 0; i < steps; i++) {
    stepTransientSlip(slip, v, 0, omega, R, SX, SY, DT);
    lowSpeedSlip(slip, v, 0, omega, R, SX, SY, dampingTime, damped);
    computeTireForces(surface, Fz, Fz, damped.kappa, damped.alpha, forces);
    // Wheel: the tire force's torque, then the brake as a friction torque that can hold it still.
    const free = omega - (DT * R * forces.fx) / inertia;
    const brakeStep = (DT * brakeTorque) / inertia;
    omega = Math.abs(free) <= brakeStep ? 0 : free - Math.sign(free) * brakeStep;
    v += (DT * (forces.fx - m * GRAVITY * Math.sin(theta))) / m;
    x += DT * v;
    maxDrift = Math.max(maxDrift, Math.abs(x));
    maxSpeed = Math.max(maxSpeed, Math.abs(v));
    if (i * DT >= 3) maxSpeedAfter3s = Math.max(maxSpeedAfter3s, Math.abs(v));
  }
  return { x, v, maxDrift, maxSpeed, maxSpeedAfter3s };
}

describe('a braked quarter car on an 8 % snow grade', () => {
  it('holds still: drift under 1 cm, and under 1 mm/s once settled (V12 setting)', () => {
    const r = brakedOnSlope(TAU, 60);
    expect(r.maxDrift).toBeLessThan(0.01);
    // Released from rest with an undeflected tire, the car first sags onto its tires (a few
    // cm/s for a fraction of a second), then settles.
    expect(r.maxSpeed).toBeLessThan(0.06);
    expect(r.maxSpeedAfter3s).toBeLessThan(0.001);
    expect(Math.abs(r.v)).toBeLessThan(1e-6);
  });

  it('keeps rocking on its tires without the low-speed damping', () => {
    const r = brakedOnSlope(0, 10);
    expect(r.maxSpeedAfter3s).toBeGreaterThan(0.001);
  });
});
