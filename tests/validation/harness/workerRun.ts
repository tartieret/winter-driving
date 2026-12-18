/**
 * Runs through the physics worker's loop (src/worker/loop.ts) on a fake clock, for the targets
 * about the loop rather than the model alone (docs/spec.md, section 11, V11 and V13; Product
 * Rule 4): the drive pad scenario, a continuous scripted driver, and a run that delivers the
 * driver's input at a frame rate through the loop's `input` message while the loop's timer ticks
 * at its own rhythm, as in the browser. The main thread and the loop share the fake clock, so the
 * `init` message gives the loop a time origin equal to its own (`timeOriginMs` 0).
 *
 * Unlike the rest of the harness, this uses Rapier (the scenario's world) and the worker loop, so
 * the run is the one a driver gets, minus the real clock.
 */

import { decodeReplay, type ReplayRecord } from '../../../src/coach/replay';
import type { KeyboardFrame } from '../../../src/input/mapping';
import { DEVICE_SAMPLE_INTERVAL_MS } from '../../../src/input/sampler';
import { InputSmoother, NO_KEYS } from '../../../src/input/smoother';
import { INPUT_TUNING } from '../../../src/input/tuning';
import type { DriverInput, Vec3 } from '../../../src/physics/types';
import { SCENARIO_FORMAT_VERSION, type Scenario } from '../../../src/scenarios/types';
import { PhysicsLoop, type PhysicsLoopOptions } from '../../../src/worker/loop';
import { PROTOCOL_VERSION, type WorkerToMainMessage } from '../../../src/worker/protocol';
import { decodeVehicleState } from '../../../src/worker/stateCodec';
import { STEP_MS } from '../../../src/worker/stepClock';
import { AIDS_ON } from './inputs';

/** Width of the drive pad, m: wide enough for the scripted drive's curves and lane change. */
export const DRIVE_PAD_WIDTH = 200;

/**
 * A wide, long test road (not a drill): 40 m of dry asphalt at the start, packed snow after it, a
 * 2 % climb from 300 m on, a few cones and a guard rail far from the scripted drive's path (so the
 * collision sweep runs every step but nothing is hit). All aids on and fixed, no time limit.
 */
export function drivePadScenario(): Scenario {
  const width = DRIVE_PAD_WIDTH;
  return {
    formatVersion: SCENARIO_FORMAT_VERSION,
    id: 'drive-pad',
    kind: 'freeDrive',
    roads: [
      {
        id: 'pad',
        start: { position: { x: 0, y: 0, z: 0 }, heading: 0 },
        segments: [
          { kind: 'straight', length: 300, grade: 0, bank: 0, width },
          { kind: 'straight', length: 1200, grade: 0.02, bank: 0, width },
        ],
        surface: 'packedSnow',
      },
    ],
    terrain: { seed: 7, extent: 30, snowbankHeight: 0.6, surface: 'packedSnow', bridges: [] },
    surfacePatches: [
      {
        road: 'pad',
        stationStart: 0,
        stationEnd: 40,
        offsetMin: -width / 2,
        offsetMax: width / 2,
        surface: 'dryAsphalt',
      },
    ],
    objects: [
      { kind: 'cone', road: 'pad', station: 300, offset: -80 },
      { kind: 'cone', road: 'pad', station: 305, offset: -80 },
      { kind: 'stoppedCar', road: 'pad', station: 600, offset: -85, relativeHeading: 0 },
      { kind: 'guardRail', road: 'pad', stationStart: 0, stationEnd: 1500, offset: -97 },
    ],
    markers: [],
    scenery: { shaded: [] },
    start: {
      road: 'pad',
      station: 5,
      offset: 0,
      relativeHeading: 0,
      speed: 0,
      gear: 1,
      aids: { ...AIDS_ON },
      driverMayChangeAids: false,
    },
    run: { timeLimit: null, endConditions: [] },
    scoring: null,
  };
}

