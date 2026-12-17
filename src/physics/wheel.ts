/**
 * Wheel spin integration (docs/spec.md, sections 4.4 and 5).
 *
 * Each wheel spins about its axle under
 *
 *   I·dω/dt = T_drive - Fx·R - T_brake - T_roll,
 *
 * with T_drive the driveline torque, Fx the tire's longitudinal force (its reaction slows a wheel
 * that drives the car forward), R the rolling radius, and the brake and rolling resistance torques
 * opposing the spin, whichever way the wheel turns.
 *
 * Brake and rolling resistance are friction: they can stop a wheel but never turn it backwards.
 * They are applied as an impulse at the velocity level (semi-implicit Euler, spec 5): first the
 * spin the wheel would reach under the other torques alone (the "free" spin), then an opposing
 * impulse of at most (T_brake + T_roll)·dt. If that impulse is enough to stop the free spin, the
 * wheel ends the step at exactly zero, and stays there for as long as the brake torque exceeds the
 * other torques; otherwise it slows by the full impulse without changing sign. No sign test on the
 * previous spin, so a held wheel never chatters around zero.
 *
 * Two wheels whose spins are coupled by an inertia matrix (the driven wheels of an open
 * differential with the engine locked to them, see ./drivetrain) need both friction impulses at
 * once: `integrateWheelPair` solves that small box-constrained problem exactly.
 *
 * Nothing here allocates.
 */

/**
 * One wheel's spin over a step.
 *
 * @param spinRate spin rate at the start of the step, rad/s, positive rolling forward
 * @param inertia spin inertia about the axle, kg·m², > 0
 * @param torque driving torque minus the tire reaction, T_drive - Fx·R, N·m
 * @param resistTorque brake plus rolling resistance torque, N·m, ≥ 0, opposing spin
 * @param dt step, s
 * @returns the spin rate at the end of the step, rad/s; exactly 0 when the resistance holds it
 */
export function integrateWheelSpin(
  spinRate: number,
  inertia: number,
  torque: number,
  resistTorque: number,
  dt: number,
): number {
  const free = spinRate + (dt * torque) / inertia;
  const impulse = resistTorque * dt;
  if (inertia * Math.abs(free) <= impulse) return 0;
  return free > 0 ? free - impulse / inertia : free + impulse / inertia;
}

/** Spin rates of two coupled wheels, rad/s. Updated in place by `integrateWheelPair`. */
export interface WheelPair {
  spin0: number;
  spin1: number;
}

/** A zeroed `WheelPair`. */
export function createWheelPair(): WheelPair {
  return { spin0: 0, spin1: 0 };
}

// Scratch for the edge search of `integrateWheelPair` (module-level so the step allocates nothing).
let edgeImpulse0 = 0;
let edgeImpulse1 = 0;

/**
 * Two wheels whose spins are coupled through a symmetric positive definite inertia matrix
 * M = [[m00, m01], [m01, m11]] (kinetic energy ½·ωᵀ·M·ω), over one step.
 *
 * The free spin is v = ω + dt·M⁻¹·T. The friction impulses λ (one per wheel, |λi| ≤ ri·dt) then
 * give ω' = v + M⁻¹·λ, with each wheel either stopped (ω'i = 0, |λi| < ri·dt) or sliding against
 * its impulse (λi = ∓ri·dt with ω'i of the opposite sign or zero). These are the optimality
 * conditions of minimising the kinetic energy ½·ω'ᵀ·M·ω' over the box of allowed impulses, a convex
 * problem in two variables: either the impulse that stops both wheels is allowed, or the minimum
 * lies on one of the four edges of the box, each a clamped one-dimensional minimum. The search is
 * exact, fixed in cost and deterministic.
 *
 * With m01 = 0 the wheels are independent and this equals `integrateWheelSpin` for each.
 *
 * @param pair spin rates at the start of the step, overwritten with the result, rad/s
 * @param m00 inertia matrix entry, kg·m²
 * @param m01 coupling entry, kg·m²
 * @param m11 inertia matrix entry, kg·m²
 * @param torque0 generalised driving torque on wheel 0 (drive minus tire reaction), N·m
 * @param torque1 same for wheel 1, N·m
 * @param resist0 brake plus rolling resistance torque on wheel 0, N·m, ≥ 0
 * @param resist1 same for wheel 1, N·m, ≥ 0
 * @param dt step, s
 */
export function integrateWheelPair(
  pair: WheelPair,
  m00: number,
  m01: number,
  m11: number,
  torque0: number,
  torque1: number,
  resist0: number,
  resist1: number,
  dt: number,
): void {
  if (m01 === 0) {
    pair.spin0 = integrateWheelSpin(pair.spin0, m00, torque0, resist0, dt);
    pair.spin1 = integrateWheelSpin(pair.spin1, m11, torque1, resist1, dt);
    return;
  }
  const det = m00 * m11 - m01 * m01;
  const w00 = m11 / det;
  const w01 = -m01 / det;
  const w11 = m00 / det;
  const v0 = pair.spin0 + dt * (w00 * torque0 + w01 * torque1);
  const v1 = pair.spin1 + dt * (w01 * torque0 + w11 * torque1);
  const b0 = resist0 * dt;
  const b1 = resist1 * dt;

  // The impulse that stops both wheels: λ = -M·v.
  const stop0 = -(m00 * v0 + m01 * v1);
  const stop1 = -(m01 * v0 + m11 * v1);
  if (Math.abs(stop0) <= b0 && Math.abs(stop1) <= b1) {
    pair.spin0 = 0;
    pair.spin1 = 0;
    return;
  }

  // Minimum on the box's edges. f(λ) = ½·λᵀ·W·λ + λᵀ·v, W = M⁻¹, has the same minimiser as the
  // kinetic energy after the impulse; each edge fixes one impulse at a bound and clamps the other.
  let best = Infinity;
  let l0 = 0;
  let l1 = 0;
  let stuck0 = false;
  let stuck1 = false;
  for (let edge = 0; edge < 4; edge++) {
    const fixedFirst = edge < 2;
    const sign = edge % 2 === 0 ? 1 : -1;
    let interior: boolean;
    if (fixedFirst) {
      edgeImpulse0 = sign * b0;
      const free = -(v1 + w01 * edgeImpulse0) / w11;
      edgeImpulse1 = Math.min(Math.max(free, -b1), b1);
      interior = Math.abs(free) < b1;
    } else {
      edgeImpulse1 = sign * b1;
      const free = -(v0 + w01 * edgeImpulse1) / w00;
      edgeImpulse0 = Math.min(Math.max(free, -b0), b0);
      interior = Math.abs(free) < b0;
    }
    const f =
      0.5 *
        (w00 * edgeImpulse0 * edgeImpulse0 +
          2 * w01 * edgeImpulse0 * edgeImpulse1 +
          w11 * edgeImpulse1 * edgeImpulse1) +
      edgeImpulse0 * v0 +
      edgeImpulse1 * v1;
    if (f < best) {
      best = f;
      l0 = edgeImpulse0;
      l1 = edgeImpulse1;
      stuck0 = !fixedFirst && interior;
      stuck1 = fixedFirst && interior;
    }
  }
  // A wheel whose impulse is inside its bound is held: exactly zero, as in `integrateWheelSpin`.
  pair.spin0 = stuck0 ? 0 : v0 + w00 * l0 + w01 * l1;
  pair.spin1 = stuck1 ? 0 : v1 + w01 * l0 + w11 * l1;
}
