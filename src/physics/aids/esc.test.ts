import { describe, expect, it } from 'vitest';
import { encodeVehicleState } from '../../worker/stateCodec';
import { FlatGround } from '../ground';
import type { AidsState, DriverInput } from '../types';
import { degreesToRadians, GRAVITY, kmhToMetresPerSecond } from '../units';
import {
  createVehicle,
  createVehicleState,
  INITIAL_FRICTION_ESTIMATE,
  settleVehicle,
  stepVehicle,
  understeerGradient,
  VEHICLE_STEP,
} from '../vehicle';
import { deriveChassis } from '../vehicles/params';
import { SEDAN } from '../vehicles/sedan';
import { createBrakeRequest, createDriverAids, NO_REQUEST, type BrakeRequest } from './driverAids';
import {
  Esc,
  ESC_BODY_SLIP_GROWTH_MIN,
  ESC_BODY_SLIP_LAG,
  ESC_BODY_SLIP_PRIORITY_SHARE,
  ESC_BODY_SLIP_THRESHOLD,
  ESC_FRICTION_ESTIMATE_MAX,
  ESC_FRICTION_ESTIMATE_MIN,
  ESC_MIN_SPEED,
  ESC_OVERSTEER_DEADBAND,
  ESC_OVERSTEER_DEADBAND_SHARE,
  ESC_OVERSTEER_REAR_CEILING,
  ESC_YAW_DEADBAND,
  ESC_YAW_DEADBAND_SHARE,
} from './esc';
import type { AidsSensors } from './hook';

const DT = VEHICLE_STEP;
const FR = 1;

function driverInput(partial: Partial<DriverInput> = {}): DriverInput {
  return {
    steer: 0,
    throttle: 0,
    brake: 0,
    handbrake: false,
    aids: { abs: true, tcs: false, esc: true },
    ...partial,
  };
}

/** Sensors of a car rolling straight at `speed`, wheels rolling with it. */
/** Sensors with writable arrays, for the tests to set. */
type TestSensors = AidsSensors & { wheelSpin: number[]; brakePressure: number[] };

function sensors(speed = 20): TestSensors {
  const spin = speed / SEDAN.rollingRadius;
  return {
    dt: DT,
    input: driverInput(),
    wheelSpin: [spin, spin, spin, spin],
    slipRatio: [0, 0, 0, 0],
    slipAngle: [0, 0, 0, 0],
    brakePressure: [0, 0, 0, 0],
    forwardSpeed: speed,
    lateralSpeed: 0,
    yawRate: 0,
    lateralAcceleration: 0,
    longitudinalAcceleration: 0,
    steeringWheelAngle: 0,
    roadWheelAngle: 0,
    yawRateTarget: 0,
  };
}

function aidsState(absOn = true): AidsState {
  const state = createVehicleState().aids;
  state.abs.enabled = absOn;
  state.esc.enabled = true;
  return state;
}

/** Runs ESC for `steps` with the same sensors; returns the last request. */
function run(esc: Esc, s: AidsSensors, state: AidsState, steps = 1): BrakeRequest {
  const out = createBrakeRequest();
  for (let k = 0; k < steps; k++) {
    for (let i = 0; i < 4; i++) {
      out.pressure[i] = NO_REQUEST;
      out.ceiling[i] = NO_REQUEST;
      out.absSlipLimit[i] = NO_REQUEST;
    }
    esc.update(s, state, out);
  }
  return out;
}

/** A car in a steady turn at `yawRateTarget`, its yaw rate `yawRate`, both rad/s, + left. */
function turning(yawRate: number, yawRateTarget: number, speed = 20): TestSensors {
  const s = sensors(speed);
  s.yawRate = yawRate;
  s.yawRateTarget = yawRateTarget;
  s.roadWheelAngle = (yawRateTarget * SEDAN.wheelbase) / speed;
  s.lateralAcceleration = yawRate * speed;
  return s;
}

const requested = (out: BrakeRequest) => out.pressure.map((p) => p !== NO_REQUEST);