/** Hermite smoothstep from 0 at `a` to 1 at `b`, s. */
function smooth(t: number, a: number, b: number): number {
  const u = Math.min(1, Math.max(0, (t - a) / (b - a)));
  return u * u * (3 - 2 * u);
}

/** A smooth bump: up from `a` to `b`, held, down from `c` to `d`, s. */
function bump(t: number, a: number, b: number, c: number, d: number): number {
  return smooth(t, a, b) * (1 - smooth(t, c, d));
}

/**
 * A continuous scripted driver on the drive pad, as smooth functions of time, s: pull away on dry
 * asphalt onto snow with full throttle (TCS), a left then a right curve, a brisk lane change
 * (ESC), a full stop (ABS), pull away again, a right then a left curve, and a gentler stop. Fills `out` (aids on).
 */
export function scriptedDrive(t: number, out: DriverInput): DriverInput {
  out.throttle =
    0.8 * bump(t, 0.5, 1.5, 8, 9) + 0.5 * bump(t, 32, 33, 39, 40) + 0.3 * bump(t, 46, 47, 52, 53);
  out.steer =
    0.1 * bump(t, 10, 11.5, 14, 15.5) -
    0.1 * bump(t, 16, 17.5, 20, 21.5) +
    0.2 * bump(t, 23, 23.4, 23.8, 24.2) -
    0.2 * bump(t, 24.2, 24.6, 25, 25.4) -
    0.08 * bump(t, 41, 42.5, 44, 45.5) +
    0.08 * bump(t, 47, 48.5, 50, 51.5);
  out.brake = 1 * bump(t, 26.5, 26.8, 30.5, 31) + 0.5 * bump(t, 54, 55, 58, 59);
  out.handbrake = false;
  out.aids.abs = AIDS_ON.abs;
  out.aids.tcs = AIDS_ON.tcs;
  out.aids.esc = AIDS_ON.esc;
  return out;
}

/** A fresh input object for `scriptedDrive`. */
export function driveInput(): DriverInput {
  return { steer: 0, throttle: 0, brake: 0, handbrake: false, aids: { ...AIDS_ON } };
}

export interface LoopRunOptions {
  scenario: Scenario;
  /** Simulation time to run, s (the run is cut there: the scenario has no time limit). */
  seconds: number;
  /** Frames per second at which the driver's input is sent (`input` messages). */
  fps: number;
  /**
   * Rate at which the driver's input is sampled, Hz, independent of the frame rate: each frame
   * then sends every sample taken since the last frame, each with its own `sampledAtMs`. Without
   * it, each frame samples the driver once, at the frame's time, and sends that sample.
   */
  sampleHz?: number;
  /**
   * Whether `init` carries the main thread's time origin (default true), so the loop applies each
   * input at its `sampledAtMs` plus the input latency; without it, from the next step.
   */
  timestamped?: boolean;
  /** The driver: fills its input for a frame at time t, s (default `scriptedDrive`). */
  driver?: (t: number, out: DriverInput) => DriverInput;
  /**
   * The worker timer's intervals, ms, used in turn (default [4]: browsers clamp nested timers to
   * about 4 ms). Each tick runs the steps the elapsed time holds (`StepClock`).
   */
  tickRhythm?: readonly number[];
  /** Offset of the first frame after `start`, ms (default 0: a frame at `start`). */
  frameOffsetMs?: number;
  /** Extra loop options (`replayPrecision` is 8 unless set). */
  loop?: Partial<PhysicsLoopOptions>;
  /**
   * Times the loop's ticks (the worker's physics work) with a real clock, from `fromSeconds` of the
   * run on (the time before warms up the JIT). Input messages are not timed.
   */
  measure?: { clock: () => number; fromSeconds: number };
}

export interface LoopRunResult {
  /** Every message the loop posted, in order. */
  messages: WorkerToMainMessage[];
  /** Positions of the centre of gravity at the snapshot steps (60 Hz of simulation time), by step. */
  positions: Map<number, Vec3>;
  /** The last snapshot's encoded state (the state after the last step run). */
  lastState: ArrayBuffer;
  /** Input messages sent. */
  inputsSent: number;
  /** Inputs the loop applied later than due (`PhysicsLoop.lateInputCount`). */
  lateInputs: number;
  /** With `measure`: real time spent in the timed ticks, ms, and the steps they ran. */
  measured?: { wallMs: number; steps: number };
}

