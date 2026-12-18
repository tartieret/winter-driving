import { describe, expect, it } from 'vitest';
import type { DriverInput } from '../physics/types';
import type { MainToWorkerMessage, WorkerToMainMessage } from './protocol';
import {
  PROTOCOL_VERSION,
  WORKER_ERROR_CODES,
  isDeviceInputMessage,
  isDriverInput,
  isErrorMessage,
  isInitMessage,
  isInputMessage,
  isLoadScenarioMessage,
  isMainToWorkerMessage,
  isPauseMessage,
  isReadyMessage,
  isReplayMessage,
  isResetMessage,
  isResumeMessage,
  isRunEndMessage,
  isRunEventMessage,
  isRunningSlowMessage,
  isSnapshotMessage,
  isStartMessage,
  isVersionMismatch,
  isWorkerToMainMessage,
} from './protocol';
import { STATE_SNAPSHOT_BYTES } from './stateCodec';

const v = PROTOCOL_VERSION;

const input: DriverInput = {
  steer: -1,
  throttle: 0,
  brake: 1,
  handbrake: false,
  aids: { abs: true, tcs: true, esc: false },
};

const keys = { steerLeft: true, steerRight: false, throttle: true, brake: false, halfPedal: false };
const aids = { abs: true, tcs: false, esc: true };
const devices = {
  gamepad: { steerAxis: -0.3, throttle: 0, brake: 0.5 },
  mouse: { x: 0.2 },
  pageActive: true,
};
const display = {
  source: 'keyboard',
  raw: { steer: 0.5, throttle: 1, brake: 0 },
  smoothed: { steer: 0.2, throttle: 0.4, brake: 0 },
  keyboardSteerRange: 0.5,
  halfPedal: false,
};

type Guard = (x: unknown) => boolean;

interface Case {
  guard: Guard;
  valid: readonly unknown[];
  invalid: readonly unknown[];
}

/** Inputs every guard rejects, whatever its type. */
const NOT_MESSAGES: readonly unknown[] = [undefined, null, 0, 'init', [], [{ type: 'init', v }]];

