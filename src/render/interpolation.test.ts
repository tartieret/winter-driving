import { describe, expect, it } from 'vitest';
import { eulerFromOrientation, orientationFromEuler } from '../physics/frames';
import type { Quat, VehicleState } from '../physics/types';
import { PROTOCOL_VERSION, type SnapshotMessage } from '../worker/protocol';
import { encodeVehicleState } from '../worker/stateCodec';
import { circleDriveState } from './devStream';
import {
  SNAPSHOT_INTERVAL_S,
  SnapshotBuffer,
  cloneVehicleState,
  interpolateVehicleState,
  lerpAngle,
  lerpSpinAngle,
  slerpQuat,
} from './interpolation';
import { GENERIC_SEDAN_DIMENSIONS } from './sedan';

const dims = GENERIC_SEDAN_DIMENSIONS;
const TWO_PI = 2 * Math.PI;

function stateAt(timeS: number): VehicleState {
  return circleDriveState(timeS, Math.round(timeS * 1000), dims);
}

function quatAngle(a: Quat, b: Quat): number {
  const dot = Math.abs(a.x * b.x + a.y * b.y + a.z * b.z + a.w * b.w);
  return 2 * Math.acos(Math.min(1, dot));
}

const negate = (q: Quat): Quat => ({ x: -q.x, y: -q.y, z: -q.z, w: -q.w });

describe('slerpQuat', () => {
  it('returns the ends at t = 0 and t = 1', () => {
    const a = orientationFromEuler(0.3, 0.05, -0.02);
    const b = orientationFromEuler(0.9, -0.04, 0.03);
    const out = { x: 0, y: 0, z: 0, w: 1 };
    expect(quatAngle(slerpQuat(a, b, 0, out), a)).toBeLessThan(1e-7);
    expect(quatAngle(slerpQuat(a, b, 1, out), b)).toBeLessThan(1e-7);
  });

  it('turns at a constant rate between two headings', () => {
    const a = orientationFromEuler(0.2, 0, 0);
    const b = orientationFromEuler(1.0, 0, 0);
    const out = { x: 0, y: 0, z: 0, w: 1 };
    for (const t of [0.25, 0.5, 0.75]) {
      slerpQuat(a, b, t, out);
      expect(eulerFromOrientation(out).heading).toBeCloseTo(0.2 + 0.8 * t, 12);
      expect(Math.hypot(out.x, out.y, out.z, out.w)).toBeCloseTo(1, 12);
    }
  });

  it('takes the short way when the second quaternion has the opposite sign (q and -q)', () => {
    const a = orientationFromEuler(0.2, 0, 0);
    const b = negate(orientationFromEuler(0.4, 0, 0));
    const out = { x: 0, y: 0, z: 0, w: 1 };
    slerpQuat(a, b, 0.5, out);
    // Through 0.3 rad, not a near full turn the other way round.
    expect(eulerFromOrientation(out).heading).toBeCloseTo(0.3, 12);
    expect(quatAngle(out, a)).toBeCloseTo(0.1, 12);
  });

  it('takes the short way across heading ±π', () => {
    const a = orientationFromEuler(Math.PI - 0.1, 0, 0);
    const b = orientationFromEuler(-Math.PI + 0.1, 0, 0);
    const out = { x: 0, y: 0, z: 0, w: 1 };
    slerpQuat(a, b, 0.5, out);
    expect(Math.abs(eulerFromOrientation(out).heading)).toBeCloseTo(Math.PI, 12);
  });

  it('blends identical orientations without dividing by zero', () => {
    const a = orientationFromEuler(1, 0.1, 0.1);
    const out = { x: 0, y: 0, z: 0, w: 1 };
    slerpQuat(a, { ...a }, 0.5, out);
    expect(quatAngle(out, a)).toBeLessThan(1e-7);
    slerpQuat(a, negate(a), 0.5, out);
    expect(quatAngle(out, a)).toBeLessThan(1e-7);
  });
});

