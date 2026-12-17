import { describe, expect, it } from 'vitest';
import type { DriverInput, VehicleState, WheelState } from '../physics/types';
import { SCENARIO_FORMAT_VERSION } from '../scenarios/types';
import { STATE_SLOT_COUNT, decodeVehicleState, encodeVehicleState } from '../worker/stateCodec';
import type { InputRun, ReplayRecord } from './replay';
import { STATE_LAYOUT_VERSION } from '../worker/stateCodec';
import {
  MAX_REPLAY_STEPS,
  PEDAL_SCALE,
  REPLAY_FORMAT_VERSION,
  REPLAY_MAGIC,
  STEER_SCALE,
  appendInput,
  decodeReplay,
  encodeReplay,
  inputAtStep,
  quantiseInput,
} from './replay';

const STEP_S = 0.001;

function input(steer: number, throttle: number, brake: number): DriverInput {
  return { steer, throttle, brake, handbrake: false, aids: { abs: true, tcs: true, esc: false } };
}

/** A plausible state at `step`; values vary with time so a mixed-up snapshot fails equality. */
function stateAt(step: number, drive: DriverInput): VehicleState {
  const t = step * STEP_S;
  const wheel = (i: number): WheelState => ({
    steerAngle: i < 2 ? 0.05 * Math.sin(t) : 0,
    spinRate: 40 + Math.cos(t + i),
    spinAngle: (t * 40 + i) % (2 * Math.PI),
    slipRatio: -0.05 * Math.sin(t * 2 + i),
    slipAngle: 0.03 * Math.sin(t * 3 + i),
    load: 3500 + 200 * Math.sin(t + i),
    forceLong: -1500 * Math.sin(t),
    forceLat: 800 * Math.cos(t + i),
    frictionUse: 0.5 + 0.4 * Math.sin(t + i),
    suspensionCompression: 0.08 + 0.01 * Math.sin(t),
    inContact: true,
    surface: i % 2 === 0 ? 'packedSnow' : 'dryAsphalt',
    brakeTorque: 300 * drive.brake,
    driveTorque: 200 * drive.throttle,
  });
  return {
    time: t,
    step,
    position: { x: -100 + t, y: 0.5, z: -20 * t },
    orientation: { x: 0, y: Math.sin(t / 20), z: 0, w: Math.cos(t / 20) },
    velocityWorld: { x: 1, y: 0, z: -20 },
    angularVelocityWorld: { x: 0, y: 0.1 * Math.sin(t), z: 0 },
    velocity: { x: 20 - 0.1 * t, y: 0.3 * Math.sin(t), z: 0 },
    angularVelocity: { x: 0.01, y: -0.02, z: 0.1 * Math.sin(t) },
    acceleration: { x: -1, y: 2 * Math.cos(t), z: 0 },
    speed: 20 - 0.1 * t,
    heading: Math.sin(t / 10),
    bodySlipAngle: 0.02 * Math.sin(t),
    roll: 0.01,
    pitch: -0.005,
    yawRateTarget: 0.12 * Math.sin(t),
    steeringWheelAngle: drive.steer * 7.85,
    roadWheelAngle: drive.steer * 0.55,
    wheels: [wheel(0), wheel(1), wheel(2), wheel(3)],
    frontFrictionUse: 0.6,
    rearFrictionUse: 0.4,
    powertrain: { engineRpm: 2500, engineTorque: 120, gear: 3, clutch: 1 },
    aids: {
      abs: {
        enabled: true,
        active: drive.brake > 0.5,
        wheels: [drive.brake > 0.5, false, false, true],
        phase: ['off', 'build', 'hold', 'release'],
      },
      tcs: { enabled: true, active: false, wheels: [false, false, false, false], torqueCut: 0 },
      esc: {
        enabled: false,
        active: false,
        wheels: [false, false, false, false],
        torqueCut: 0,
        frictionEstimate: 0.3,
      },
    },
    input: drive,
    collision: false,
  };
}