const mainToWorker: Record<MainToWorkerMessage['type'], Case> = {
  init: {
    guard: isInitMessage,
    valid: [
      { type: 'init', v },
      { type: 'init', v, timeOriginMs: 1_766_000_000_000.25 },
    ],
    invalid: [
      { type: 'init' },
      { type: 'init', v: v + 1 },
      { type: 'start', v },
      { type: 'init', v, timeOriginMs: -1 },
      { type: 'init', v, timeOriginMs: Number.NaN },
      { type: 'init', v, timeOriginMs: '0' },
    ],
  },
  loadScenario: {
    guard: isLoadScenarioMessage,
    valid: [
      { type: 'loadScenario', v, scenario: { id: 'drill1' }, runId: 0 },
      // The envelope guard leaves the content to #6's validator.
      { type: 'loadScenario', v, scenario: 'anything', runId: 7 },
      { type: 'loadScenario', v, scenario: {}, runId: 2, recordLimit: 'end' },
      { type: 'loadScenario', v, scenario: {}, runId: 2, recordLimit: 'continue' },
    ],
    invalid: [
      { type: 'loadScenario', v, runId: 1 },
      { type: 'loadScenario', v, scenario: undefined, runId: 1 },
      { type: 'loadScenario', v: '1', scenario: {}, runId: 1 },
      { type: 'loadScenario', v, scenario: {} },
      { type: 'loadScenario', v, scenario: {}, runId: -1 },
      { type: 'loadScenario', v, scenario: {}, runId: 1.5 },
      { type: 'loadScenario', v, scenario: {}, runId: 2, recordLimit: 'restart' },
      { type: 'loadScenario', v, scenario: {}, runId: 2, recordLimit: null },
    ],
  },
  start: {
    guard: isStartMessage,
    valid: [{ type: 'start', v }],
    invalid: [{ type: 'start', v: 0 }, { type: 'Start', v }, { type: 'start' }],
  },
  input: {
    guard: isInputMessage,
    valid: [
      { type: 'input', v, input, sampledAtMs: 1234.5 },
      { type: 'input', v, input: { ...input, steer: 1, throttle: 1, brake: 0 }, sampledAtMs: 0 },
    ],
    invalid: [
      { type: 'input', v, input },
      { type: 'input', v, input, sampledAtMs: -1 },
      { type: 'input', v, input, sampledAtMs: Number.NaN },
      { type: 'input', v, sampledAtMs: 1 },
      { type: 'input', v, input: { ...input, steer: 1.01 }, sampledAtMs: 1 },
      { type: 'input', v, input: { ...input, throttle: -0.1 }, sampledAtMs: 1 },
      { type: 'input', v, input: { ...input, brake: Number.NaN }, sampledAtMs: 1 },
      { type: 'input', v, input: { ...input, handbrake: 0 }, sampledAtMs: 1 },
      { type: 'input', v, input: { ...input, aids: { abs: true, tcs: true } }, sampledAtMs: 1 },
      { type: 'input', v: v + 1, input, sampledAtMs: 1 },
    ],
  },
  deviceInput: {
    guard: isDeviceInputMessage,
    valid: [
      { type: 'deviceInput', v, sampledAtMs: 12.5, keys, aids },
      { type: 'deviceInput', v, sampledAtMs: 0, devices, aids },
      { type: 'deviceInput', v, sampledAtMs: 3, keys, devices, aids },
      {
        type: 'deviceInput',
        v,
        sampledAtMs: 3,
        devices: { gamepad: null, mouse: null, pageActive: false },
        aids,
      },
      // Raw values: the input layer clamps them (a pointer outside the view reads beyond 1).
      { type: 'deviceInput', v, sampledAtMs: 3, devices: { ...devices, mouse: { x: 1.4 } }, aids },
    ],
    invalid: [
      { type: 'deviceInput', v, sampledAtMs: 1, aids },
      { type: 'deviceInput', v, sampledAtMs: -1, keys, aids },
      { type: 'deviceInput', v, sampledAtMs: Number.NaN, keys, aids },
      { type: 'deviceInput', v, keys, aids },
      { type: 'deviceInput', v, sampledAtMs: 1, keys },
      { type: 'deviceInput', v, sampledAtMs: 1, keys, aids: { abs: true } },
      { type: 'deviceInput', v, sampledAtMs: 1, keys: { ...keys, brake: 1 }, aids },
      { type: 'deviceInput', v, sampledAtMs: 1, keys: { steerLeft: true }, aids },
      { type: 'deviceInput', v, sampledAtMs: 1, devices: { ...devices, pageActive: 1 }, aids },
      {
        type: 'deviceInput',
        v,
        sampledAtMs: 1,
        devices: { ...devices, gamepad: { steerAxis: Number.NaN, throttle: 0, brake: 0 } },
        aids,
      },
      { type: 'deviceInput', v, sampledAtMs: 1, devices: { ...devices, mouse: {} }, aids },
      { type: 'deviceInput', v: v + 1, sampledAtMs: 1, keys, aids },
    ],
  },
  reset: {
    guard: isResetMessage,
    valid: [
      { type: 'reset', v, runId: 3 },
      // The worker validates the start state against the loaded scenario.
      { type: 'reset', v, runId: 3, start: { station: 40 } },
    ],
    invalid: [
      { type: 'reset', v, runId: 3, start: null },
      { type: 'reset', v, runId: 3, start: 'here' },
      { type: 'reset', runId: 3 },
      { type: 'pause', v, runId: 3 },
      { type: 'reset', v },
      { type: 'reset', v, runId: -3 },
    ],
  },
  pause: {
    guard: isPauseMessage,
    valid: [{ type: 'pause', v }],
    invalid: [
      { type: 'pause', v: null },
      { type: 'resume', v },
    ],
  },
  resume: {
    guard: isResumeMessage,
    valid: [{ type: 'resume', v }],
    invalid: [
      { type: 'resume', v: 2 },
      { type: 'pause', v },
    ],
  },
};

const snapshot = (fields: Record<string, unknown> = {}) => ({
  type: 'snapshot',
  v,
  time: 1.5,
  step: 1500,
  runId: 4,
  state: new ArrayBuffer(STATE_SNAPSHOT_BYTES),
  ...fields,
});