describe('angle interpolation', () => {
  it('interpolates the heading along the shorter arc across ±π', () => {
    expect(lerpAngle(Math.PI - 0.1, -Math.PI + 0.1, 0.25)).toBeCloseTo(Math.PI - 0.05, 12);
    expect(lerpAngle(Math.PI - 0.1, -Math.PI + 0.1, 0.75)).toBeCloseTo(-Math.PI + 0.05, 12);
  });

  it('carries the wheel spin angle across the 2π wrap, in [0, 2π)', () => {
    const dt = SNAPSHOT_INTERVAL_S;
    const rate = 0.4 / dt; // 0.4 rad per snapshot, rolling forward
    const a = TWO_PI - 0.1;
    const b = 0.3; // a + 0.4, wrapped
    const mid = lerpSpinAngle(a, b, rate, rate, dt, 0.5);
    expect(mid).toBeCloseTo(0.1, 12);
    const early = lerpSpinAngle(a, b, rate, rate, dt, 0.125);
    expect(early).toBeCloseTo(TWO_PI - 0.05, 12);
    for (const t of [0, 0.1, 0.25, 0.5, 0.9, 1]) {
      const v = lerpSpinAngle(a, b, rate, rate, dt, t);
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(TWO_PI);
    }
  });

  it('carries a wheel spinning backward across the 0 wrap', () => {
    const dt = SNAPSHOT_INTERVAL_S;
    const rate = -0.4 / dt;
    expect(lerpSpinAngle(0.1, TWO_PI - 0.3, rate, rate, dt, 0.5)).toBeCloseTo(TWO_PI - 0.1, 12);
  });

  it('follows the spin rate when the wheel turns more than half a turn between snapshots', () => {
    const dt = SNAPSHOT_INTERVAL_S;
    // 4 rad per snapshot (about 130 km/h on a 0.33 m wheel): shortest-arc would go backward.
    const rate = 4 / dt;
    const a = 1;
    const b = (a + 4) % TWO_PI;
    expect(lerpSpinAngle(a, b, rate, rate, dt, 0.5)).toBeCloseTo(3, 12);
    // More than a full turn: 7 rad per snapshot.
    const fast = 7 / dt;
    const c = (a + 7) % TWO_PI;
    expect(lerpSpinAngle(a, c, fast, fast, dt, 0.5)).toBeCloseTo(4.5, 12);
  });
});

describe('interpolateVehicleState', () => {
  it('blends pose, wheel angles and scalars between two snapshots', () => {
    const a = stateAt(1);
    const b = stateAt(1 + SNAPSHOT_INTERVAL_S);
    const truth = stateAt(1 + SNAPSHOT_INTERVAL_S / 2);
    const out = interpolateVehicleState(a, b, 0.5, cloneVehicleState(a));
    expect(out.time).toBeCloseTo(truth.time, 12);
    // A chord of the circle: within the sagitta, R(1 - cos(Δψ/2)), a fraction of a millimetre.
    expect(
      Math.hypot(out.position.x - truth.position.x, out.position.z - truth.position.z),
    ).toBeLessThan(1e-3);
    expect(quatAngle(out.orientation, truth.orientation)).toBeLessThan(1e-9);
    expect(out.heading).toBeCloseTo(truth.heading, 9);
    for (let i = 0; i < 4; i++) {
      const w = out.wheels[i as 0 | 1 | 2 | 3];
      const t = truth.wheels[i as 0 | 1 | 2 | 3];
      expect(w.spinAngle).toBeCloseTo(t.spinAngle, 9);
      expect(w.steerAngle).toBeCloseTo(t.steerAngle, 12);
    }
    expect(out.speed).toBeCloseTo(truth.speed, 12);
  });

  it('handles a quaternion sign flip between snapshots', () => {
    const a = stateAt(2);
    const b = stateAt(2 + SNAPSHOT_INTERVAL_S);
    const flipped = { ...b, orientation: negate(b.orientation) };
    const out = interpolateVehicleState(a, flipped, 0.5, cloneVehicleState(a));
    const truth = stateAt(2 + SNAPSHOT_INTERVAL_S / 2);
    expect(quatAngle(out.orientation, truth.orientation)).toBeLessThan(1e-9);
  });

  it('takes discrete fields from the nearer snapshot', () => {
    const a = stateAt(1);
    const b = cloneVehicleState(stateAt(1 + SNAPSHOT_INTERVAL_S));
    b.powertrain.gear = 3;
    b.collision = true;
    b.aids.abs = { ...b.aids.abs, active: true, phase: ['hold', 'hold', 'off', 'off'] };
    const out = cloneVehicleState(a);
    interpolateVehicleState(a, b, 0.4, out);
    expect(out.powertrain.gear).toBe(2);
    expect(out.collision).toBe(false);
    expect(out.step).toBe(a.step);
    interpolateVehicleState(a, b, 0.6, out);
    expect(out.powertrain.gear).toBe(3);
    expect(out.collision).toBe(true);
    expect(out.aids.abs.active).toBe(true);
    expect(out.aids.abs.phase[0]).toBe('hold');
    expect(out.step).toBe(b.step);
  });

  it('never writes to the snapshots it reads', () => {
    const a = stateAt(1);
    const b = stateAt(1 + SNAPSHOT_INTERVAL_S);
    const aBefore = JSON.stringify(a);
    const bBefore = JSON.stringify(b);
    interpolateVehicleState(a, b, 0.3, cloneVehicleState(a));
    expect(JSON.stringify(a)).toBe(aBefore);
    expect(JSON.stringify(b)).toBe(bBefore);
  });
});

