import { describe, expect, it } from 'vitest';
import {
  ALPHA_MAX,
  KAPPA_MAX,
  KAPPA_MIN,
  LOW_SPEED_DAMPING_SPEED,
  SIGMA_MIN,
  carryCarcassDeflection,
  createRelaxationLengths,
  createTransientSlip,
  lowSpeedDampingWeight,
  lowSpeedSlip,
  lowSpeedSpinDampingRate,
  magicFormulaSlope,
  relaxationLengths,
  resetTransientSlip,
  stepTireSlip,
  stepTransientSlip,
  type RelaxationLengths,
  type TransientSlip,
} from './slip';
import { SURFACES, magicFormula, type SurfaceParams } from './surfaces';
import { computeTireForces, createTireForces, frictionCoefficient } from './tire';
import { GRAVITY } from './units';
import { SEDAN } from './vehicles/sedan';

/** The production step, s (spec 5). */
const DT = 0.001;
const R = SEDAN.rollingRadius;
/** Fixed relaxation lengths for the linear core, m (typical dry-asphalt values). */
const SX = 0.2;
const SY = 0.4;
const CX = SEDAN.tireCarcassStiffnessLong;
const CY = SEDAN.tireCarcassStiffnessLat;
const TAU = SEDAN.lowSpeedSlipDampingTime;
const FZ_FRONT = (SEDAN.mass * SEDAN.frontLoadShare * GRAVITY) / 2;
const FZ_REAR = (SEDAN.mass * (1 - SEDAN.frontLoadShare) * GRAVITY) / 2;

/** Zero-slip relaxation lengths at a load, as `lowSpeedSlip` takes them. */
function lengthsAt(surface: SurfaceParams, Fz: number): RelaxationLengths {
  return relaxationLengths(
    surface,
    Fz,
    Fz,
    CX,
    CY,
    createTransientSlip(),
    createRelaxationLengths(),
  );
}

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

describe('relaxationLengths', () => {
  it('derives σ from the slip stiffness over the carcass stiffness, per surface and load', () => {
    for (const surface of Object.values(SURFACES)) {
      for (const Fz of [FZ_FRONT, FZ_REAR, 2 * FZ_FRONT]) {
        const L = relaxationLengths(
          surface,
          Fz,
          FZ_FRONT,
          CX,
          CY,
          createTransientSlip(),
          createRelaxationLengths(),
        );
        const D = frictionCoefficient(surface, Fz, FZ_FRONT) * Fz;
        const lon = surface.longitudinal;
        const lat = surface.lateral;
        expect(L.sigmaX0).toBeCloseTo((lon.B * lon.C * D) / CX, 12);
        expect(L.sigmaY0).toBeCloseTo((lat.B * lat.C * D) / CY, 12);
        // At zero slip the current lengths are the zero-slip ones.
        expect(L.sigmaX).toBeCloseTo(L.sigmaX0, 12);
        expect(L.sigmaY).toBeCloseTo(L.sigmaY0, 12);
      }
    }
    // The sedan's front tire at its static load (the values sedan.ts quotes).
    const dry = lengthsAt(SURFACES.dryAsphalt, FZ_FRONT);
    const snow = lengthsAt(SURFACES.packedSnow, FZ_FRONT);
    const dryRear = lengthsAt(SURFACES.dryAsphalt, FZ_REAR);
    expect(dry.sigmaX0).toBeCloseTo(0.2, 2);
    expect(dry.sigmaY0).toBeCloseTo(0.46, 2);
    expect(dryRear.sigmaX0).toBeCloseTo(0.13, 2);
    expect(dryRear.sigmaY0).toBeCloseTo(0.3, 2);
    expect(snow.sigmaX0).toBeCloseTo(0.04, 2);
    expect(snow.sigmaY0).toBeCloseTo(0.13, 2);
  });

  it('falls with slip to the floor at the peak (the contact patch slides)', () => {
    for (const surface of Object.values(SURFACES)) {
      const kp = surface.longitudinalPeakSlip;
      const ap = surface.lateralPeakSlipAngle;
      const L = createRelaxationLengths();
      let previousX = Infinity;
      let previousY = Infinity;
      for (let r = 0; r <= 1; r += 0.05) {
        // Combined slip along a 45° direction in normalised slip.
        relaxationLengths(
          surface,
          FZ_FRONT,
          FZ_FRONT,
          CX,
          CY,
          { kappa: r * kp * Math.SQRT1_2, alpha: r * ap * Math.SQRT1_2 },
          L,
        );
        expect(L.sigmaX).toBeLessThanOrEqual(previousX + 1e-12);
        expect(L.sigmaY).toBeLessThanOrEqual(previousY + 1e-12);
        previousX = L.sigmaX;
        previousY = L.sigmaY;
      }
      relaxationLengths(surface, FZ_FRONT, FZ_FRONT, CX, CY, { kappa: -1, alpha: 0 }, L);
      expect(L.sigmaX).toBe(SIGMA_MIN);
      relaxationLengths(surface, FZ_FRONT, FZ_FRONT, CX, CY, { kappa: 0, alpha: ap }, L);
      expect(L.sigmaY).toBeLessThan(SIGMA_MIN * 1.001);
    }
  });

  it('matches the Magic Formula slope', () => {
    const shape = SURFACES.packedSnow.longitudinal;
    for (const x of [0, 0.05, 0.2, 0.31, 0.6, 1]) {
      const h = 1e-6;
      const numeric =
        (magicFormula(x + h, shape.B, shape.C, 1, shape.E) -
          magicFormula(x - h, shape.B, shape.C, 1, shape.E)) /
        (2 * h);
      expect(magicFormulaSlope(x, shape)).toBeCloseTo(numeric, 6);
    }
  });
});