describe('ESC: which wheel it brakes (spec 4.5, Transport Canada)', () => {
  it('against oversteer in a left turn, brakes the outer (right) front wheel only, no torque cut', () => {
    const esc = new Esc(SEDAN);
    const state = aidsState();
    const out = run(esc, turning(0.5, 0.3), state);
    expect(requested(out)).toEqual([false, true, false, false]);
    expect(out.pressure[FR]).toBeGreaterThan(0.1);
    expect(state.esc.wheels).toEqual([false, true, false, false]);
    expect(state.esc.active).toBe(true);
    expect(state.esc.torqueCut).toBe(0);
  });

  it('against oversteer in a right turn, brakes the outer (left) front wheel', () => {
    const state = aidsState();
    const out = run(new Esc(SEDAN), turning(-0.5, -0.3), state);
    expect(requested(out)).toEqual([true, false, false, false]);
    expect(state.esc.wheels).toEqual([true, false, false, false]);
  });

  it('against understeer in a left turn, brakes the inner (left) rear wheel and cuts torque', () => {
    const state = aidsState();
    const out = run(new Esc(SEDAN), turning(0.1, 0.35), state);
    expect(requested(out)).toEqual([false, false, true, false]);
    expect(state.esc.wheels).toEqual([false, false, true, false]);
    expect(state.esc.torqueCut).toBeGreaterThan(0);
  });

  it('against understeer in a right turn, brakes the inner (right) rear wheel', () => {
    const out = run(new Esc(SEDAN), turning(-0.1, -0.35), aidsState());
    expect(requested(out)).toEqual([false, false, false, true]);
  });

  it('brakes harder for a larger yaw rate error', () => {
    const small = run(new Esc(SEDAN), turning(0.45, 0.3), aidsState()).pressure[FR] ?? 0;
    const large = run(new Esc(SEDAN), turning(0.6, 0.3), aidsState()).pressure[FR] ?? 0;
    expect(large).toBeGreaterThan(small);
    expect(large).toBeLessThanOrEqual(1);
  });

  it('leaves a yaw rate error inside its dead band alone: wide against understeer, narrow against oversteer', () => {
    const target = 0.3;
    const under = ESC_YAW_DEADBAND + ESC_YAW_DEADBAND_SHARE * target;
    const over = ESC_OVERSTEER_DEADBAND + ESC_OVERSTEER_DEADBAND_SHARE * target;
    expect(over).toBeLessThan(under / 2);
    const state = aidsState();
    for (const r of [target + 0.95 * over, target - 0.95 * under]) {
      const out = run(new Esc(SEDAN), turning(r, target), state);
      expect(requested(out)).toEqual([false, false, false, false]);
      expect(state.esc.active).toBe(false);
      expect(state.esc.torqueCut).toBe(0);
    }
    // Just past the narrow band, oversteer: the outer (right) front.
    const out = run(new Esc(SEDAN), turning(target + 1.5 * over, target), aidsState());
    expect(requested(out)).toEqual([false, true, false, false]);
  });

  it('against oversteer while the driver brakes, also releases the inner rear wheel', () => {
    const s = { ...turning(0.5, 0.3), input: driverInput({ brake: 0.3 }) };
    const state = aidsState();
    const out = run(new Esc(SEDAN), s, state);
    expect(requested(out)).toEqual([false, true, false, false]);
    // A left turn: the inner rear wheel is the left one; a ceiling, never a request.
    expect(out.ceiling).toEqual([NO_REQUEST, NO_REQUEST, ESC_OVERSTEER_REAR_CEILING, NO_REQUEST]);
    expect(state.esc.wheels).toEqual([false, true, true, false]);
    // Mirrored: a right turn releases the right rear.
    const right = { ...turning(-0.5, -0.3), input: driverInput({ brake: 0.3 }) };
    const mirrored = run(new Esc(SEDAN), right, aidsState());
    expect(mirrored.ceiling).toEqual([
      NO_REQUEST,
      NO_REQUEST,
      NO_REQUEST,
      ESC_OVERSTEER_REAR_CEILING,
    ]);
    // Without the pedal there is nothing to release: the wheel is not shown as acted on.
    const noPedal = aidsState();
    run(new Esc(SEDAN), turning(0.5, 0.3), noPedal);
    expect(noPedal.esc.wheels).toEqual([false, true, false, false]);
  });

  it('never releases a wheel against understeer', () => {
    const s = { ...turning(0.1, 0.35), input: driverInput({ brake: 0.3 }) };
    const out = run(new Esc(SEDAN), s, aidsState());
    expect(out.ceiling).toEqual([NO_REQUEST, NO_REQUEST, NO_REQUEST, NO_REQUEST]);
  });

  describe('body slip first (owner-review R27)', () => {
    // A left turn whose yaw rate is below the intended one (understeer by the yaw rate alone)
    // while the car moves to the right of its heading (β < 0: the tail-out sign).
    const priorityDeg = (ESC_BODY_SLIP_PRIORITY_SHARE * ESC_BODY_SLIP_THRESHOLD * 180) / Math.PI;
    const at = (betaDeg: number) => {
      const s = turning(0.1, 0.35);
      s.lateralSpeed = Math.tan(degreesToRadians(betaDeg)) * s.forwardSpeed;
      return s;
    };
    /** ESC after a steady body slip of `fromDeg`, then `steps` with it moving to `toDeg`. */
    const slide = (fromDeg: number, toDeg: number, state = aidsState(), steps = 200) => {
      const esc = new Esc(SEDAN);
      run(esc, at(fromDeg), state, 2000);
      let out = createBrakeRequest();
      for (let k = 1; k <= steps; k++) {
        out = run(esc, at(fromDeg + ((toDeg - fromDeg) * k) / steps), state);
      }
      return { esc, out };
    };

    it('a growing tail-out slip past the share: no inner rear brake, the outer front instead', () => {
      // 1°/s for 0.2 s, past the share, under the 6° threshold.
      const state = aidsState();
      const { esc, out } = slide(-(priorityDeg + 0.5), -(priorityDeg + 0.7), state);
      expect(esc.bodySlipRate).toBeLessThan(-ESC_BODY_SLIP_GROWTH_MIN);
      expect(Math.abs(esc.bodySlip)).toBeLessThan(ESC_BODY_SLIP_THRESHOLD);
      expect(requested(out)).toEqual([false, true, false, false]);
      expect(state.esc.torqueCut).toBe(0);
      // Mirrored: a right turn with its tail out to the left brakes the left front.
      const esc2 = new Esc(SEDAN);
      const mirror = (betaDeg: number) => {
        const s = turning(-0.1, -0.35);
        s.lateralSpeed = Math.tan(degreesToRadians(betaDeg)) * s.forwardSpeed;
        return s;
      };
      run(esc2, mirror(priorityDeg + 0.5), aidsState(), 2000);
      let m = createBrakeRequest();
      for (let k = 1; k <= 200; k++)
        m = run(esc2, mirror(priorityDeg + 0.5 + k / 1000), aidsState());
      expect(requested(m)).toEqual([true, false, false, false]);
    });

    it('a steady tail-out slip at the limit leaves the understeer intervention alone', () => {
      // Snow at the limit: the body slip sits near 3.5° with the tail-out sign, not growing.
      const state = aidsState();
      const { esc, out } = slide(-3.5, -3.5, state);
      expect(Math.abs(esc.bodySlipRate)).toBeLessThan(ESC_BODY_SLIP_GROWTH_MIN);
      expect(requested(out)).toEqual([false, false, true, false]);
      expect(state.esc.torqueCut).toBeGreaterThan(0);
    });

    it('a slip under the share, shrinking, or with the nose out does not block understeer', () => {
      // Growing, but under the share.
      expect(requested(slide(-(priorityDeg - 0.7), -(priorityDeg - 0.5)).out)).toEqual([
        false,
        false,
        true,
        false,
      ]);
      // Past the share, but shrinking (the car recovering).
      expect(requested(slide(-(priorityDeg + 0.7), -(priorityDeg + 0.5)).out)).toEqual([
        false,
        false,
        true,
        false,
      ]);
      // Growing past the share with the nose out of the turn (β > 0 in a left turn).
      expect(requested(slide(priorityDeg + 0.5, priorityDeg + 0.7).out)).toEqual([
        false,
        false,
        true,
        false,
      ]);
    });

    it('keeps a corrective oversteer demand: never blocks the outer front brake', () => {
      // Turning faster than asked with a growing tail-out slip: the yaw and slip demands add.
      const esc = new Esc(SEDAN);
      const s = (betaDeg: number) => {
        const t = turning(0.5, 0.3);
        t.lateralSpeed = Math.tan(degreesToRadians(betaDeg)) * t.forwardSpeed;
        return t;
      };
      run(esc, s(-(priorityDeg + 0.5)), aidsState(), 2000);
      let out = createBrakeRequest();
      for (let k = 1; k <= 200; k++)
        out = run(esc, s(-(priorityDeg + 0.5 + k / 1000)), aidsState());
      const yawOnly = run(new Esc(SEDAN), turning(0.5, 0.3), aidsState());
      expect(requested(out)).toEqual([false, true, false, false]);
      expect(out.pressure[FR]).toBeGreaterThan(yawOnly.pressure[FR] ?? 1);
    });
  });

  it('a car still yawing left while the driver counter-steers right is oversteering: right front', () => {
    const out = run(new Esc(SEDAN), turning(0.4, -0.1), aidsState());
    expect(requested(out)).toEqual([false, true, false, false]);
  });

  it('acts on a body slip angle above 6° with no yaw rate error, on the front wheel that turns the nose back', () => {
    const esc = new Esc(SEDAN);
    const state = aidsState();
    // Moving to the left of the heading (β > 0): the nose points right of the path.
    const s = turning(0, 0);
    s.lateralSpeed = Math.tan(degreesToRadians(8)) * s.forwardSpeed;
    const out = run(esc, s, state, Math.round((5 * ESC_BODY_SLIP_LAG) / DT));
    expect(esc.bodySlip).toBeGreaterThan(ESC_BODY_SLIP_THRESHOLD);
    expect(requested(out)).toEqual([true, false, false, false]);
    s.lateralSpeed = -s.lateralSpeed;
    const mirrored = run(new Esc(SEDAN), s, aidsState(), Math.round((5 * ESC_BODY_SLIP_LAG) / DT));
    expect(requested(mirrored)).toEqual([false, true, false, false]);
  });

  it('leaves a body slip angle under 6° alone, and sees a step of it only after its estimator lag', () => {
    const s = turning(0, 0);
    s.lateralSpeed = Math.tan(degreesToRadians(5)) * s.forwardSpeed;
    expect(requested(run(new Esc(SEDAN), s, aidsState(), 2000))).toEqual([
      false,
      false,
      false,
      false,
    ]);
    // A step to 8° after a straight run: the estimate takes a while to pass 6°.
    const esc = new Esc(SEDAN);
    const state = aidsState();
    run(esc, turning(0, 0), state, 100);
    s.lateralSpeed = Math.tan(degreesToRadians(8)) * s.forwardSpeed;
    expect(requested(run(esc, s, state, 20))).toEqual([false, false, false, false]);
    expect(requested(run(esc, s, state, 500))).toEqual([true, false, false, false]);
  });

  it('never intervenes below its minimum speed or in reverse', () => {
    for (const speed of [ESC_MIN_SPEED * 0.9, -10]) {
      const state = aidsState();
      const out = run(new Esc(SEDAN), turning(0.8, 0.1, speed), state);
      expect(requested(out)).toEqual([false, false, false, false]);
      expect(state.esc.active).toBe(false);
    }
  });

  it('with ABS off, lowers its own request on a wheel whose slip passes its limit', () => {
    const esc = new Esc(SEDAN);
    const state = aidsState(false);
    const s = turning(0.6, 0.3);
    const first = run(esc, s, state).pressure[FR] ?? 0;
    // The right front wheel now turns at 70 % of its corner's speed: ESC backs off.
    s.wheelSpin[FR] =
      (0.7 * (s.forwardSpeed + s.yawRate * (SEDAN.trackFront / 2))) / SEDAN.rollingRadius;
    s.brakePressure[FR] = first;
    const later = run(esc, s, state, 50).pressure[FR] ?? NO_REQUEST;
    expect(later).toBeLessThan(first);
    // With ABS on, ABS limits the wheel instead and ESC asks for its full request.
    const withAbs = run(new Esc(SEDAN), s, aidsState(true), 50).pressure[FR] ?? 0;
    expect(withAbs).toBeCloseTo(first, 12);
  });
});