function message(runId: number, state: VehicleState): SnapshotMessage {
  return {
    type: 'snapshot',
    v: PROTOCOL_VERSION,
    runId,
    time: state.time,
    step: state.step,
    state: encodeVehicleState(state),
  };
}

describe('SnapshotBuffer', () => {
  it('returns nothing before the first snapshot, then the snapshot itself', () => {
    const buffer = new SnapshotBuffer();
    buffer.startRun(1);
    expect(buffer.sample(0)).toBeUndefined();
    buffer.push(1, stateAt(0.5));
    expect(buffer.sample(0)?.time).toBe(0.5);
  });

  it('decodes snapshot messages and drops those of other runs', () => {
    const buffer = new SnapshotBuffer();
    expect(buffer.pushMessage(message(1, stateAt(0)))).toBe(false); // no run started yet
    buffer.startRun(2);
    expect(buffer.pushMessage(message(1, stateAt(0.1)))).toBe(false);
    expect(buffer.pushMessage(message(2, stateAt(0.2)))).toBe(true);
    expect(buffer.size).toBe(1);
    expect(buffer.newest?.time).toBe(0.2);
    // A new run forgets the old snapshots, and late ones of the old run are dropped.
    buffer.startRun(3);
    expect(buffer.size).toBe(0);
    expect(buffer.pushMessage(message(2, stateAt(0.3)))).toBe(false);
    expect(buffer.sample(1)).toBeUndefined();
  });

  it('drops snapshots that are not newer than the newest, and keeps only its capacity', () => {
    const buffer = new SnapshotBuffer({ capacity: 3 });
    buffer.startRun(1);
    for (let i = 0; i < 6; i++) buffer.push(1, stateAt(i * SNAPSHOT_INTERVAL_S));
    expect(buffer.push(1, stateAt(2 * SNAPSHOT_INTERVAL_S))).toBe(false);
    expect(buffer.size).toBe(3);
    expect(buffer.newest?.time).toBeCloseTo(5 * SNAPSHOT_INTERVAL_S, 12);
  });

  it('renders one snapshot interval behind the newest and moves smoothly at any frame rate', () => {
    for (const frameRateHz of [30, 60, 75, 144, 240]) {
      const buffer = new SnapshotBuffer();
      buffer.startRun(1);
      const frameS = 1 / frameRateHz;
      let nextSnapshotS = 0;
      let previous: number | undefined;
      const increments: number[] = [];
      const lags: number[] = [];
      for (let nowS = 0; nowS < 3; nowS += frameS) {
        while (nextSnapshotS <= nowS) {
          // Snapshot times on the 1 ms grid, as the worker posts them.
          buffer.push(1, stateAt(Math.floor(nextSnapshotS * 1000) / 1000));
          nextSnapshotS += SNAPSHOT_INTERVAL_S;
        }
        const state = buffer.sample(nowS);
        if (!state) throw new Error('no state');
        if (nowS > 1) {
          if (previous !== undefined) increments.push(state.time - previous);
          lags.push(nowS - state.time);
        }
        previous = state.time;
      }
      // The render clock advances with the wall clock, never backward, never in jumps.
      for (const d of increments) {
        expect(d).toBeGreaterThan(0);
        expect(d).toBeLessThan(frameS * 1.6);
      }
      // About one snapshot interval of latency, never more than two.
      const meanLag = lags.reduce((s, x) => s + x, 0) / lags.length;
      expect(meanLag).toBeGreaterThan(SNAPSHOT_INTERVAL_S * 0.5);
      expect(meanLag).toBeLessThan(SNAPSHOT_INTERVAL_S * 2);
    }
  });

  it('absorbs jitter in snapshot arrival without stepping back or jumping', () => {
    const buffer = new SnapshotBuffer();
    buffer.startRun(1);
    const jitterS = [0, 0.004, -0.003, 0.006, -0.005, 0.002, 0.007, -0.001];
    const frameS = 1 / 144;
    let n = 0;
    let previous: number | undefined;
    for (let nowS = 0; nowS < 3; nowS += frameS) {
      // Snapshot n is due at n/60 s but reaches the main thread a few milliseconds early or late.
      while (n * SNAPSHOT_INTERVAL_S + (jitterS[n % jitterS.length] ?? 0) <= nowS) {
        buffer.push(1, stateAt(Math.floor(n * SNAPSHOT_INTERVAL_S * 1000) / 1000));
        n++;
      }
      const t = buffer.sample(nowS)?.time;
      if (t === undefined) throw new Error('no state');
      if (previous !== undefined && nowS > 0.5) {
        expect(t - previous).toBeGreaterThan(0);
        expect(t - previous).toBeLessThan(frameS * 1.6);
      }
      previous = t;
    }
  });

  it('keeps interpolating after a burst of late snapshots', () => {
    const buffer = new SnapshotBuffer({ capacity: 4 });
    buffer.startRun(1);
    let n = 0;
    let nowS = 0;
    const frameS = 1 / 60;
    const pushUpTo = (timeS: number): void => {
      while (n * SNAPSHOT_INTERVAL_S <= timeS + 1e-9)
        buffer.push(1, stateAt(n++ * SNAPSHOT_INTERVAL_S));
    };
    for (; nowS < 1; nowS += frameS) {
      pushUpTo(nowS);
      buffer.sample(nowS);
    }
    // The worker stalls for 100 ms (frames go on, the clock holds the newest snapshot), then
    // posts its backlog at once.
    const stallEndS = nowS + 0.1;
    for (; nowS < stallEndS; nowS += frameS) buffer.sample(nowS);
    let previous = buffer.sample(nowS)?.time ?? 0;
    pushUpTo(nowS);
    const times: number[] = [];
    // A 144 Hz display: several frames per snapshot, so a frozen clock would repeat a time.
    for (let i = 0; i < 60; i++) {
      const t = buffer.sample(nowS)?.time ?? 0;
      times.push(t);
      nowS += 1 / 144;
      pushUpTo(nowS);
    }
    // Within the snapshots held, and moving forward every frame (not frozen on the oldest).
    for (const t of times) {
      expect(t).toBeGreaterThan(previous);
      previous = t;
    }
  });

  describe('when the worker runs slow (spec 2: the simulation slows, no step is skipped)', () => {
    // A 144 Hz display for 5 s. The simulation advances at `speed` of real time. `postEveryS`: the
    // worker posts a snapshot every 1/60 s of simulation time (arrivals spread out), or every
    // 1/60 s of wall time (each snapshot advances less). Counts frames that repeat the previous
    // render time, and the largest step between frames.
    function slowRun(speed: number, cadence: 'simulation' | 'wall') {
      const buffer = new SnapshotBuffer();
      buffer.startRun(1);
      const frameS = 1 / 144;
      const arrivalS = cadence === 'simulation' ? SNAPSHOT_INTERVAL_S / speed : SNAPSHOT_INTERVAL_S;
      let n = 0;
      let previous: number | undefined;
      let repeated = 0;
      let frames = 0;
      let largestStepS = 0;
      for (let i = 0; i * frameS < 5; i++) {
        const nowS = i * frameS;
        while (n * arrivalS <= nowS) {
          const simS = n * arrivalS * speed;
          buffer.push(1, stateAt(Math.floor(simS * 1000) / 1000));
          n++;
        }
        const t = buffer.sample(nowS)?.time;
        if (t === undefined) throw new Error('no state');
        if (nowS > 1 && previous !== undefined) {
          frames++;
          if (t <= previous) repeated++;
          largestStepS = Math.max(largestStepS, t - previous);
        }
        previous = t;
      }
      return { repeated, frames, largestStepS, rate: buffer.simulationRate };
    }

    for (const speed of [0.5, 0.3]) {
      for (const cadence of ['simulation', 'wall'] as const) {
        it(`slows the picture smoothly at ${speed}x, snapshots on the ${cadence} clock`, () => {
          const run = slowRun(speed, cadence);
          expect(run.frames).toBeGreaterThan(500);
          expect(run.repeated).toBe(0);
          // Each frame moves by about speed x frame time: no catch-up then freeze.
          expect(run.largestStepS).toBeLessThan((speed / 144) * 1.6);
          expect(run.rate).toBeCloseTo(speed, 1);
        });
      }
    }

    it('reads real time as rate 1', () => {
      const run = slowRun(1, 'simulation');
      expect(run.repeated).toBe(0);
      expect(run.rate).toBeGreaterThan(0.95);
      expect(run.rate).toBeLessThanOrEqual(1);
    });
  });

  it('holds the newest snapshot when snapshots stop (pause), without stepping back', () => {
    const buffer = new SnapshotBuffer();
    buffer.startRun(1);
    for (let i = 0; i <= 10; i++) buffer.push(1, stateAt(i * SNAPSHOT_INTERVAL_S));
    buffer.sample(0);
    let state = buffer.sample(1); // a second later, no new snapshot
    expect(state?.time).toBeCloseTo(10 * SNAPSHOT_INTERVAL_S, 12);
    buffer.push(1, stateAt(11 * SNAPSHOT_INTERVAL_S));
    state = buffer.sample(1.02);
    expect(state?.time).toBeGreaterThan(10 * SNAPSHOT_INTERVAL_S);
    expect(state?.time).toBeLessThanOrEqual(11 * SNAPSHOT_INTERVAL_S);
    // Snapshots resume at 60 Hz: the clock keeps moving forward and eases back behind the newest.
    let last = state?.time ?? 0;
    let nowS = 1.02;
    for (let i = 12; i < 80; i++) {
      buffer.push(1, stateAt(i * SNAPSHOT_INTERVAL_S));
      nowS += SNAPSHOT_INTERVAL_S;
      const t = buffer.sample(nowS)?.time ?? 0;
      expect(t).toBeGreaterThanOrEqual(last);
      last = t;
    }
    expect(79 * SNAPSHOT_INTERVAL_S - last).toBeGreaterThan(SNAPSHOT_INTERVAL_S * 0.5);
  });

  it('reuses one output object and leaves the stored snapshots untouched', () => {
    const buffer = new SnapshotBuffer();
    buffer.startRun(1);
    const a = stateAt(0);
    const b = stateAt(SNAPSHOT_INTERVAL_S);
    buffer.push(1, a);
    buffer.push(1, b);
    const before = JSON.stringify([a, b]);
    const first = buffer.stateAt(SNAPSHOT_INTERVAL_S * 0.3);
    const second = buffer.stateAt(SNAPSHOT_INTERVAL_S * 0.6);
    expect(first).toBe(second);
    expect(first).not.toBe(a);
    expect(first).not.toBe(b);
    expect(JSON.stringify([a, b])).toBe(before);
  });
});