const workerToMain: Record<WorkerToMainMessage['type'], Case> = {
  ready: {
    guard: isReadyMessage,
    valid: [{ type: 'ready', v }],
    invalid: [{ type: 'ready' }, { type: 'init', v }],
  },
  snapshot: {
    guard: isSnapshotMessage,
    valid: [
      snapshot(),
      snapshot({ time: 0, step: 0 }),
      snapshot({ inputDisplay: display }),
      snapshot({ inputDisplay: { ...display, source: 'gamepad', halfPedal: true } }),
    ],
    invalid: [
      snapshot({ state: new ArrayBuffer(STATE_SNAPSHOT_BYTES - 8) }),
      snapshot({ state: new Float64Array(STATE_SNAPSHOT_BYTES / 8) }),
      // W8: shared memory is never accepted.
      // eslint-disable-next-line no-restricted-globals
      snapshot({ state: new SharedArrayBuffer(STATE_SNAPSHOT_BYTES) }),
      snapshot({ state: undefined }),
      snapshot({ inputDisplay: null }),
      snapshot({ inputDisplay: { ...display, source: 'wheel' } }),
      snapshot({ inputDisplay: { ...display, raw: { steer: 0, throttle: Number.NaN, brake: 0 } } }),
      snapshot({ inputDisplay: { ...display, halfPedal: 'no' } }),
      snapshot({ step: 1.5 }),
      snapshot({ step: -1 }),
      snapshot({ time: -0.001 }),
      snapshot({ time: Number.POSITIVE_INFINITY }),
      snapshot({ v: v + 1 }),
      snapshot({ runId: undefined }),
      snapshot({ runId: 0.5 }),
    ],
  },
  runEvent: {
    guard: isRunEventMessage,
    valid: [
      { type: 'runEvent', v, runId: 4, kind: 'skidOnset', time: 2.5 },
      { type: 'runEvent', v, runId: 4, kind: 'absStop', time: 3, value: -0.5 },
    ],
    invalid: [
      { type: 'runEvent', v, runId: 4, kind: '', time: 2.5 },
      { type: 'runEvent', v, runId: 4, time: 2.5 },
      { type: 'runEvent', v, runId: 4, kind: 'skidOnset' },
      { type: 'runEvent', v, runId: 4, kind: 'skidOnset', time: 2.5, value: 'big' },
      { type: 'runEvent', v, runId: 4, kind: 'skidOnset', time: 2.5, value: undefined },
      { type: 'runEvent', v, runId: 4, kind: 'skidOnset', time: 2.5, value: Number.NaN },
      { type: 'runEvent', v, kind: 'skidOnset', time: 2.5 },
    ],
  },
  runEnd: {
    guard: isRunEndMessage,
    valid: [{ type: 'runEnd', v, runId: 4, reason: 'stopped', time: 8.2, step: 8200 }],
    invalid: [
      { type: 'runEnd', v, runId: 4, time: 8.2, step: 8200 },
      { type: 'runEnd', v, runId: 4, reason: 'stopped', step: 8200 },
      { type: 'runEnd', v, runId: 4, reason: 'stopped', time: 8.2 },
      { type: 'runEnd', v, runId: 4, reason: 'stopped', time: 8.2, step: 8200.5 },
      { type: 'runEnd', v, runId: 4, reason: 7, time: 8.2, step: 8200 },
      { type: 'runEnd', v, reason: 'stopped', time: 8.2, step: 8200 },
    ],
  },
  runningSlow: {
    guard: isRunningSlowMessage,
    valid: [
      { type: 'runningSlow', v, runId: 4, slow: true },
      { type: 'runningSlow', v, runId: 0, slow: false },
    ],
    invalid: [
      { type: 'runningSlow', v, runId: 4 },
      { type: 'runningSlow', v, runId: 4, slow: 1 },
      { type: 'runningSlow', v, slow: true },
    ],
  },
  replay: {
    guard: isReplayMessage,
    valid: [
      { type: 'replay', v, runId: 4, record: new ArrayBuffer(1) },
      { type: 'replay', v, runId: 4, record: new ArrayBuffer(4096) },
    ],
    invalid: [
      { type: 'replay', v, runId: 4, record: new ArrayBuffer(0) },
      { type: 'replay', v, runId: 4, record: new Uint8Array(16) },
      // W8: shared memory is never accepted.
      // eslint-disable-next-line no-restricted-globals
      { type: 'replay', v, runId: 4, record: new SharedArrayBuffer(16) },
      { type: 'replay', v, runId: 4 },
      { type: 'replay', v, record: new ArrayBuffer(16) },
      { type: 'replay', v: v + 1, runId: 4, record: new ArrayBuffer(16) },
    ],
  },
  error: {
    guard: isErrorMessage,
    valid: WORKER_ERROR_CODES.map((code) => ({ type: 'error', v, code, message: 'details' })),
    invalid: [
      { type: 'error', v, code: 'oops', message: 'details' },
      { type: 'error', v, code: 'internal' },
      { type: 'error', v, message: 'details' },
    ],
  },
};

