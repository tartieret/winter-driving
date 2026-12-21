import { describe, expect, it } from 'vitest';
import { decodeReplay, inputAtStep, type ReplayRecord } from '../coach/replay';
import type { GroundHit, GroundQuery } from '../physics/ground';
import type { DriverInput, Vec3 } from '../physics/types';
import { stepVehicle, VEHICLE_STEP } from '../physics/vehicle';
import { SEDAN } from '../physics/vehicles/sedan';
import { tinyScenario } from '../scenarios/examples/tiny';
import type { Scenario } from '../scenarios/types';
import { rateCheckScenario } from './devRateCheck';
import {
  createDriverAids,
  PhysicsLoop,
  RECORD_LIMIT_REASON,
  timeLimitMonitor,
  type LoopWorld,
  type PhysicsLoopOptions,
} from './loop';
import { placeVehicle, vehicleStartOnRoad } from './placement';
import { isWorkerToMainMessage, PROTOCOL_VERSION, type WorkerToMainMessage } from './protocol';
import { snapshotCount } from './recorder';
import { decodeVehicleState, encodeVehicleState } from './stateCodec';
import type { CollisionEvent } from './world/carCollisions';
import { createRapierWorld } from './world/rapierWorld';

interface Posted {
  message: WorkerToMainMessage;
  transfer: Transferable[];
}

function scenarioWith(change: (s: Scenario) => void): Scenario {
  const s = structuredClone(tinyScenario);
  change(s);
  return s;
}

/** A loop on a fake clock, with everything it posts. */
function harness(options: Partial<PhysicsLoopOptions> = {}) {
  let now = 50_000;
  const posted: Posted[] = [];
  const loop = new PhysicsLoop({
    now: () => now,
    post: (message, transfer) => posted.push({ message, transfer }),
    replayPrecision: 8,
    ...options,
  });
  const send = (type: string, fields: Record<string, unknown> = {}) =>
    loop.handle({ type, v: PROTOCOL_VERSION, ...fields });
  return {
    loop,
    posted,
    send,
    /** Moves the clock by `ms` and ticks once. */
    advance(ms: number): void {
      now += ms;
      loop.tick();
    },
    /** Ticks every `interval` ms for `ms` ms. */
    run(ms: number, interval = 4): void {
      for (let t = 0; t < ms; t += interval) {
        now += Math.min(interval, ms - t);
        loop.tick();
      }
    },
    messages<T extends WorkerToMainMessage['type']>(type: T) {
      return posted
        .map((p) => p.message)
        .filter((m): m is Extract<WorkerToMainMessage, { type: T }> => m.type === type);
    },
    take(): Posted[] {
      return posted.splice(0, posted.length);
    },
  };
}

type Harness = ReturnType<typeof harness>;

async function loaded(scenario: Scenario = tinyScenario, options = {}): Promise<Harness> {
  const h = harness(options);
  await h.send('init');
  await h.send('loadScenario', { scenario, runId: 1 });
  return h;
}

const input = (fields: Partial<DriverInput> = {}): DriverInput => ({
  steer: 0,
  throttle: 0,
  brake: 0,
  handbrake: false,
  aids: { abs: true, tcs: true, esc: true },
  ...fields,
});

function replayOf(h: Harness): ReplayRecord {
  const replays = h.messages('replay');
  expect(replays.length).toBe(1);
  const result = decodeReplay((replays[0] as { record: ArrayBuffer }).record);
  if (!result.ok) throw new Error(result.error.message);
  return result.record;
}