/**
 * Drives the loop with a fake clock: `init`, `loadScenario`, the first frame's input, `start`, then
 * frames at `fps` and timer ticks at `tickRhythm` in wall-time order (a frame first when both fall
 * at the same time) until the run has stepped `seconds`. A frame samples the driver at its own
 * wall time since `start` (simulation and wall time run together: the fake clock never falls
 * behind) and sends the result as an `input` message.
 */
export async function runThroughLoop(options: LoopRunOptions): Promise<LoopRunResult> {
  const driver = options.driver ?? scriptedDrive;
  const rhythm = options.tickRhythm ?? [4];
  const startMs = 10_000;
  let now = startMs;
  const messages: WorkerToMainMessage[] = [];
  const loop = new PhysicsLoop({
    now: () => now,
    timeOrigin: 0,
    post: (message) => messages.push(message),
    replayPrecision: 8,
    ...options.loop,
  });
  const send = (type: string, fields: Record<string, unknown> = {}) =>
    loop.handle({ type, v: PROTOCOL_VERSION, ...fields });
  await send('init', options.timestamped === false ? {} : { timeOriginMs: 0 });
  await send('loadScenario', { scenario: options.scenario, runId: 1 });
  const input = driveInput();
  const frameMs = 1000 / options.fps;
  const frameOffset = options.frameOffsetMs ?? 0;
  let frame = 0;
  let inputsSent = 0;
  const sendSample = async (sinceStartMs: number, sampledAtMs: number) => {
    driver(sinceStartMs / 1000, input);
    await send('input', { input: { ...input, aids: { ...input.aids } }, sampledAtMs });
    inputsSent++;
  };
  const sampleMs = options.sampleHz === undefined ? null : 1000 / options.sampleHz;
  let nextSample = 0;
  const sendFrame = async (wallSinceStartMs: number) => {
    if (sampleMs === null) {
      await sendSample(wallSinceStartMs, now);
      return;
    }
    // Every sample taken since the last frame, in order, each stamped with its own time.
    while (nextSample * sampleMs <= wallSinceStartMs + 1e-9) {
      const at = nextSample * sampleMs;
      await sendSample(at, startMs + at);
      nextSample++;
    }
  };
  // The first frame's input is in place before the first step.
  if (frameOffset === 0) {
    await sendFrame(0);
    frame = 1;
  }
  await send('start');
  if (loop.phase !== 'running') throw new Error(`loop did not start (${loop.phase})`);
  const endMs = startMs + options.seconds * 1000;
  let nextTick = startMs + (rhythm[0] as number);
  let tickIndex = 0;
  const frameTime = (k: number) => startMs + frameOffset + k * frameMs;
  const { measure } = options;
  const measured = { wallMs: 0, steps: 0 };
  let lastTickAt = startMs;
  while (now < endMs && loop.phase === 'running') {
    const nextFrame = frameTime(frame);
    if (nextFrame <= nextTick && nextFrame < endMs) {
      now = nextFrame;
      await sendFrame(now - startMs);
      frame++;
    } else {
      now = Math.min(nextTick, endMs);
      if (measure && now - startMs >= measure.fromSeconds * 1000) {
        const t0 = measure.clock();
        loop.tick();
        measured.wallMs += measure.clock() - t0;
        // The fake clock never falls behind: a tick runs one step per millisecond since the last.
        measured.steps += Math.round((now - lastTickAt) / STEP_MS);
      } else {
        loop.tick();
      }
      lastTickAt = now;
      tickIndex++;
      nextTick += rhythm[tickIndex % rhythm.length] as number;
    }
  }
  const positions = new Map<number, Vec3>();
  let lastState: ArrayBuffer | null = null;
  for (const m of messages) {
    if (m.type === 'error') throw new Error(`loop error ${m.code}: ${m.message}`);
    if (m.type !== 'snapshot' || m.step === 0) continue;
    const state = decodeVehicleState(m.state);
    positions.set(m.step, { ...state.position });
    lastState = m.state;
  }
  if (lastState === null) throw new Error('the run posted no snapshot');
  return {
    messages,
    positions,
    lastState,
    inputsSent,
    lateInputs: loop.lateInputCount,
    ...(measure ? { measured } : {}),
  };
}