describe('stepTireSlip', () => {
  it('lags a small slip over the zero-slip relaxation length, on each surface', () => {
    for (const surface of Object.values(SURFACES)) {
      const L0 = lengthsAt(surface, FZ_FRONT);
      const s = createTransientSlip();
      const L = createRelaxationLengths();
      const Vx = 10;
      const kappaSteady = 0.002; // far below the peak: the curve is nearly linear
      const omega = (Vx * (1 + kappaSteady)) / R;
      let distance = 0;
      while (distance < L0.sigmaX0) {
        stepTireSlip(s, Vx, 0, omega, R, surface, FZ_FRONT, FZ_FRONT, CX, CY, DT, L);
        distance += Vx * DT;
      }
      // The first-order lag over the zero-slip relaxation length (about 63 % after σx0), to the
      // curve's slight bend at this slip.
      expect(s.kappa / kappaSteady).toBeCloseTo(1 - Math.exp(-distance / L0.sigmaX0), 2);
    }
  });

  it('reaches the sliding slips at speed (a locked wheel gives the locked-wheel force)', () => {
    for (const surface of Object.values(SURFACES)) {
      const s = createTransientSlip();
      const L = createRelaxationLengths();
      for (let i = 0; i < 200; i++) {
        stepTireSlip(s, 20, -20 * Math.tan(0.5), 0, R, surface, FZ_FRONT, FZ_FRONT, CX, CY, DT, L);
      }
      expect(s.kappa).toBeCloseTo(-1, 9);
      expect(s.alpha).toBeCloseTo(Math.tan(0.5), 9);
    }
  });

  it('never stores more force than the friction limit, and unloads it continuously', () => {
    for (const surface of Object.values(SURFACES)) {
      const s = createTransientSlip();
      const L = createRelaxationLengths();
      const forces = createTireForces();
      const D = frictionCoefficient(surface, FZ_FRONT, FZ_FRONT) * FZ_FRONT;
      // A locked wheel dragged forward at 1 cm/s for 5 s (5 cm), then pushed back.
      for (let i = 0; i < 5000; i++) {
        stepTireSlip(s, 0.01, 0, 0, R, surface, FZ_FRONT, FZ_FRONT, CX, CY, DT, L);
        computeTireForces(surface, FZ_FRONT, FZ_FRONT, s.kappa, s.alpha, forces);
        expect(Math.abs(forces.fx)).toBeLessThanOrEqual(D * (1 + 1e-12));
      }
      expect(s.kappa).toBeCloseTo(KAPPA_MIN, 6); // sliding
      let previous = forces.fx;
      let travel = 0;
      for (let i = 0; i < 5000 && s.kappa < 0; i++) {
        stepTireSlip(s, -0.01, 0, 0, R, surface, FZ_FRONT, FZ_FRONT, CX, CY, DT, L);
        computeTireForces(surface, FZ_FRONT, FZ_FRONT, s.kappa, s.alpha, forces);
        // No jump when the slide ends: the carcass unloads from the force it held.
        expect(Math.abs(forces.fx - previous)).toBeLessThan(0.02 * D);
        previous = forces.fx;
        travel += 0.01 * DT;
      }
      // The carcass gave back its deflection at the sliding force, |F|/Cc, not a whole slide.
      computeTireForces(surface, FZ_FRONT, FZ_FRONT, -1, 0, forces);
      expect(travel).toBeLessThan((1.05 * Math.abs(forces.fx)) / CX + 0.01 * DT);
    }
  });

  it('unloads a combined slide in the direction s moves, with the current relaxation lengths', () => {
    // A combined slide on snow (s = √2, past the peak) where the motion spins the wheel up
    // (κ' toward one peak) and swings the slip angle back hard (α' toward minus two peaks). Past
    // the peak both current lengths are at the floor, so s falls: the carcass unloads. Weighted by
    // the zero-slip lengths instead (σy0 about three times σx0 on snow), the same motion reads as
    // loading and the slide would go on (the case the #14 review fixed).
    const surface = SURFACES.packedSnow;
    const kappaPeak = surface.longitudinalPeakSlip;
    const alphaPeak = surface.lateralPeakSlipAngle;
    const s: TransientSlip = { kappa: kappaPeak, alpha: alphaPeak };
    const L = relaxationLengths(surface, FZ_FRONT, FZ_FRONT, CX, CY, s, createRelaxationLengths());
    expect(L.sigmaX).toBe(SIGMA_MIN);
    expect(L.sigmaY).toBe(SIGMA_MIN);
    const Vx = 1;
    const ux = kappaPeak * Vx; // ω·R - Vx
    const uy = -2 * alphaPeak * Vx; // -Vy
    const rate = (sx: number, sy: number) => ux / (sx * kappaPeak) + uy / (sy * alphaPeak);
    expect(rate(L.sigmaX, L.sigmaY)).toBeLessThan(0); // current lengths: unloading
    expect(rate(L.sigmaX0, L.sigmaY0)).toBeGreaterThan(0); // zero-slip lengths: loading
    stepTireSlip(s, Vx, -uy, (Vx + ux) / R, R, surface, FZ_FRONT, FZ_FRONT, CX, CY, DT, L);
    // Unloaded onto the rising side: both states scaled back together, then relaxed 1 mm over the
    // rising-side lengths. A slide left alone would keep κ' at its peak (κ' already equals the
    // kinematic slip) and only swing α' over the 2 mm floor length.
    expect(s.kappa).toBeLessThan(0.9 * kappaPeak);
    expect(Math.hypot(s.kappa / kappaPeak, s.alpha / alphaPeak)).toBeLessThanOrEqual(1);
  });

  it('zeroes the states off the ground, and is deterministic and allocation-free', () => {
    const s = { kappa: 0.1, alpha: 0.1 };
    const L = createRelaxationLengths();
    expect(stepTireSlip(s, 5, 0, 0, R, SURFACES.packedSnow, 0, FZ_FRONT, CX, CY, DT, L)).toBe(s);
    expect(s).toEqual({ kappa: 0, alpha: 0 });
    const run = () => {
      const st = createTransientSlip();
      const trace: number[] = [];
      for (let i = 0; i < 5000; i++) {
        const Vx = 3 * Math.sin(i * 0.003) + 0.2;
        stepTireSlip(
          st,
          Vx,
          Math.cos(i * 0.01),
          (Vx + 0.4) / R,
          R,
          SURFACES.packedSnow,
          FZ_FRONT,
          FZ_FRONT,
          CX,
          CY,
          DT,
          L,
        );
        trace.push(st.kappa, st.alpha);
      }
      return trace;
    };
    expect(run()).toEqual(run());
    expect(() =>
      stepTireSlip(s, 1, 0, 0, R, SURFACES.packedSnow, FZ_FRONT, FZ_FRONT, 0, CY, DT, L),
    ).toThrow(RangeError);
    const nan = stepTireSlip(
      createTransientSlip(),
      NaN,
      0,
      0,
      R,
      SURFACES.packedSnow,
      FZ_FRONT,
      FZ_FRONT,
      CX,
      CY,
      DT,
      L,
    );
    expect(Number.isNaN(nan.kappa)).toBe(true);
  });
});