describe('PhysicsLoop: protocol', () => {
  it('answers init with ready and refuses other messages before it', async () => {
    const h = harness();
    await h.send('start');
    await h.send('input', { input: input(), sampledAtMs: 1 });
    await h.send('pause');
    await h.send('init');
    expect(h.posted.map((p) => p.message.type)).toEqual(['error', 'ready']);
    expect(h.posted[0]?.message).toMatchObject({ code: 'notReady' });
  });

  it('reports bad messages and other protocol versions', async () => {
    const h = harness();
    await h.loop.handle({ type: 'start', v: PROTOCOL_VERSION + 1 });
    await h.loop.handle({ type: 'warp' });
    await h.loop.handle(null);
    expect(h.messages('error').map((m) => m.code)).toEqual([
      'versionMismatch',
      'badMessage',
      'badMessage',
    ]);
  });

  it('posts one start-state snapshot after loadScenario, with the runId, then waits', async () => {
    const h = await loaded();
    const snaps = h.messages('snapshot');
    expect(snaps.length).toBe(1);
    expect(snaps[0]).toMatchObject({ runId: 1, step: 0, time: 0 });
    expect(h.loop.phase).toBe('waiting');
    // Nothing runs before start, however long the wait.
    h.run(500);
    expect(h.messages('snapshot').length).toBe(1);
  });

  it('places the car at the start state, settled on the road', async () => {
    const h = await loaded();
    const snap = h.messages('snapshot')[0] as { state: ArrayBuffer };
    const state = decodeVehicleState(snap.state);
    const world = await createRapierWorld(tinyScenario);
    const start = vehicleStartOnRoad(tinyScenario.start, world.geometries, SEDAN.cgHeight);
    world.free();
    expect(state.position.x).toBeCloseTo(start.position.x, 6);
    expect(state.position.z).toBeCloseTo(start.position.z, 6);
    expect(state.position.y).toBeGreaterThan(0.3);
    expect(state.position.y).toBeLessThan(SEDAN.cgHeight + 0.01);
    expect(state.heading).toBeCloseTo(start.heading, 6);
    expect(state.speed).toBe(0);
  });

  it('refuses an invalid scenario, takes its runId and is back to no scenario', async () => {
    const h = await loaded();
    h.take();
    await h.send('loadScenario', { scenario: { id: 'nope' }, runId: 7 });
    await h.send('start');
    await h.send('reset', { runId: 8 });
    expect(h.messages('error').map((m) => m.code)).toEqual([
      'invalidScenario',
      'notReady',
      'notReady',
    ]);
    expect(h.loop.phase).toBe('idle');
  });

  it('posts only messages that pass the main thread guard, buffers in the transfer list', async () => {
    const h = await loaded(scenarioWith((s) => (s.run.timeLimit = 0.2)));
    await h.send('start');
    await h.send('input', { input: input({ throttle: 0.4 }), sampledAtMs: 1 });
    h.run(300);
    for (const { message, transfer } of h.posted) {
      expect(isWorkerToMainMessage(message)).toBe(true);
      if (message.type === 'snapshot') expect(transfer).toEqual([message.state]);
      else if (message.type === 'replay') expect(transfer).toEqual([message.record]);
      else expect(transfer).toEqual([]);
    }
    const types = h.posted.map((p) => p.message.type);
    expect(types.slice(-3)).toEqual(['snapshot', 'runEnd', 'replay']);
  });
});

describe('PhysicsLoop: fixed-step clock', () => {
  it('runs 1000 steps per second of wall time over 10 s, snapshots at 60 Hz', async () => {
    const h = await loaded();
    await h.send('start');
    h.take();
    // An irregular timer: 4 ms with jitter and a frame-long stall now and then.
    const rhythm = [4, 4, 5, 3, 4, 17, 4, 4, 2, 6, 33, 4];
    let elapsed = 0;
    for (let i = 0; elapsed < 10_000; i++) {
      const dt = Math.min(rhythm[i % rhythm.length] as number, 10_000 - elapsed);
      elapsed += dt;
      h.advance(dt);
    }
    const snaps = h.messages('snapshot');
    const last = snaps[snaps.length - 1] as { step: number; time: number };
    // Integer intervals: every millisecond is stepped, exactly.
    expect(last.step).toBe(10_000);
    expect(Math.abs(last.step / 10 - 1000) / 1000).toBeLessThan(0.01);
    expect(last.time).toBeCloseTo(10, 9);
    expect(snaps.length).toBe(600);
    expect(h.messages('runningSlow')).toEqual([]);
  });

  it('caps the catch-up at 100 steps, slows down and reports running slow after 1 s', async () => {
    const h = await loaded();
    await h.send('start');
    h.take();
    h.advance(500);
    let snaps = h.messages('snapshot');
    expect(snaps[snaps.length - 1]?.step).toBe(100);
    for (let i = 0; i < 6; i++) h.advance(200);
    snaps = h.messages('snapshot');
    expect(snaps[snaps.length - 1]?.step).toBe(700);
    expect(h.messages('runningSlow')).toEqual([
      { type: 'runningSlow', v: PROTOCOL_VERSION, runId: 1, slow: true },
    ]);
    h.run(1100);
    expect(h.messages('runningSlow').map((m) => m.slow)).toEqual([true, false]);
  });

  it('stops the clock while paused and does not catch up the pause', async () => {
    const h = await loaded();
    await h.send('start');
    h.run(100);
    await h.send('pause');
    h.run(1000);
    await h.send('resume');
    h.run(100);
    const snaps = h.messages('snapshot');
    expect(snaps[snaps.length - 1]?.step).toBe(200);
    expect(h.messages('runningSlow')).toEqual([]);
  });
});