/** Largest distance between two runs' positions at the snapshot steps they share, m. */
export function maxPositionDeviation(
  a: ReadonlyMap<number, Vec3>,
  b: ReadonlyMap<number, Vec3>,
): { max: number; atStep: number; compared: number } {
  let max = 0;
  let atStep = 0;
  let compared = 0;
  for (const [step, p] of a) {
    const q = b.get(step);
    if (!q) continue;
    compared++;
    const d = Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z);
    if (d > max) {
      max = d;
      atStep = step;
    }
  }
  if (compared === 0) throw new RangeError('maxPositionDeviation: no shared snapshot step');
  return { max, atStep, compared };
}

/** The decoded replay record a run ended with. */
export function replayRecordOf(messages: readonly WorkerToMainMessage[]): ReplayRecord {
  const replay = messages.find((m) => m.type === 'replay');
  if (!replay || replay.type !== 'replay') throw new Error('the run posted no replay');
  const result = decodeReplay(replay.record);
  if (!result.ok) throw new Error(result.error.message);
  return result.record;
}

/** A physical key press or release: an action of the keyboard, at a wall time since `start`. */
export interface KeyChange {
  /** Wall time since `start`, ms. */
  atMs: number;
  action: keyof KeyboardFrame;
  down: boolean;
}

export interface KeyRunOptions {
  scenario: Scenario;
  /** Simulation time to run, s. */
  seconds: number;
  /** The display's frame rate. */
  fps: number;
  /** The driver's hands: the key changes, in time order. */
  keys: readonly KeyChange[];
  /**
   * How the main thread delivers them. `events` (the app since #100): each key change posted as a
   * `deviceInput` when its event is dispatched, stamped with the event's time, and the gamepad
   * and mouse every `DEVICE_SAMPLE_INTERVAL_MS`; the worker smooths per step. `perFrame` (the app
   * before #100): once per frame, the keyboard smoothed over the frame interval with the speed of
   * the newest snapshot, posted as an `input` at the frame's time.
   */
  delivery: 'events' | 'perFrame';
  /**
   * Main-thread work at the start of each frame, ms (default 0): an event or timer callback that
   * falls in it waits for its end, as in the browser.
   */
  busyMsPerFrame?: number;
  /** The worker timer's intervals, ms, used in turn (default [4]). */
  tickRhythm?: readonly number[];
  /** Extra loop options. */
  loop?: Partial<PhysicsLoopOptions>;
}

/**
 * Drives the loop with a keyboard on a fake clock, at a given frame rate (the worker-level test of
 * #100: the same physical key presses at 30 and 144 fps). The main thread, the worker and the
 * clock are modelled as `runThroughLoop` does; key events and timer callbacks wait while the main
 * thread is busy with a frame.
 */