describe('ESC: friction estimate (never the surface value)', () => {
  it('the bicycle model uses the car’s own understeer gradient, and starts at the vehicle’s initial estimate', () => {
    expect(understeerGradient(deriveChassis(SEDAN))).toBeCloseTo(0, 9);
    expect(ESC_FRICTION_ESTIMATE_MAX).toBe(INITIAL_FRICTION_ESTIMATE);
    expect(new Esc(SEDAN).frictionEstimate).toBe(INITIAL_FRICTION_ESTIMATE);
  });

  it('rises at once to the measured acceleration and writes it into the state', () => {
    const esc = new Esc(SEDAN);
    const state = aidsState();
    esc.frictionEstimate = 0.3;
    const s = sensors();
    s.lateralAcceleration = 0.6 * GRAVITY;
    s.longitudinalAcceleration = -0.8 * GRAVITY;
    run(esc, s, state);
    expect(esc.frictionEstimate).toBeCloseTo(1, 9);
    expect(state.esc.frictionEstimate).toBe(esc.frictionEstimate);
  });

  it('falls toward the measured acceleration while the car is at its limit, and recovers away from it', () => {
    const esc = new Esc(SEDAN);
    const state = aidsState();
    // Understeering at 0.35 g: yaw rate well under the linear model's.
    const s = turning(0.17, 0.4);
    s.lateralAcceleration = 0.35 * GRAVITY;
    run(esc, s, state, 2000);
    expect(esc.frictionEstimate).toBeGreaterThan(0.34);
    expect(esc.frictionEstimate).toBeLessThan(0.4);
    // Back on the linear model, at a lower acceleration: the estimate climbs back slowly.
    const calm = turning(0.05, 0.05);
    calm.lateralAcceleration = 0.05 * GRAVITY;
    run(esc, calm, state, 1000);
    const after1s = esc.frictionEstimate;
    expect(after1s).toBeGreaterThan(0.4);
    expect(after1s).toBeLessThan(0.7);
    run(esc, calm, state, 20000);
    expect(esc.frictionEstimate).toBeCloseTo(ESC_FRICTION_ESTIMATE_MAX, 2);
  });

  it('falls while ABS acts, and stays within its bounds', () => {
    const esc = new Esc(SEDAN);
    const state = aidsState();
    state.abs.active = true;
    const s = sensors();
    s.longitudinalAcceleration = -0.02 * GRAVITY;
    run(esc, s, state, 5000);
    expect(esc.frictionEstimate).toBe(ESC_FRICTION_ESTIMATE_MIN);
  });

  it('reads nothing of the surface: AidsSensors carries no surface or friction', () => {
    const keys = Object.keys(sensors()).sort();
    expect(keys).toEqual(
      [
        'brakePressure',
        'dt',
        'forwardSpeed',
        'input',
        'lateralAcceleration',
        'lateralSpeed',
        'longitudinalAcceleration',
        'roadWheelAngle',
        'slipAngle',
        'slipRatio',
        'steeringWheelAngle',
        'wheelSpin',
        'yawRate',
        'yawRateTarget',
      ].sort(),
    );
  });

  it('reset goes back to the start of a run', () => {
    const esc = new Esc(SEDAN);
    run(esc, turning(0.6, 0.1), aidsState(false), 300);
    esc.reset();
    const fresh = new Esc(SEDAN);
    expect({ ...esc }).toEqual({ ...fresh });
  });
});