describe('PhysicsLoop: runs and replays', () => {
  it('ends at the time limit with runEnd and a replay whose snapshots match the run at 60 Hz', async () => {
    const h = await loaded(scenarioWith((s) => (s.run.timeLimit = 1.5)));
    await h.send('start');
    await h.send('input', { input: input({ throttle: 0.3 }), sampledAtMs: 1 });
    h.run(2000);
    const ends = h.messages('runEnd');
    expect(ends).toEqual([expect.objectContaining({ runId: 1, reason: 'timeLimit', step: 1500 })]);
    expect(h.loop.phase).toBe('ended');
    const record = replayOf(h);
    expect(record.end.step).toBe(1500);
    expect(record.end.reason).toBe('timeLimit');
    expect(record.snapshots.length).toBe(snapshotCount(1500));
    expect(record.snapshots.length).toBe(91);
    expect(record.inputs.reduce((n, r) => n + r.stepCount, 0)).toBe(1500);
    expect(record.header.scenarioId).toBe('tiny');
    expect(record.header.physicsStep).toBe(VEHICLE_STEP);
    // The live snapshots are the replay's, after the start-state one of the load.
    const live = h.messages('snapshot').slice(1);
    expect(live.map((m) => m.step)).toEqual(record.snapshots.map((s) => s.step).slice(1));
    // Nothing more after the end; start needs a reset first.
    const count = h.posted.length;
    h.run(500);
    expect(h.posted.length).toBe(count);
    await h.send('start');
    expect(h.messages('error').map((m) => m.code)).toEqual(['notReady']);
  });

  it('ends a run with no time limit at the recording cap', async () => {
    const h = await loaded(rateCheckScenario(), { maxRecordedSteps: 300 });
    await h.send('start');
    h.run(1000);
    expect(h.messages('runEnd')).toEqual([
      expect.objectContaining({ reason: RECORD_LIMIT_REASON, step: 300 }),
    ]);
    expect(replayOf(h).snapshots.length).toBe(snapshotCount(300));
  });

  it('records a run that re-simulates bit for bit from its inputs (W6)', async () => {
    const h = await loaded(scenarioWith((s) => (s.run.timeLimit = 3)));
    await h.send('start');
    // Inputs at about 60 fps, changing every frame.
    for (let frame = 0; frame * 16.7 < 3100; frame++) {
      const t = frame / 60;
      await h.send('input', {
        input: input({
          steer: 0.3 * Math.sin(2 * t),
          throttle: t < 2 ? 0.5 : 0,
          brake: t < 2 ? 0 : 0.6,
        }),
        sampledAtMs: frame * 16.7,
      });
      h.run(16.7, 4.175);
    }
    const record = replayOf(h);
    expect(record.end.step).toBe(3000);
    expect(record.inputs.length).toBeGreaterThan(100);

    const world = await createRapierWorld(tinyScenario);
    const vehicle = placeVehicle(
      SEDAN,
      tinyScenario.start,
      world.geometries,
      world.ground,
      createDriverAids(),
    );
    const bySteps = new Map(record.snapshots.map((s) => [s.step, s]));
    expect(decodeVehicleState(h.messages('snapshot')[0]?.state as ArrayBuffer)).toEqual(
      bySteps.get(0),
    );
    let compared = 0;
    for (let k = 1; k <= record.end.step; k++) {
      const state = stepVehicle(
        vehicle,
        inputAtStep(record.inputs, k) as DriverInput,
        VEHICLE_STEP,
        world.ground,
      );
      const recorded = bySteps.get(k);
      if (recorded) {
        expect(decodeVehicleState(encodeVehicleState(state))).toEqual(recorded);
        compared++;
      }
    }
    world.free();
    expect(compared).toBe(record.snapshots.length - 1);
  });

  it("resolves the body's collisions each step and passes their events to the run monitor", async () => {
    // A stopped car across the start lane, 20 m ahead of a car starting at 50 km/h.
    const scenario = scenarioWith((s) => {
      s.run.timeLimit = 3;
      s.start.speed = 50 / 3.6;
      s.objects = [
        {
          kind: 'stoppedCar',
          road: 'main',
          station: 30,
          offset: 1.75,
          relativeHeading: Math.PI / 2,
        },
      ];
    });
    const events: CollisionEvent[] = [];
    const h = await loaded(scenario, {
      createRunMonitor: (sc: Scenario) => ({
        check: timeLimitMonitor(sc).check,
        collision: (e: CollisionEvent) => events.push(e),
      }),
    });
    await h.send('start');
    h.run(3100);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ object: 'stoppedCar', objectIndex: 0 });
    const record = replayOf(h);

    // The record re-simulates bit for bit with the same collision step after each vehicle step.
    const world = await createRapierWorld(scenario);
    const vehicle = placeVehicle(
      SEDAN,
      scenario.start,
      world.geometries,
      world.ground,
      createDriverAids(),
    );
    world.collisions.reset(vehicle);
    const again: CollisionEvent[] = [];
    const bySteps = new Map(record.snapshots.map((s) => [s.step, s]));
    for (let k = 1; k <= record.end.step; k++) {
      stepVehicle(
        vehicle,
        inputAtStep(record.inputs, k) as DriverInput,
        VEHICLE_STEP,
        world.ground,
      );
      world.collisions.resolve(vehicle, (e) => again.push(e));
      const recorded = bySteps.get(k);
      if (recorded) expect(decodeVehicleState(encodeVehicleState(vehicle.state))).toEqual(recorded);
    }
    world.free();
    expect(again).toEqual(events);
    // The car stopped short of the stopped car and bounced back.
    expect(vehicle.state.velocity.x).toBeLessThan(0.5);
  });

  it('gives the same record for the same inputs and timing', async () => {
    const records: ArrayBuffer[] = [];
    for (let i = 0; i < 2; i++) {
      const h = await loaded(scenarioWith((s) => (s.run.timeLimit = 0.5)));
      await h.send('start');
      for (let frame = 0; frame < 40; frame++) {
        await h.send('input', {
          input: input({ steer: frame / 40, throttle: 0.6 }),
          sampledAtMs: frame,
        });
        h.run(16, 4);
      }
      records.push(h.messages('replay')[0]?.record as ArrayBuffer);
    }
    expect(new Uint8Array(records[0] as ArrayBuffer)).toEqual(
      new Uint8Array(records[1] as ArrayBuffer),
    );
  });

  it('records the same run when start waits at the start state (the ready hold, R59)', async () => {
    // The app holds a drill at its start until the driver presses the start key: the worker has
    // loaded or reset the run and only `start` comes later. The run and its replay are the same.
    const drive = async (holdMs: number, viaReset: boolean): Promise<Uint8Array> => {
      const h = await loaded(scenarioWith((s) => (s.run.timeLimit = 0.5)));
      if (viaReset) {
        await h.send('start');
        h.run(200);
        await h.send('reset', { runId: 2 });
      }
      h.run(holdMs);
      await h.send('start');
      for (let frame = 0; frame < 40; frame++) {
        await h.send('input', {
          input: input({ steer: frame / 40, throttle: 0.6 }),
          sampledAtMs: frame,
        });
        h.run(16, 4);
      }
      return new Uint8Array(h.messages('replay')[0]?.record as ArrayBuffer);
    };
    const atOnce = await drive(0, false);
    expect(await drive(7000, false)).toEqual(atOnce);
    expect(await drive(7000, true)).toEqual(atOnce);
  });

  it('reset drops the run (no runEnd, no replay) and returns to the same start state', async () => {
    const h = await loaded();
    const first = h.messages('snapshot')[0]?.state as ArrayBuffer;
    const startState = new Uint8Array(first.slice(0));
    await h.send('start');
    await h.send('input', { input: input({ throttle: 1 }), sampledAtMs: 1 });
    h.run(500);
    h.take();
    await h.send('reset', { runId: 2 });
    expect(h.loop.phase).toBe('waiting');
    const snaps = h.messages('snapshot');
    expect(snaps.length).toBe(1);
    expect(snaps[0]).toMatchObject({ runId: 2, step: 0 });
    expect(new Uint8Array(snaps[0]?.state as ArrayBuffer)).toEqual(startState);
    expect(h.messages('runEnd')).toEqual([]);
    expect(h.messages('replay')).toEqual([]);
    // The next run is tagged with the new runId.
    await h.send('start');
    h.run(50);
    expect(h.messages('snapshot').every((m) => m.runId === 2)).toBe(true);
  });

  it('reset with a start state starts the new run there, and records that start', async () => {
    const h = await loaded(scenarioWith((s) => (s.run.timeLimit = 0.5)));
    await h.send('start');
    h.run(200);
    h.take();
    const start = { ...tinyScenario.start, station: 80, offset: 1.75, relativeHeading: Math.PI };
    await h.send('reset', { runId: 2, start });
    expect(h.loop.phase).toBe('waiting');
    const snap = h.messages('snapshot')[0] as { state: ArrayBuffer; runId: number };
    expect(snap.runId).toBe(2);
    const state = decodeVehicleState(snap.state);
    const world = await createRapierWorld(tinyScenario);
    const expected = vehicleStartOnRoad(start, world.geometries, SEDAN.cgHeight);
    world.free();
    expect(state.position.x).toBeCloseTo(expected.position.x, 6);
    expect(state.position.z).toBeCloseTo(expected.position.z, 6);
    expect(state.heading).toBeCloseTo(expected.heading, 6);
    await h.send('start');
    h.run(1000);
    expect(replayOf(h).header.start).toEqual(start);
    // A plain reset goes back to the scenario's own start.
    h.take();
    await h.send('reset', { runId: 3 });
    const back = decodeVehicleState((h.messages('snapshot')[0] as { state: ArrayBuffer }).state);
    expect(back.position.z).not.toBeCloseTo(expected.position.z, 0);
  });

  it('refuses a reset start state that fails validation and leaves the car where it is', async () => {
    const h = await loaded();
    h.take();
    await h.send('reset', { runId: 2, start: { ...tinyScenario.start, station: 1e6 } });
    expect(h.messages('error').map((m) => m.code)).toEqual(['invalidScenario']);
    expect(h.messages('snapshot')).toEqual([]);
    expect(h.loop.phase).toBe('waiting');
  });

  it("with recordLimit 'continue', stops recording at the cap and drives on", async () => {
    const h = harness({ maxRecordedSteps: 300 });
    await h.send('init');
    await h.send('loadScenario', {
      scenario: rateCheckScenario(),
      runId: 1,
      recordLimit: 'continue',
    });
    await h.send('start');
    h.run(1000);
    expect(h.loop.phase).toBe('running');
    expect(h.messages('runEnd')).toEqual([]);
    expect(h.messages('replay')).toEqual([]);
    expect(h.messages('snapshot').at(-1)?.step).toBeGreaterThan(900);
    // A reset starts a new run that records again (and continues past the cap again).
    await h.send('reset', { runId: 2 });
    await h.send('start');
    h.run(500);
    expect(h.loop.phase).toBe('running');
    expect(h.messages('error')).toEqual([]);
  });

  it('applies the scenario aid switches when the drill fixes them, the driver’s otherwise', async () => {
    const off = { abs: false, tcs: false, esc: false };
    for (const mayChange of [false, true]) {
      const h = await loaded(scenarioWith((s) => (s.start.driverMayChangeAids = mayChange)));
      await h.send('input', { input: input({ aids: off, throttle: 0.2 }), sampledAtMs: 1 });
      await h.send('start');
      h.run(20);
      const snaps = h.messages('snapshot');
      const state = decodeVehicleState(snaps[snaps.length - 1]?.state as ArrayBuffer);
      expect(state.input.aids).toEqual(mayChange ? off : tinyScenario.start.aids);
      expect(state.input.throttle).toBeCloseTo(0.2, 4);
    }
  });

  it('reports a non-finite state as an internal error and stops the run', async () => {
    let calls = 0;
    const h = harness({
      createWorld: async (scenario) => {
        const world = await createRapierWorld(scenario);
        const ground: GroundQuery = {
          castRay(origin: Vec3, dir: Vec3, max: number, out: GroundHit): boolean {
            const hit = world.ground.castRay(origin, dir, max, out);
            // Corrupt the ground after the settle and a few steps of the run.
            if (++calls > 4 * 3100) out.point.y = Number.NaN;
            return hit;
          },
        };
        return { ground, geometries: world.geometries, free: () => world.free() } as LoopWorld;
      },
    });
    await h.send('init');
    await h.send('loadScenario', { scenario: tinyScenario, runId: 1 });
    await h.send('start');
    h.run(500);
    expect(h.messages('error')).toEqual([
      expect.objectContaining({ code: 'internal', message: expect.stringMatching(/non-finite/) }),
    ]);
    expect(h.loop.phase).toBe('ended');
    expect(h.messages('replay')).toEqual([]);
    // Every snapshot posted before the failure was finite.
    for (const m of h.messages('snapshot')) {
      expect(Number.isFinite(decodeVehicleState(m.state).position.y)).toBe(true);
    }
  });
});