/**
 * A 90 s drill run: input sampled at a 60 Hz display rate (the worker holds each one until the
 * next), a keyboard-like ramped steer and pedals, an ABS stop at the end, and a snapshot every
 * 1/60 s.
 */
function ninetySecondRun(): ReplayRecord {
  const totalSteps = 90_000;
  const inputs: InputRun[] = [];
  const snapshots: VehicleState[] = [];
  let current = input(0, 0, 0);
  let nextSnapshotTime = 0;
  snapshots.push(stateAt(0, current));
  nextSnapshotTime += 1 / 60;
  for (let step = 1; step <= totalSteps; step++) {
    const t = step * STEP_S;
    // A new input sample every display frame (about 16.7 steps).
    if (Math.floor((step - 1) / (1000 / 60)) !== Math.floor((step - 2) / (1000 / 60))) {
      const braking = t > 80;
      current = {
        steer: Math.max(-1, Math.min(1, 0.6 * Math.sin(t / 3))),
        throttle: braking ? 0 : 0.3 + 0.2 * Math.sin(t / 7),
        brake: braking ? Math.min(1, (t - 80) * 2) : 0,
        handbrake: false,
        aids: { abs: true, tcs: true, esc: t < 45 },
      };
    }
    appendInput(inputs, current);
    if (t + 1e-9 >= nextSnapshotTime) {
      snapshots.push(stateAt(step, current));
      nextSnapshotTime += 1 / 60;
    }
  }
  return {
    header: {
      scenarioId: 'drill1StraightBrake',
      scenarioFormatVersion: SCENARIO_FORMAT_VERSION,
      physicsStep: STEP_S,
      start: {
        road: 'pad',
        station: 10,
        offset: -1.75,
        relativeHeading: 0,
        speed: 13.9,
        gear: 3,
        aids: { abs: true, tcs: true, esc: true },
        driverMayChangeAids: false,
      },
    },
    inputs,
    snapshots,
    events: [
      { kind: 'skidOnset', time: 81.2, value: 0.07 },
      { kind: 'recovery', time: 82.5 },
    ],
    end: { reason: 'stopped', time: totalSteps * STEP_S, step: totalSteps },
  };
}

/** A small record for the corruption tests. */
function smallRun(): ReplayRecord {
  const inputs: InputRun[] = [];
  const a = input(0.25, 0.5, 0);
  const b = input(-0.5, 0, 0.8);
  for (let i = 0; i < 10; i++) appendInput(inputs, a);
  for (let i = 0; i < 7; i++) appendInput(inputs, b);
  return {
    header: {
      scenarioId: 'tiny',
      scenarioFormatVersion: SCENARIO_FORMAT_VERSION,
      physicsStep: STEP_S,
      start: {
        road: 'r',
        station: 0,
        offset: 0,
        relativeHeading: 0.1,
        speed: 5,
        gear: 1,
        aids: { abs: true, tcs: false, esc: true },
        driverMayChangeAids: true,
      },
    },
    inputs,
    snapshots: [stateAt(0, a), stateAt(9, a), stateAt(17, b)],
    events: [{ kind: 'skidOnset', time: 0.012, value: -0.5 }],
    end: { reason: 'timeLimit', time: 0.017, step: 17 },
  };
}

/** The state as an f32 snapshot stores it: each slot rounded to single precision. */
function asFloat32(state: VehicleState): VehicleState {
  const buffer = encodeVehicleState(state);
  const slots = new Float64Array(buffer);
  for (let i = 0; i < slots.length; i++) slots[i] = Math.fround(slots[i] as number);
  return decodeVehicleState(buffer);
}

function decodeOk(buffer: ArrayBuffer): ReplayRecord {
  const result = decodeReplay(buffer);
  if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
  return result.record;
}