describe('lowSpeedSlip', () => {
  const surface = SURFACES.dryAsphalt;
  const L = lengthsAt(surface, FZ_FRONT);

  it('equals the states from 0.5 m/s up and adds damping below', () => {
    const s = { kappa: 0.02, alpha: -0.01 };
    const out = createTransientSlip();
    expect(lowSpeedSlip(s, 0.5, 0.3, 0, R, surface, L, TAU, out)).toBe(out);
    expect(out).toEqual(s);
    // At rest, a locked wheel moving forward at 1 mm/s gets a slip that pushes back on it.
    lowSpeedSlip(s, 0.001, 0.001, 0, R, surface, L, TAU, out);
    const w = lowSpeedDampingWeight(0.001);
    expect(out.kappa).toBeCloseTo(0.02 - (TAU / L.sigmaX0) * 0.001 * w, 15);
    expect(out.alpha).toBeCloseTo(-0.01 - (TAU / L.sigmaY0) * 0.001 * w, 15);
    expect(s).toEqual({ kappa: 0.02, alpha: -0.01 }); // pure: the states are not touched
  });

  it('is a damper of rate τ·Cc on every surface', () => {
    for (const surf of Object.values(SURFACES)) {
      const L0 = lengthsAt(surf, FZ_FRONT);
      const forces = createTireForces();
      const out = createTransientSlip();
      const v = 1e-4; // m/s, tiny so the curve is linear
      lowSpeedSlip(createTransientSlip(), v, 0, 0, R, surf, L0, TAU, out);
      computeTireForces(surf, FZ_FRONT, FZ_FRONT, out.kappa, out.alpha, forces);
      expect(-forces.fx / v).toBeCloseTo(TAU * CX, -1);
    }
  });

  it('never pushes the slip past the peak, and stays within the state bounds', () => {
    const out = createTransientSlip();
    lowSpeedSlip({ kappa: 0, alpha: 0 }, 0.4, 0, 0, R, surface, L, 10, out);
    expect(out.kappa).toBeCloseTo(-surface.longitudinalPeakSlip, 12);
    // Already sliding: the damping does not add slip.
    lowSpeedSlip({ kappa: -1, alpha: 0 }, 0.4, 0, 0, R, surface, L, 10, out);
    expect(out.kappa).toBeCloseTo(-1, 12);
    lowSpeedSlip({ kappa: KAPPA_MAX, alpha: ALPHA_MAX }, 0, -100, 1e4, R, surface, L, TAU, out);
    expect(inBounds(out)).toBe(true);
  });
});