describe('PhysicsLoop: input timing (W16)', () => {
  const START = 50_000;
  /** Steer of the input the step from state `j` to `j + 1` applied, from the replay. */
  const steerAt = (record: ReplayRecord, j: number): number =>
    (inputAtStep(record.inputs, j + 1) as DriverInput).steer;

  /** A started run on the same clock as the main thread's, with a 0.2 s time limit. */
  async function timed(options: Partial<PhysicsLoopOptions> = {}, initFields = {}) {
    const h = harness({ timeOrigin: 0, ...options });
    await h.send('init', { timeOriginMs: 0, ...initFields });
    await h.send('loadScenario', {
      scenario: scenarioWith((s) => (s.run.timeLimit = 0.2)),
      runId: 1,
    });
    await h.send('start');
    return h;
  }

  it('applies an input from its sampling time plus the latency, mapped onto simulation time', async () => {
    const h = await timed({ inputLatencyMs: 40 });
    h.run(12);
    // Sampled at 5 ms of the run, arrived at 12 ms: due at 45 ms.
    await h.send('input', { input: input({ steer: 0.5 }), sampledAtMs: START + 5 });
    h.run(300);
    const record = replayOf(h);
    expect(steerAt(record, 44)).toBe(0);
    expect(steerAt(record, 45)).toBeCloseTo(0.5, 4);
    expect(h.loop.lateInputCount).toBe(0);
    expect(h.messages('runEvent').map((e) => e.kind)).toEqual(['runStart']);
  });

  it('converts the main thread clock with the two time origins', async () => {
    // The main thread's clock reads 300 ms more than the worker's at the same instant.
    const h = await timed({ inputLatencyMs: 10, timeOrigin: 1_000 }, { timeOriginMs: 700 });
    h.run(25);
    await h.send('input', { input: input({ steer: 0.5 }), sampledAtMs: START + 300 + 20 });
    h.run(300);
    const record = replayOf(h);
    expect(steerAt(record, 29)).toBe(0);
    expect(steerAt(record, 30)).toBeCloseTo(0.5, 4);
  });

  it('gives the same steps for the same samples whatever the batching and the timer', async () => {
    const records: ReplayRecord[] = [];
    for (const [frameMs, tick] of [
      [7, 4],
      [33, 17],
    ] as const) {
      const h = await timed({ inputLatencyMs: 40 });
      const samples = Array.from({ length: 50 }, (_, n) => n * 3);
      let sent = 0;
      for (let t = 0; t < 300; t += tick) {
        // Each frame posts every sample taken since the last one.
        if (Math.floor((t + tick) / frameMs) > Math.floor(t / frameMs)) {
          while (sent < samples.length && (samples[sent] as number) <= t) {
            const at = samples[sent] as number;
            await h.send('input', {
              input: input({ steer: Math.sin(at / 20) }),
              sampledAtMs: START + at,
            });
            sent++;
          }
        }
        h.advance(tick);
      }
      expect(h.loop.lateInputCount).toBe(0);
      records.push(replayOf(h));
    }
    expect(records[1]?.inputs).toEqual(records[0]?.inputs);
    expect(records[1]?.end).toEqual(records[0]?.end);
  });

  it('never holds an input past its arrival plus the latency (a time origin 10 s off)', async () => {
    // The main thread claims an origin 10 s later than its real one: every sample would look 10 s
    // in the future and wait that long. The bound applies it at its arrival plus the latency.
    const h = await timed({ inputLatencyMs: 10 }, { timeOriginMs: 10_000 });
    h.run(12);
    await h.send('input', { input: input({ steer: 0.5 }), sampledAtMs: START + 5 });
    h.run(300);
    const record = replayOf(h);
    expect(steerAt(record, 21)).toBe(0);
    expect(steerAt(record, 22)).toBeCloseTo(0.5, 4);
    expect(h.loop.lateInputCount).toBe(0);
  });

  it('applies a late input from the next step, counts it and reports it at the end', async () => {
    const h = await timed({ inputLatencyMs: 4 });
    h.run(20);
    // Due at 5 ms, 15 steps ago.
    await h.send('input', { input: input({ steer: 0.5 }), sampledAtMs: START + 1 });
    h.run(300);
    const record = replayOf(h);
    expect(steerAt(record, 19)).toBe(0);
    expect(steerAt(record, 20)).toBeCloseTo(0.5, 4);
    expect(h.loop.lateInputCount).toBe(1);
    const events = h.messages('runEvent').filter((e) => e.kind !== 'runStart');
    expect(events.length).toBe(1);
    expect(events[0]).toMatchObject({ runId: 1, kind: 'lateInputs', value: 1 });
    expect(events[0]?.time).toBeCloseTo(0.2, 9);
    expect(record.events).toEqual([{ kind: 'lateInputs', time: events[0]?.time, value: 1 }]);
    const types = h.posted.map((p) => p.message.type);
    expect(types.lastIndexOf('runEvent')).toBeLessThan(types.indexOf('runEnd'));
  });

  it('keeps the mapping when the clock drops time to catch up', async () => {
    const h = await timed({ inputLatencyMs: 10 });
    h.run(20);
    // Due at 30 ms of wall time, which a 300 ms stall then drops: the clock runs 100 steps and
    // drops 200 ms (MAX_CATCH_UP_MS), so this input applies late, from the first step it can.
    await h.send('input', { input: input({ steer: 0.3 }), sampledAtMs: START + 20 });
    h.advance(300);
    // Sampled after the stall: due 10 ms after the simulation time of its sampling (120 ms).
    await h.send('input', { input: input({ steer: 0.5 }), sampledAtMs: START + 320 });
    h.run(300);
    const record = replayOf(h);
    expect(steerAt(record, 19)).toBe(0);
    expect(steerAt(record, 20)).toBeCloseTo(0.3, 4);
    expect(steerAt(record, 129)).toBeCloseTo(0.3, 4);
    expect(steerAt(record, 130)).toBeCloseTo(0.5, 4);
    expect(h.loop.lateInputCount).toBe(1);
  });

  it('without the main thread time origin, applies the latest input from the next step', async () => {
    const h = harness({ timeOrigin: 0 });
    await h.send('init');
    await h.send('loadScenario', {
      scenario: scenarioWith((s) => (s.run.timeLimit = 0.2)),
      runId: 1,
    });
    await h.send('start');
    h.run(20);
    await h.send('input', { input: input({ steer: 0.5 }), sampledAtMs: 1 });
    h.run(300);
    const record = replayOf(h);
    expect(steerAt(record, 19)).toBe(0);
    expect(steerAt(record, 20)).toBeCloseTo(0.5, 4);
    expect(h.loop.lateInputCount).toBe(0);
  });

  it('applies the inputs held over a pause from the first step after resume', async () => {
    const h = await timed({ inputLatencyMs: 40 });
    h.run(20);
    await h.send('input', { input: input({ steer: 0.5 }), sampledAtMs: START + 19 });
    await h.send('pause');
    h.run(500);
    await h.send('resume');
    h.run(300);
    const record = replayOf(h);
    expect(steerAt(record, 19)).toBe(0);
    expect(steerAt(record, 20)).toBeCloseTo(0.5, 4);
  });
});