describe('replay record round trip', () => {
  it('decodes exactly what was encoded at f64 precision', () => {
    const record = smallRun();
    expect(decodeOk(encodeReplay(record, { snapshotPrecision: 8 }))).toEqual(record);
  });

  it('decodes f32 snapshots to the single-precision values, everything else exact', () => {
    const record = smallRun();
    const decoded = decodeOk(encodeReplay(record));
    expect(decoded.header).toEqual(record.header);
    expect(decoded.inputs).toEqual(record.inputs);
    expect(decoded.events).toEqual(record.events);
    expect(decoded.end).toEqual(record.end);
    expect(decoded.snapshots).toEqual(record.snapshots.map(asFloat32));
    expect(decoded.snapshots.map((s) => s.step)).toEqual([0, 9, 17]);
  });

  it('keeps an event without a value without one', () => {
    const record = smallRun();
    record.events = [{ kind: 'recovery', time: 0.01 }];
    const decoded = decodeOk(encodeReplay(record));
    expect(decoded.events[0]).toEqual({ kind: 'recovery', time: 0.01 });
    expect(decoded.events[0]).not.toHaveProperty('value');
  });

  it('round-trips non-ASCII strings', () => {
    const record = smallRun();
    record.header.scenarioId = 'route-é-雪';
    expect(decodeOk(encodeReplay(record)).header.scenarioId).toBe('route-é-雪');
  });

  it('writes little-endian bytes: magic, then version 1 as 01 00', () => {
    const bytes = new Uint8Array(encodeReplay(smallRun()));
    expect(Array.from(bytes.slice(0, 6))).toEqual([
      0x57,
      0x44,
      0x52,
      0x50,
      REPLAY_FORMAT_VERSION,
      0,
    ]);
  });
});

describe('driver input encoding', () => {
  it('quantises steer to 1/32767 and pedals to 1/65535', () => {
    const q = quantiseInput(input(0.123456789, 0.987654321, 0.5));
    expect(Math.abs(q.steer - 0.123456789)).toBeLessThanOrEqual(0.5 / STEER_SCALE);
    expect(Math.abs(q.throttle - 0.987654321)).toBeLessThanOrEqual(0.5 / PEDAL_SCALE);
    expect(quantiseInput(input(-1, 1, 0))).toEqual(input(-1, 1, 0));
  });

  it('quantiseInput is idempotent, so the recorded input is the one the physics used', () => {
    let seed = 987654321;
    const next = () => {
      seed = (seed * 1103515245 + 12345) % 2 ** 31;
      return seed / 2 ** 31;
    };
    for (let i = 0; i < 10_000; i++) {
      const once = quantiseInput(input(next() * 2 - 1, next(), next()));
      expect(quantiseInput(once)).toEqual(once);
    }
    for (const edge of [input(-1, 0, 0), input(1, 1, 1), input(1e-9, 1e-9, 1 - 1e-9)]) {
      const once = quantiseInput(edge);
      expect(quantiseInput(once)).toEqual(once);
    }
  });

  it('merges steps with the same input into one run and finds the input of each step', () => {
    const runs = smallRun().inputs;
    expect(runs.map((r) => r.stepCount)).toEqual([10, 7]);
    expect(inputAtStep(runs, 1)).toEqual(quantiseInput(input(0.25, 0.5, 0)));
    expect(inputAtStep(runs, 10)).toEqual(quantiseInput(input(0.25, 0.5, 0)));
    expect(inputAtStep(runs, 11)).toEqual(quantiseInput(input(-0.5, 0, 0.8)));
    expect(inputAtStep(runs, 0)).toBeUndefined();
    expect(inputAtStep(runs, 18)).toBeUndefined();
  });

  it('starts a new run when only an aid switch changes', () => {
    const runs: InputRun[] = [];
    appendInput(runs, input(0, 0, 0));
    appendInput(runs, { ...input(0, 0, 0), aids: { abs: false, tcs: true, esc: false } });
    expect(runs).toHaveLength(2);
    expect(runs[1]?.input.aids.abs).toBe(false);
  });
});