export async function runKeysThroughLoop(options: KeyRunOptions): Promise<LoopRunResult> {
  const rhythm = options.tickRhythm ?? [4];
  const startMs = 10_000;
  const endMs = startMs + options.seconds * 1000;
  const frameMs = 1000 / options.fps;
  const busy = options.busyMsPerFrame ?? 0;
  let now = startMs;
  const messages: WorkerToMainMessage[] = [];
  const loop = new PhysicsLoop({
    now: () => now,
    timeOrigin: 0,
    post: (message) => messages.push(message),
    replayPrecision: 8,
    ...options.loop,
  });
  const send = (type: string, fields: Record<string, unknown> = {}) =>
    loop.handle({ type, v: PROTOCOL_VERSION, ...fields });
  await send('init', { timeOriginMs: 0 });
  await send('loadScenario', { scenario: options.scenario, runId: 1 });
  const held: KeyboardFrame = { ...NO_KEYS };
  const aids = { ...options.scenario.start.aids };
  const devices = { gamepad: null, mouse: null, pageActive: true };
  let inputsSent = 0;
  /** When the main thread is free to run a callback due at `t`. */
  const freeAt = (t: number): number => {
    const sinceFrame = (t - startMs) % frameMs;
    return sinceFrame < busy ? t - sinceFrame + busy : t;
  };
  // The main thread's callbacks, in the order they run: frames, key events, timer samples.
  type Job = { at: number; order: number; run: () => Promise<void> };
  const jobs: Job[] = [];
  const smoother = new InputSmoother(INPUT_TUNING);
  let lastFrameAt: number | null = null;
  let speed = 0;
  for (let k = 0; startMs + k * frameMs < endMs; k++) {
    const at = startMs + k * frameMs;
    if (options.delivery !== 'perFrame') continue;
    jobs.push({
      at,
      order: 0,
      run: async () => {
        for (let i = messages.length - 1; i >= 0; i--) {
          const m = messages[i] as WorkerToMainMessage;
          if (m.type === 'snapshot') {
            speed = decodeVehicleState(m.state).speed;
            break;
          }
        }
        const dt = lastFrameAt === null ? 0 : (at - lastFrameAt) / 1000;
        lastFrameAt = at;
        const out = smoother.step({ ...devices, keyboard: { ...held } }, speed, dt);
        const input = { ...out.smoothed, handbrake: false, aids: { ...aids } };
        await send('input', { input, sampledAtMs: at });
        inputsSent++;
      },
    });
  }
  for (const change of options.keys) {
    const physical = startMs + change.atMs;
    jobs.push({
      at: freeAt(physical),
      order: 1,
      run: async () => {
        held[change.action] = change.down;
        if (options.delivery !== 'events') return;
        await send('deviceInput', { sampledAtMs: physical, keys: { ...held }, aids });
        inputsSent++;
      },
    });
  }
  if (options.delivery === 'events') {
    for (let t = startMs + DEVICE_SAMPLE_INTERVAL_MS; t < endMs; t += DEVICE_SAMPLE_INTERVAL_MS) {
      const at = freeAt(t);
      jobs.push({
        at,
        order: 2,
        run: async () => {
          await send('deviceInput', { sampledAtMs: at, devices, aids });
          inputsSent++;
        },
      });
    }
  }
  jobs.sort((a, b) => a.at - b.at || a.order - b.order);
  // The devices as they are, then `start` (src/app/session.ts).
  if (options.delivery === 'events') {
    await send('deviceInput', { sampledAtMs: startMs, keys: { ...held }, devices, aids });
  }
  await send('start');
  if (loop.phase !== 'running') throw new Error(`loop did not start (${loop.phase})`);
  let nextTick = startMs + (rhythm[0] as number);
  let tickIndex = 0;
  let j = 0;
  while (now < endMs && loop.phase === 'running') {
    const job = jobs[j];
    if (job && job.at <= nextTick && job.at < endMs) {
      now = job.at;
      await job.run();
      j++;
    } else {
      now = Math.min(nextTick, endMs);
      loop.tick();
      tickIndex++;
      nextTick += rhythm[tickIndex % rhythm.length] as number;
    }
  }
  const positions = new Map<number, Vec3>();
  let lastState: ArrayBuffer | null = null;
  for (const m of messages) {
    if (m.type === 'error') throw new Error(`loop error ${m.code}: ${m.message}`);
    if (m.type !== 'snapshot' || m.step === 0) continue;
    positions.set(m.step, { ...decodeVehicleState(m.state).position });
    lastState = m.state;
  }
  if (lastState === null) throw new Error('the run posted no snapshot');
  return { messages, positions, lastState, inputsSent, lateInputs: loop.lateInputCount };
}