describe('PhysicsLoop: device input, smoothed per step (owner review R45)', () => {
  const START = 50_000;
  const NO_KEYS = {
    steerLeft: false,
    steerRight: false,
    throttle: false,
    brake: false,
    halfPedal: false,
  };
  const AIDS = { abs: true, tcs: true, esc: true };
  const keys = (fields: Partial<typeof NO_KEYS> = {}) => ({ ...NO_KEYS, ...fields });
  const devices = (fields: Record<string, unknown> = {}) => ({
    gamepad: null,
    mouse: null,
    pageActive: true,
    ...fields,
  });
  /** The input the step from state `j` to `j + 1` applied, from the replay. */
  const appliedAt = (record: ReplayRecord, j: number): DriverInput =>
    inputAtStep(record.inputs, j + 1) as DriverInput;

  async function timed(change: (s: Scenario) => void = () => undefined) {
    const h = harness({ timeOrigin: 0, inputLatencyMs: 8 });
    await h.send('init', { timeOriginMs: 0 });
    await h.send('loadScenario', {
      scenario: scenarioWith((s) => {
        s.run.timeLimit = 0.3;
        change(s);
      }),
      runId: 1,
    });
    await h.send('deviceInput', {
      sampledAtMs: START,
      keys: keys(),
      devices: devices(),
      aids: AIDS,
    });
    await h.send('start');
    return h;
  }

  it('applies a key press at its time plus the latency and ramps it per physics step', async () => {
    const h = await timed();
    h.run(10);
    // Pressed at 5 ms, posted at 10 ms: due at 13 ms. The pedal reaches full in 0.5 s (2 per s).
    await h.send('deviceInput', {
      sampledAtMs: START + 5,
      keys: keys({ throttle: true }),
      aids: AIDS,
    });
    h.run(400);
    const record = replayOf(h);
    expect(appliedAt(record, 12).throttle).toBe(0);
    expect(appliedAt(record, 13).throttle).toBeCloseTo(0.002, 4);
    expect(appliedAt(record, 112).throttle).toBeCloseTo(0.2, 4);
    expect(h.loop.lateInputCount).toBe(0);
  });

  it('keeps the keys when a gamepad sample arrives after them', async () => {
    const h = await timed();
    h.run(2);
    await h.send('deviceInput', {
      sampledAtMs: START + 1,
      keys: keys({ brake: true }),
      aids: AIDS,
    });
    // A timer sample taken just after: it carries no keys, so the brake stays held.
    await h.send('deviceInput', { sampledAtMs: START + 2, devices: devices(), aids: AIDS });
    h.run(400);
    const record = replayOf(h);
    expect(appliedAt(record, 9).brake).toBeCloseTo(0.002, 4);
    expect(appliedAt(record, 59).brake).toBeCloseTo(0.102, 4);
  });

  it('narrows the keyboard steering range with the simulated speed', async () => {
    const h = await timed((s) => (s.start.speed = 100 / 3.6));
    h.run(10);
    await h.send('deviceInput', {
      sampledAtMs: START,
      keys: keys({ steerLeft: true }),
      aids: AIDS,
    });
    h.run(100);
    const shown = h.messages('snapshot').at(-1)?.inputDisplay;
    expect(shown?.source).toBe('keyboard');
    // Close to 100 km/h: close to a quarter of full lock.
    expect(shown?.keyboardSteerRange).toBeGreaterThan(0.25);
    expect(shown?.keyboardSteerRange).toBeLessThan(0.3);
    expect(shown?.raw.steer).toBe(shown?.keyboardSteerRange);
  });

  it('posts what the smoothing shows with the snapshots, and nothing for smoothed input', async () => {
    const h = await timed();
    h.run(50);
    const snapshots = h.messages('snapshot');
    // The start-state snapshot comes before the first step.
    expect(snapshots[0]?.inputDisplay).toBeUndefined();
    expect(snapshots.at(-1)?.inputDisplay).toMatchObject({ source: 'keyboard', halfPedal: false });
    expect(snapshots.every((m) => isWorkerToMainMessage(m))).toBe(true);
    await h.send('input', { input: input({ steer: 0.5 }), sampledAtMs: START + 50 });
    h.take();
    h.run(50);
    expect(h.messages('snapshot').every((m) => m.inputDisplay === undefined)).toBe(true);
  });

  it('holds the device state over a pause and restarts the smoothing at resume', async () => {
    const h = await timed();
    h.run(2);
    await h.send('deviceInput', {
      sampledAtMs: START + 1,
      keys: keys({ throttle: true }),
      aids: AIDS,
    });
    h.run(98);
    // Released just before the pause, not yet due: applies from the first step after resume.
    await h.send('deviceInput', { sampledAtMs: START + 99, keys: keys(), aids: AIDS });
    await h.send('pause');
    await h.send('deviceInput', {
      sampledAtMs: START + 200,
      keys: keys({ brake: true }),
      aids: AIDS,
    });
    h.run(500);
    await h.send('resume');
    h.run(300);
    const record = replayOf(h);
    expect(appliedAt(record, 99).throttle).toBeCloseTo(0.182, 4);
    // After resume: throttle released from 0 (restarted), the brake held while paused ramps.
    expect(appliedAt(record, 100).throttle).toBe(0);
    expect(appliedAt(record, 100).brake).toBeCloseTo(0.002, 4);
  });

  it('carries the aid switches the driver selected, unless the drill fixes them', async () => {
    const h = await timed((s) => (s.start.driverMayChangeAids = true));
    const off = { abs: false, tcs: true, esc: false };
    await h.send('deviceInput', { sampledAtMs: START, devices: devices(), aids: off });
    h.run(50);
    expect(appliedAt(replayOfRun(h), 20).aids).toEqual(off);
  });

  /** Ends the run at its time limit and decodes its replay. */
  function replayOfRun(h: Harness): ReplayRecord {
    h.run(400);
    return replayOf(h);
  }
});