describe('a 90 s drill run', () => {
  const record = ninetySecondRun();
  const buffer = encodeReplay(record);

  it('fits under 5 MB encoded', () => {
    const bytes = buffer.byteLength;
    // Reported in the PR: about 2.8 MB at f32, most of it the 60 Hz snapshots.
    console.info(
      `90 s replay: ${bytes} bytes (${(bytes / 2 ** 20).toFixed(2)} MiB), ` +
        `${record.snapshots.length} snapshots, ${record.inputs.length} input runs, ` +
        `f64 would be ${encodeReplay(record, { snapshotPrecision: 8 }).byteLength} bytes`,
    );
    expect(record.snapshots.length).toBe(5401);
    expect(bytes).toBeLessThan(5 * 2 ** 20);
  });

  it('round-trips', () => {
    const decoded = decodeOk(buffer);
    expect(decoded.inputs).toEqual(record.inputs);
    expect(decoded.snapshots).toEqual(record.snapshots.map(asFloat32));
    expect(decoded.end).toEqual(record.end);
  });

  it('carries every channel of the telemetry strip (spec 8.3)', () => {
    const decoded = decodeOk(buffer);
    const step = 81_500;
    // Inputs of every step: steering, throttle, brake.
    const drive = inputAtStep(decoded.inputs, step);
    expect(drive?.brake).toBeGreaterThan(0.9);
    expect(drive?.throttle).toBe(0);
    // The snapshot nearest that step.
    const snap = decoded.snapshots.find((s) => s.step >= step);
    if (snap === undefined) throw new Error('no snapshot');
    const telemetry = {
      speed: snap.speed,
      steeringWheelAngle: snap.steeringWheelAngle,
      frontSlipAngle: [snap.wheels[0].slipAngle, snap.wheels[1].slipAngle],
      rearSlipAngle: [snap.wheels[2].slipAngle, snap.wheels[3].slipAngle],
      yawRate: snap.angularVelocity.z,
      yawRateTarget: snap.yawRateTarget,
      abs: snap.aids.abs.active,
      tcs: snap.aids.tcs.active,
      esc: snap.aids.esc.active,
    };
    for (const v of Object.values(telemetry).flat()) {
      expect(typeof v === 'boolean' || Number.isFinite(v)).toBe(true);
    }
    expect(telemetry.abs).toBe(true);
    // Event markers.
    expect(decoded.events.map((e) => e.kind)).toEqual(['skidOnset', 'recovery']);
    // Aid switches: at the start, and per step (ESC switched off at 45 s).
    expect(decoded.header.start.aids.esc).toBe(true);
    expect(inputAtStep(decoded.inputs, 50_000)?.aids.esc).toBe(false);
  });
});