function checkGuards(
  cases: Record<string, Case>,
  dispatcher: Guard,
  otherDirection: Record<string, Case>,
): void {
  for (const [type, { guard, valid, invalid }] of Object.entries(cases)) {
    describe(type, () => {
      it('accepts valid messages', () => {
        for (const message of valid) {
          expect(guard(message), JSON.stringify(message)).toBe(true);
          expect(dispatcher(message), JSON.stringify(message)).toBe(true);
        }
      });

      it('rejects invalid messages', () => {
        for (const message of [...invalid, ...NOT_MESSAGES]) {
          expect(guard(message), JSON.stringify(message)).toBe(false);
        }
      });
    });
  }

  it('rejects unknown types and messages of the other direction', () => {
    expect(dispatcher({ type: 'teleport', v })).toBe(false);
    expect(dispatcher({ type: 'toString', v })).toBe(false);
    expect(dispatcher({ v })).toBe(false);
    for (const message of NOT_MESSAGES) expect(dispatcher(message)).toBe(false);
    for (const { valid } of Object.values(otherDirection)) {
      for (const message of valid) expect(dispatcher(message)).toBe(false);
    }
  });
}

describe('main-to-worker guards', () => {
  checkGuards(mainToWorker, isMainToWorkerMessage, workerToMain);
});

describe('worker-to-main guards', () => {
  checkGuards(workerToMain, isWorkerToMainMessage, mainToWorker);
});

describe('isDriverInput', () => {
  it('accepts the range limits and rejects values outside them', () => {
    expect(isDriverInput(input)).toBe(true);
    expect(isDriverInput({ ...input, steer: 1 })).toBe(true);
    expect(isDriverInput({ ...input, steer: -1.0001 })).toBe(false);
    expect(isDriverInput({ ...input, brake: 1.5 })).toBe(false);
    expect(isDriverInput({ ...input, aids: null })).toBe(false);
  });
});

describe('isVersionMismatch', () => {
  it('flags a protocol message of another version only', () => {
    expect(isVersionMismatch({ type: 'init', v: v + 1 })).toBe(true);
    expect(isVersionMismatch({ type: 'snapshot', v: 0 })).toBe(true);
    expect(isVersionMismatch({ type: 'init', v })).toBe(false);
    expect(isVersionMismatch({ type: 'init' })).toBe(false);
    expect(isVersionMismatch({ v: 2 })).toBe(false);
    expect(isVersionMismatch(null)).toBe(false);
  });
});

describe('transfer', () => {
  it('keeps a snapshot message valid after a transferring structured clone', () => {
    const message = snapshot();
    const received = structuredClone(message, { transfer: [message.state] });
    expect(message.state.byteLength).toBe(0);
    expect(isWorkerToMainMessage(received)).toBe(true);
  });

  it('keeps a replay message valid after a transferring structured clone', () => {
    const record = new Uint8Array([1, 2, 3]).buffer;
    const message = { type: 'replay', v, runId: 9, record };
    const received = structuredClone(message, { transfer: [record] });
    expect(record.byteLength).toBe(0);
    expect(isWorkerToMainMessage(received)).toBe(true);
    expect(new Uint8Array((received as { record: ArrayBuffer }).record)).toEqual(
      new Uint8Array([1, 2, 3]),
    );
  });
});