describe('ESC in the car', () => {
  function car(speedKmh: number) {
    const ground = new FlatGround(0, 'packedSnow');
    const aids = createDriverAids(SEDAN);
    const vehicle = createVehicle(
      SEDAN,
      {
        position: { x: 0, y: SEDAN.cgHeight, z: 0 },
        heading: 0,
        speed: kmhToMetresPerSecond(speedKmh),
      },
      aids,
    );
    settleVehicle(vehicle, ground);
    return { ground, aids, vehicle };
  }

  /** A hard left then right steer on snow at 70 km/h: enough to make ESC act. */
  function swerve(k: number): number {
    return k < 700 ? 0.25 : k < 1600 ? -0.25 : 0;
  }

  it('is the car’s ESC', () => {
    expect(car(50).aids.esc).toBeInstanceOf(Esc);
  });

  it('off means off: no brake override, no torque cut, never active', () => {
    const { ground, vehicle } = car(70);
    const inp = driverInput({ aids: { abs: true, tcs: false, esc: false } });
    for (let k = 0; k < 4000; k++) {
      inp.steer = swerve(k);
      stepVehicle(vehicle, inp, DT, ground);
      expect(vehicle.state.aids.esc.active).toBe(false);
      expect(vehicle.state.aids.esc.wheels).toEqual([false, false, false, false]);
      expect(vehicle.state.aids.esc.torqueCut).toBe(0);
      expect(vehicle.brakes.overridden).toEqual([false, false, false, false]);
    }
  });

  it('acts in the same swerve with ESC on', () => {
    const { ground, vehicle } = car(70);
    const inp = driverInput();
    let active = 0;
    for (let k = 0; k < 4000; k++) {
      inp.steer = swerve(k);
      stepVehicle(vehicle, inp, DT, ground);
      if (vehicle.state.aids.esc.active) active++;
    }
    expect(active).toBeGreaterThan(100);
  });

  it('stays out of a straight-line ABS stop on snow', () => {
    const stop = (esc: boolean) => {
      const { ground, vehicle } = car(50);
      const inp = driverInput({ brake: 1, aids: { abs: true, tcs: false, esc } });
      let distance = 0;
      let active = false;
      while (vehicle.state.speed > 0.05 && vehicle.state.time < 10) {
        stepVehicle(vehicle, inp, DT, ground);
        distance += vehicle.state.speed * DT;
        active ||= vehicle.state.aids.esc.active;
      }
      return { distance, active };
    };
    const on = stop(true);
    expect(on.active).toBe(false);
    expect(on.distance).toBe(stop(false).distance);
  });

  it('is deterministic: the same run twice gives bit-identical states', () => {
    const runOnce = () => {
      const { ground, vehicle } = car(70);
      const inp = driverInput();
      const snapshots: Float64Array[] = [];
      for (let k = 0; k < 4000; k++) {
        inp.steer = swerve(k);
        stepVehicle(vehicle, inp, DT, ground);
        if (k % 250 === 0) snapshots.push(new Float64Array(encodeVehicleState(vehicle.state)));
      }
      return snapshots;
    };
    expect(runOnce()).toEqual(runOnce());
  });

  it('reuses its arrays every step (no allocation in the step)', () => {
    const { ground, aids, vehicle } = car(70);
    const esc = aids.esc as Esc;
    const objects = () => [
      esc.pressureLimit,
      vehicle.state.aids,
      vehicle.state.aids.esc,
      vehicle.state.aids.esc.wheels,
    ];
    const before = objects();
    const inp = driverInput();
    for (let k = 0; k < 4000; k++) {
      inp.steer = swerve(k);
      stepVehicle(vehicle, inp, DT, ground);
    }
    objects().forEach((o, i) => expect(o).toBe(before[i]));
  });
});