describe('decodeReplay rejects bad data', () => {
  const good = encodeReplay(smallRun());

  function patched(edit: (view: DataView, bytes: Uint8Array) => void): ArrayBuffer {
    const copy = good.slice(0);
    edit(new DataView(copy), new Uint8Array(copy));
    return copy;
  }

  function codeOf(buffer: unknown): string | undefined {
    const result = decodeReplay(buffer);
    return result.ok ? undefined : result.error.code;
  }

  it('accepts the unmodified buffer', () => {
    expect(codeOf(good)).toBeUndefined();
  });

  it('rejects something that is not an ArrayBuffer', () => {
    expect(codeOf(new Uint8Array(good))).toBe('notAReplay');
    expect(codeOf(null)).toBe('notAReplay');
  });

  it('rejects a wrong magic number', () => {
    expect(codeOf(patched((_, b) => (b[0] = 0x58)))).toBe('notAReplay');
    expect(codeOf(new ArrayBuffer(0))).toBe('notAReplay');
  });

  it('rejects other versions', () => {
    expect(codeOf(patched((v) => v.setUint16(4, REPLAY_FORMAT_VERSION + 1, true)))).toBe(
      'unsupportedVersion',
    );
    expect(codeOf(patched((v) => v.setUint16(6, 99, true)))).toBe('unsupportedVersion');
    expect(codeOf(patched((v) => v.setUint16(8, 99, true)))).toBe('unsupportedVersion');
  });

  it('rejects every truncation, and trailing bytes', () => {
    for (let length = 0; length < good.byteLength; length++) {
      const code = codeOf(good.slice(0, length));
      expect(code, `truncated to ${length} bytes`).toMatch(/^(notAReplay|badLength)$/);
    }
    const longer = new Uint8Array(good.byteLength + 1);
    longer.set(new Uint8Array(good));
    expect(codeOf(longer.buffer)).toBe('badLength');
  });

  it('never throws on random corruption', () => {
    // A fixed pseudo-random sequence (no Math.random in tests that must be reproducible).
    let seed = 12345;
    const next = () => {
      seed = (seed * 1103515245 + 12345) % 2 ** 31;
      return seed;
    };
    for (let i = 0; i < 2000; i++) {
      const copy = patched((_, b) => {
        b[next() % b.length] = next() % 256;
      });
      expect(() => decodeReplay(copy)).not.toThrow();
    }
  });

  it('rejects a non-finite number in a snapshot', () => {
    // Snapshot slots start after the header, start part and inputs; find the first by search.
    const record = smallRun();
    record.snapshots = [stateAt(0, input(0, 0, 0))];
    const buffer = encodeReplay(record);
    const view = new DataView(buffer);
    const snapshotBytes = STATE_SLOT_COUNT * 4;
    // The snapshots sit right before the event part, which is 2 + 9 ("skidOnset") + 17 bytes plus
    // its count, then the end part: 2 + 9 ("timeLimit") + 12.
    const endPart = 2 + 9 + 8 + 4;
    const eventPart = 4 + 2 + 9 + 8 + 1 + 8;
    const firstSlot = buffer.byteLength - endPart - eventPart - snapshotBytes;
    view.setFloat32(firstSlot + 4 * 24, Number.NaN, true); // speed
    expect(codeOf(buffer)).toBe('badValue');
  });

  it('rejects an unknown surface code in a snapshot', () => {
    const record = smallRun();
    record.snapshots = [stateAt(0, input(0, 0, 0))];
    const buffer = encodeReplay(record);
    const endPart = 2 + 9 + 8 + 4;
    const eventPart = 4 + 2 + 9 + 8 + 1 + 8;
    const firstSlot = buffer.byteLength - endPart - eventPart - STATE_SLOT_COUNT * 4;
    // Wheel FL surface: slot 71 + 11.
    new DataView(buffer).setFloat32(firstSlot + 4 * 82, 7, true);
    expect(codeOf(buffer)).toBe('badValue');
  });

  it('rejects an end step that disagrees with the inputs', () => {
    expect(codeOf(patched((v) => v.setUint32(v.byteLength - 4, 18, true)))).toBe('badValue');
  });
});

interface HandMade {
  scenarioId: string;
  road: string;
  physicsStep: number;
  speed: number;
  gear: number;
  stepCount: number;
  eventKind: string;
  eventTime: number;
  reason: string;
  endTime: number;
}

/**
 * Writes a record by hand, byte by byte, with one input run, no snapshot and one event, bypassing
 * the encoder's own checks. The defaults make a valid record.
 */