/**
 * A wheel on the road whose hub is held still, set spinning: the tire winds up like a spring and
 * must bring the wheel to rest without chattering, with an explicit (semi-implicit Euler) spin
 * update at the production step and no drivetrain inertia (a wheel in neutral, the worst case).
 * The doubled load stands for weight transfer under hard braking.
 */
describe('a single wheel at rest on the road', () => {
  for (const surfaceId of ['dryAsphalt', 'packedSnow'] as const) {
    for (const [name, inertia, Fz, Fz0] of [
      ['front', SEDAN.wheelInertiaFront, FZ_FRONT, FZ_FRONT],
      ['rear', SEDAN.wheelInertiaRear, FZ_REAR, FZ_REAR],
      ['front, doubled load', SEDAN.wheelInertiaFront, 2 * FZ_FRONT, FZ_FRONT],
    ] as const) {
      it(`settles without oscillating (${surfaceId}, ${name} wheel)`, () => {
        const surface = SURFACES[surfaceId];
        const slip = createTransientSlip();
        const damped = createTransientSlip();
        const L = createRelaxationLengths();
        const forces = createTireForces();
        let omega = 1; // rad/s, 0.33 m/s at the tread
        let signChanges = 0;
        for (let i = 0; i < 2000; i++) {
          stepTireSlip(slip, 0, 0, omega, R, surface, Fz, Fz0, CX, CY, DT, L);
          lowSpeedSlip(slip, 0, 0, omega, R, surface, L, TAU, damped);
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
 * A quarter car (the corner mass of the front wheel, its inertia, semi-implicit Euler at 1 ms, the
 * brake as a friction torque that can hold the wheel still) on a grade (rad, the car faces
 * uphill, x and v point uphill) or flat ground, started at (vx0, vy0) with a free-rolling wheel.
 */
function quarterCar(
  surfaceId: 'dryAsphalt' | 'packedSnow',
  opts: {
    grade?: number;
    brake: number;
    vx0?: number;
    vy0?: number;
    dampingTime?: number;
    seconds: number;
  },
) {
  const m = (SEDAN.mass * SEDAN.frontLoadShare) / 2;
  const inertia = SEDAN.wheelInertiaFront;
  const theta = opts.grade ?? 0;
  const Fz = m * GRAVITY * Math.cos(theta);
  const brakeTorque = opts.brake * SEDAN.brakeTorqueMaxFront;
  const tau = opts.dampingTime ?? TAU;
  const surface = SURFACES[surfaceId];
  const slip = createTransientSlip();
  const damped = createTransientSlip();
  const L = createRelaxationLengths();
  const forces = createTireForces();
  const vx0 = opts.vx0 ?? 0;
  const vy0 = opts.vy0 ?? 0;
  let x = 0;
  let y = 0;
  let vx = vx0;
  let vy = vy0;
  let omega = vx0 / R;
  let maxDrift = 0;
  let maxSpeed = 0;
  let maxSpeedAfter3s = 0;
  // After the slide stops (velocity along its first direction reaches 0): the largest speed and
  // travel back the other way.
  const lateral = vy0 !== 0;
  let stopped = false;
  let stopAt = 0;
  let rebound = 0;
  let reboundTravel = 0;
  const steps = Math.round(opts.seconds / DT);
  for (let i = 0; i < steps; i++) {
    stepTireSlip(slip, vx, vy, omega, R, surface, Fz, Fz, CX, CY, DT, L);
    lowSpeedSlip(slip, vx, vy, omega, R, surface, L, tau, damped);
    computeTireForces(surface, Fz, Fz, damped.kappa, damped.alpha, forces);
    const free = omega - (DT * R * forces.fx) / inertia;
    const brakeStep = (DT * brakeTorque) / inertia;
    omega = Math.abs(free) <= brakeStep ? 0 : free - Math.sign(free) * brakeStep;
    vx += (DT * (forces.fx - m * GRAVITY * Math.sin(theta))) / m;
    vy += (DT * forces.fy) / m;
    x += DT * vx;
    y += DT * vy;
    maxDrift = Math.max(maxDrift, Math.abs(x));
    maxSpeed = Math.max(maxSpeed, Math.hypot(vx, vy));
    if (i * DT >= 3) maxSpeedAfter3s = Math.max(maxSpeedAfter3s, Math.hypot(vx, vy));
    const along = lateral ? vy * Math.sign(vy0) : vx * Math.sign(vx0);
    const position = lateral ? y * Math.sign(vy0) : x * Math.sign(vx0);
    if (!stopped && along <= 0) {
      stopped = true;
      stopAt = position;
    }
    if (stopped) {
      rebound = Math.max(rebound, -along);
      reboundTravel = Math.max(reboundTravel, stopAt - position);
    }
  }
  return { vx, vy, maxDrift, maxSpeed, maxSpeedAfter3s, stopped, rebound, reboundTravel, Fz, m };
}

describe('a braked quarter car on an 8 % snow grade', () => {
  const grade = Math.atan(0.08);
  it('holds still: drift under 1 cm, and under 1 mm/s once settled (V12 setting)', () => {
    const r = quarterCar('packedSnow', { grade, brake: 0.5, seconds: 60 });
    // The static sag is the slope force over the carcass stiffness, under 1 mm.
    expect(r.maxDrift).toBeLessThan(0.002);
    // Released from rest with an undeflected tire, the car first sags onto its tires (about
    // 2 cm/s for a few hundredths of a second), then settles. Spec V12 asks for under 1 mm/s
    // throughout: #24 starts the car with its tires already deflected (owner-review R11).
    expect(r.maxSpeed).toBeLessThan(0.03);
    expect(r.maxSpeedAfter3s).toBeLessThan(0.001);
    expect(Math.abs(r.vx)).toBeLessThan(1e-6);
  });

  it('keeps rocking on its tires for longer without the low-speed damping', () => {
    const damped = quarterCar('packedSnow', { grade, brake: 0.5, seconds: 1 });
    const undamped = quarterCar('packedSnow', { grade, brake: 0.5, dampingTime: 0, seconds: 1 });
    expect(Math.abs(undamped.vx)).toBeGreaterThan(100 * Math.abs(damped.vx));
  });
});

/**
 * When a slide ends, the tire gives back at most the carcass energy at the friction limit: the
 * car moves back by about the carcass deflection μ·Fz/Cc (1 cm on dry asphalt, 4 mm on snow, the
 * real "rock back" at the end of a hard stop), not by the slide's length. The rebound speed of an
 * undamped carcass release would be μ·Fz/√(Cc·m) (0.31 m/s long and 0.39 m/s lateral on dry
 * asphalt, 0.12 and 0.16 m/s on snow); the low-speed damping takes some of it. The linear model
 * with a constant σ gave 1 to 3 m/s and 0.2 to 0.9 m of travel (PR #85 review).
 */
describe('a quarter car after a slide ends, on flat ground', () => {
  const cases = [
    ['a locked-wheel stop from 3 m/s', { brake: 1, vx0: 3, seconds: 4 }, CX],
    ['a locked-wheel stop from 10 m/s', { brake: 1, vx0: 10, seconds: 6 }, CX],
    ['a sideways slide from 3 m/s', { brake: 1, vy0: 3, seconds: 4 }, CY],
    ['a sideways slide from 1 m/s', { brake: 1, vy0: 1, seconds: 4 }, CY],
    [
      'a sideways slide from 3 m/s while rolling at 0.3 m/s',
      { brake: 0, vx0: 0.3, vy0: 3, seconds: 4 },
      CY,
    ],
  ] as const;
  const limits = {
    dryAsphalt: { speed: 0.35, travel: 0.03 },
    packedSnow: { speed: 0.13, travel: 0.011 },
  };
  for (const surfaceId of ['dryAsphalt', 'packedSnow'] as const) {
    for (const [name, opts, carcass] of cases) {
      it(`rebounds no more than the carcass gives back (${surfaceId}, ${name})`, () => {
        const r = quarterCar(surfaceId, opts);
        expect(r.stopped).toBe(true);
        const surface = SURFACES[surfaceId];
        const F = frictionCoefficient(surface, r.Fz, r.Fz) * r.Fz;
        // Energy bound: an undamped release of the carcass at the friction limit.
        expect(r.rebound).toBeLessThan(F / Math.sqrt(carcass * r.m));
        // Travel back: at most twice the deflection at the friction limit (a full swing).
        expect(r.reboundTravel).toBeLessThan((2 * F) / carcass);
        expect(r.rebound).toBeLessThan(limits[surfaceId].speed);
        expect(r.reboundTravel).toBeLessThan(limits[surfaceId].travel);
        // And it comes to rest.
        expect(Math.hypot(r.vx - (opts.brake ? 0 : (opts.vx0 ?? 0)), r.vy)).toBeLessThan(1e-3);
      });
    }
  }
});

describe('carryCarcassDeflection', () => {
  const force = (surface: SurfaceParams, Fz: number, st: TransientSlip) =>
    computeTireForces(surface, Fz, FZ_FRONT, st.kappa, st.alpha, createTireForces());
  const lengthsAt = (surface: SurfaceParams, Fz: number, st: TransientSlip) =>
    relaxationLengths(surface, Fz, FZ_FRONT, CX, CY, st, createRelaxationLengths());

  it('keeps the carcass force through a load change at small slip, on each surface', () => {
    for (const id of ['dryAsphalt', 'packedSnow'] as const) {
      const surface = SURFACES[id];
      for (const ratio of [0.6, 0.8, 1.25, 1.6]) {
        const st: TransientSlip = { kappa: 0.002, alpha: -0.003 };
        const before = force(surface, FZ_FRONT, st);
        const previous = lengthsAt(surface, FZ_FRONT, st);
        carryCarcassDeflection(st, surface, ratio * FZ_FRONT, FZ_FRONT, CX, CY, previous);
        const after = force(surface, ratio * FZ_FRONT, st);
        expect(after.fx / before.fx).toBeCloseTo(1, 2);
        expect(after.fy / before.fy).toBeCloseTo(1, 2);
      }
    }
  });

  it('keeps the force when the surface changes under a deflected tire', () => {
    const st: TransientSlip = { kappa: 0.001, alpha: 0.002 };
    const before = force(SURFACES.packedSnow, FZ_FRONT, st);
    const previous = lengthsAt(SURFACES.packedSnow, FZ_FRONT, st);
    carryCarcassDeflection(st, SURFACES.dryAsphalt, FZ_FRONT, FZ_FRONT, CX, CY, previous);
    const after = force(SURFACES.dryAsphalt, FZ_FRONT, st);
    expect(after.fx / before.fx).toBeCloseTo(1, 2);
    expect(after.fy / before.fy).toBeCloseTo(1, 2);
  });

  it('stops at the peak when the new load cannot hold the force, and leaves a slide alone', () => {
    const surface = SURFACES.packedSnow;
    const st: TransientSlip = { kappa: 0.8 * surface.longitudinalPeakSlip, alpha: 0 };
    const previous = lengthsAt(surface, FZ_FRONT, st);
    carryCarcassDeflection(st, surface, 0.3 * FZ_FRONT, FZ_FRONT, CX, CY, previous);
    expect(st.kappa).toBeCloseTo(surface.longitudinalPeakSlip, 12);
    const slide: TransientSlip = { kappa: -1, alpha: 0.2 };
    carryCarcassDeflection(slide, surface, 0.5 * FZ_FRONT, FZ_FRONT, CX, CY, previous);
    expect(slide).toEqual({ kappa: -1, alpha: 0.2 });
    const none = createTransientSlip();
    carryCarcassDeflection(none, surface, FZ_FRONT, FZ_FRONT, CX, CY, createRelaxationLengths());
    expect(none).toEqual({ kappa: 0, alpha: 0 });
  });

  it('stops a braked quarter car on a snow grade from creeping while its load swings', () => {
    // PR #85 review: with the load forced ±20 to 40 % at 1.5 Hz the V12 quarter car kept creeping
    // when the states were slips (the rest point of the tire spring moved with the load). Here,
    // with the wheel held: about 0.08 mm/s as slips, 50 times less when the deflection carries.
    const run = (carry: boolean) => {
      const surface = SURFACES.packedSnow;
      const theta = Math.atan(0.08);
      const m = (SEDAN.mass * SEDAN.frontLoadShare) / 2;
      const Fz0 = m * GRAVITY * Math.cos(theta);
      const slip = createTransientSlip();
      const damped = createTransientSlip();
      const L = createRelaxationLengths();
      const tire = createTireForces();
      let v = 0;
      let x = 0;
      let xAt10 = 0;
      for (let i = 0; i < 30000; i++) {
        const Fz = Fz0 * (1 + 0.4 * Math.sin(2 * Math.PI * 1.5 * i * DT));
        if (carry) carryCarcassDeflection(slip, surface, Fz, Fz0, CX, CY, L);
        // The wheel is held by its brake: ω = 0.
        stepTireSlip(slip, v, 0, 0, R, surface, Fz, Fz0, CX, CY, DT, L);
        lowSpeedSlip(slip, v, 0, 0, R, surface, L, TAU, damped);
        computeTireForces(surface, Fz, Fz0, damped.kappa, 0, tire);
        v += (DT * (tire.fx - m * GRAVITY * Math.sin(theta))) / m;
        x += DT * v;
        if (i === 9999) xAt10 = x;
      }
      return Math.abs(x - xAt10) / 20; // mean creep speed over the last 20 s, m/s
    };
    const slips = run(false);
    const deflections = run(true);
    expect(slips).toBeGreaterThan(5e-5);
    expect(deflections).toBeLessThan(5e-6);
    expect(deflections).toBeLessThan(slips / 20);
  });
});

describe('lowSpeedSpinDampingRate', () => {
  it('is the low-speed damper on the spin, Cc,x·w·τ·R², and zero off the ground or at speed', () => {
    expect(lowSpeedSpinDampingRate(0, R, CX, TAU, FZ_REAR)).toBeCloseTo(CX * TAU * R * R, 9);
    expect(lowSpeedSpinDampingRate(0.25, R, CX, TAU, FZ_REAR)).toBeCloseTo(
      0.5 * CX * TAU * R * R,
      9,
    );
    expect(lowSpeedSpinDampingRate(LOW_SPEED_DAMPING_SPEED, R, CX, TAU, FZ_REAR)).toBe(0);
    expect(lowSpeedSpinDampingRate(0, R, CX, TAU, 0)).toBe(0);
  });
});