function handMade(overrides: Partial<HandMade> = {}): ArrayBuffer {
  const o: HandMade = {
    scenarioId: 'tiny',
    road: 'r',
    physicsStep: 0.001,
    speed: 5,
    gear: 1,
    stepCount: 17,
    eventKind: 'skidOnset',
    eventTime: 0.01,
    reason: 'stopped',
    endTime: 0.017,
    ...overrides,
  };
  const enc = new TextEncoder();
  const [id, road, kind, reason] = [o.scenarioId, o.road, o.eventKind, o.reason].map((x) =>
    enc.encode(x),
  ) as [Uint8Array, Uint8Array, Uint8Array, Uint8Array];
  const size = 118 + id.length + road.length + kind.length + reason.length;
  const buffer = new ArrayBuffer(size);
  const v = new DataView(buffer);
  const b = new Uint8Array(buffer);
  let at = 0;
  const u8 = (x: number) => v.setUint8((at += 1) - 1, x);
  const u16 = (x: number) => v.setUint16((at += 2) - 2, x, true);
  const u32 = (x: number) => v.setUint32((at += 4) - 4, x, true);
  const f64 = (x: number) => v.setFloat64((at += 8) - 8, x, true);
  const str = (x: Uint8Array) => {
    u16(x.length);
    b.set(x, at);
    at += x.length;
  };
  for (const m of REPLAY_MAGIC) u8(m);
  u16(REPLAY_FORMAT_VERSION);
  u16(STATE_LAYOUT_VERSION);
  u16(SCENARIO_FORMAT_VERSION);
  u8(4);
  u8(0);
  f64(o.physicsStep);
  str(id);
  str(road);
  f64(0); // station
  f64(0); // offset
  f64(0); // relative heading
  f64(o.speed);
  u8(o.gear);
  u8(1); // ABS on
  u32(o.stepCount);
  u32(1); // one input run
  u32(o.stepCount);
  v.setInt16(at, 0, true);
  at += 2;
  u16(0);
  u16(0);
  u8(0);
  u32(0); // no snapshot
  u32(1); // one event
  str(kind);
  f64(o.eventTime);
  u8(0);
  f64(0);
  str(reason);
  f64(o.endTime);
  u32(o.stepCount);
  if (at !== size) throw new Error(`hand-made size ${at} != ${size}`);
  return buffer;
}

describe('decodeReplay refuses records a real run cannot produce', () => {
  function codeOf(buffer: ArrayBuffer): string | undefined {
    const result = decodeReplay(buffer);
    return result.ok ? undefined : result.error.code;
  }

  it('accepts the valid hand-made record', () => {
    expect(codeOf(handMade())).toBeUndefined();
  });

  it("rejects the reviewer's 118-byte record (4.3e9 steps, tiny step, empty strings)", () => {
    const buffer = handMade({
      scenarioId: '',
      road: '',
      physicsStep: 1e-300,
      speed: -1e300,
      gear: 200,
      stepCount: 0xffffffff,
      eventKind: '',
      eventTime: -1,
      reason: '',
      endTime: 0,
    });
    expect(buffer.byteLength).toBe(118);
    expect(codeOf(buffer)).toBe('badValue');
  });

  it('rejects a step count over MAX_REPLAY_STEPS', () => {
    const steps = MAX_REPLAY_STEPS + 1;
    expect(codeOf(handMade({ stepCount: steps, endTime: steps * 0.001 }))).toBe('badValue');
    const max = MAX_REPLAY_STEPS;
    expect(codeOf(handMade({ stepCount: max, endTime: max * 0.001 }))).toBeUndefined();
  });

  it('rejects a physics step outside 1e-4 to 1e-2 s', () => {
    expect(codeOf(handMade({ physicsStep: 1e-300 }))).toBe('badValue');
    expect(codeOf(handMade({ physicsStep: 0 }))).toBe('badValue');
    expect(codeOf(handMade({ physicsStep: -0.001 }))).toBe('badValue');
    expect(codeOf(handMade({ physicsStep: 0.02, endTime: 0.34 }))).toBe('badValue');
  });

  it('rejects an end time that does not match step count and physics step', () => {
    expect(codeOf(handMade({ endTime: 0 }))).toBe('badValue');
    expect(codeOf(handMade({ endTime: 90 }))).toBe('badValue');
    expect(codeOf(handMade({ endTime: 0.0175 }))).toBeUndefined();
  });

  it('rejects an event outside the run', () => {
    expect(codeOf(handMade({ eventTime: -1 }))).toBe('badValue');
    expect(codeOf(handMade({ eventTime: 0.5 }))).toBe('badValue');
    expect(codeOf(handMade({ eventTime: 0 }))).toBeUndefined();
    expect(codeOf(handMade({ eventTime: 0.017 }))).toBeUndefined();
  });

  it('rejects an empty scenario id, event kind or end reason', () => {
    expect(codeOf(handMade({ scenarioId: '' }))).toBe('badValue');
    expect(codeOf(handMade({ eventKind: '' }))).toBe('badValue');
    expect(codeOf(handMade({ reason: '' }))).toBe('badValue');
  });

  it('rejects snapshot times that do not increase', () => {
    const record = smallRun();
    const buffer = encodeReplay(record, { snapshotPrecision: 8 });
    const endPart = 2 + 9 + 8 + 4;
    const eventPart = 4 + 2 + 9 + 8 + 1 + 8;
    const slots = STATE_SLOT_COUNT * 8;
    const third = buffer.byteLength - endPart - eventPart - slots;
    // Slot 0 is the time: the third snapshot goes back to the second one's time.
    new DataView(buffer).setFloat64(third, 0.009, true);
    expect(codeOf(buffer)).toBe('badValue');
  });
});

describe('encodeReplay refuses records that break the format', () => {
  it('refuses a snapshot precision other than 4 or 8', () => {
    const record = smallRun();
    record.snapshots = [];
    const options = { snapshotPrecision: 2 } as unknown as { snapshotPrecision: 4 };
    expect(() => encodeReplay(record, options)).toThrow(RangeError);
  });

  it('refuses what the decoder would reject', () => {
    const cases: ((r: ReplayRecord) => void)[] = [
      (r) => (r.header.physicsStep = 1e-300),
      (r) => (r.header.scenarioId = ''),
      (r) => (r.end.reason = ''),
      (r) => (r.end.time = 5),
      (r) => (r.events = [{ kind: '', time: 0.01 }]),
      (r) => (r.events = [{ kind: 'skidOnset', time: -0.001 }]),
      (r) => (r.events = [{ kind: 'skidOnset', time: 0.018 }]),
      (r) =>
        (r.snapshots = [stateAt(0, input(0, 0, 0)), { ...stateAt(9, input(0, 0, 0)), time: 0 }]),
    ];
    for (const edit of cases) {
      const record = smallRun();
      edit(record);
      expect(() => encodeReplay(record), edit.toString()).toThrow(RangeError);
    }
  });

  it('refuses input runs that do not cover the run', () => {
    const record = smallRun();
    record.end.step = 20;
    expect(() => encodeReplay(record)).toThrow(RangeError);
  });

  it('refuses snapshots out of order or past the end', () => {
    const record = smallRun();
    record.snapshots = [stateAt(9, input(0, 0, 0)), stateAt(5, input(0, 0, 0))];
    expect(() => encodeReplay(record)).toThrow(RangeError);
    record.snapshots = [stateAt(30, input(0, 0, 0))];
    expect(() => encodeReplay(record)).toThrow(RangeError);
  });

  it('refuses non-finite numbers', () => {
    const record = smallRun();
    record.end.time = Number.NaN;
    expect(() => encodeReplay(record)).toThrow(RangeError);
    const big = smallRun();
    const s = stateAt(0, input(0, 0, 0));
    big.snapshots = [{ ...s, speed: 1e300 }];
    expect(() => encodeReplay(big)).toThrow(RangeError);
    expect(() => encodeReplay(big, { snapshotPrecision: 8 })).not.toThrow();
  });
});
