/**
 * The scenario runtime end to end (issue #35): the worker loop with Rapier and the real car, on
 * variants of the tiny scenario, one per end condition. Each run ends with `runEnd`, its replay,
 * and a `RunResult` built from that replay.
 */

import { describe, expect, it } from 'vitest';
import { decodeReplay, type ReplayRecord } from '../coach/replay';
import type { DriverInput, VehicleState } from '../physics/types';
import { tinyScenario } from '../scenarios/examples/tiny';
import { runResult, type RunResult } from '../scenarios/run';
import type { Scenario } from '../scenarios/types';
import { PhysicsLoop, type PhysicsLoopOptions, type RunMonitor } from './loop';
import { PROTOCOL_VERSION, type WorkerToMainMessage } from './protocol';

function scenarioWith(change: (s: Scenario) => void): Scenario {
  const s = structuredClone(tinyScenario);
  s.objects = [];
  s.run.timeLimit = 20;
  change(s);
  return s;
}

const drive = (fields: Partial<DriverInput> = {}): DriverInput => ({
  steer: 0,
  throttle: 0,
  brake: 0,
  handbrake: false,
  aids: { abs: true, tcs: true, esc: true },
  ...fields,
});

interface Run {
  messages: WorkerToMainMessage[];
  record: ReplayRecord;
  result: RunResult;
}

/** Loads `scenario`, holds `input` from the start, and runs until the run ends (at most 30 s). */
async function runScenario(
  scenario: Scenario,
  input: DriverInput = drive(),
  options: Partial<PhysicsLoopOptions> = {},
): Promise<Run> {
  let now = 10_000;
  const messages: WorkerToMainMessage[] = [];
  const loop = new PhysicsLoop({
    now: () => now,
    post: (message) => messages.push(message),
    replayPrecision: 8,
    ...options,
  });
  const send = (type: string, fields: Record<string, unknown> = {}) =>
    loop.handle({ type, v: PROTOCOL_VERSION, ...fields });
  await send('init');
  await send('loadScenario', { scenario, runId: 3 });
  await send('input', { input, sampledAtMs: now });
  await send('start');
  for (let t = 0; t < 30_000 && loop.phase === 'running'; t += 4) {
    now += 4;
    loop.tick();
  }
  const errors = messages.flatMap((m) => (m.type === 'error' ? [m.message] : []));
  expect(errors).toEqual([]);
  expect(loop.phase).toBe('ended');
  const replay = messages.find((m) => m.type === 'replay');
  if (replay?.type !== 'replay') throw new Error('no replay');
  const decoded = decodeReplay(replay.record);
  if (!decoded.ok) throw new Error(decoded.error.message);
  const built = runResult(scenario, decoded.record);
  if (!built.ok) throw new Error(built.message);
  return { messages, record: decoded.record, result: built.result };
}

const lastState = (run: Run): VehicleState => run.record.snapshots.at(-1) as VehicleState;

describe('scenario runtime: each end condition on the tiny scenario', () => {
  it('stopped: braking to a stop from 40 km/h completes the run', async () => {
    const scenario = scenarioWith((s) => {
      s.start.speed = 40 / 3.6;
    });
    const run = await runScenario(scenario, drive({ brake: 0.6 }));
    expect(run.result).toMatchObject({
      scenarioId: 'tiny',
      reason: 'stopped',
      outcome: 'completed',
      endCondition: { index: 0, condition: { kind: 'stopped' } },
    });
    // Below 0.2 m/s for the 1 s hold.
    expect(lastState(run).speed).toBeLessThan(0.2);
    expect(run.result.time).toBeGreaterThan(1);
    const end = run.messages.find((m) => m.type === 'runEnd');
    expect(end).toMatchObject({ runId: 3, reason: 'stopped', step: run.result.step });
  });

  it('crossedLine: coasting over the finish line completes the run', async () => {
    const scenario = scenarioWith((s) => {
      s.start.speed = 15;
      (s.markers[1] as { station: number }).station = 80;
    });
    const run = await runScenario(scenario);
    expect(run.result).toMatchObject({
      reason: 'crossedLine',
      outcome: 'completed',
      endCondition: { index: 1 },
    });
    // The braking line at 50 m, then the finish at 80 m.
    expect(run.result.markersCrossed.map((c) => c.marker)).toEqual(['brakingLine', 'finish']);
    expect(run.result.markersCrossed[1]?.time).toBe(run.result.time);
    // About 75 m at a little under 15 m/s.
    expect(run.result.time).toBeGreaterThan(75 / 15);
    expect(run.result.time).toBeLessThan(6);
  });

  it('leftRoad: a car pointed off the road fails the run once every wheel is off', async () => {
    const scenario = scenarioWith((s) => {
      s.start.speed = 10;
      s.start.relativeHeading = -0.3;
    });
    const run = await runScenario(scenario);
    expect(run.result).toMatchObject({ reason: 'leftRoad', outcome: 'failed' });
    // About (3.5 + 1.75 + half the track and a bit) / sin(0.3) m of travel to clear the edge.
    expect(run.result.time).toBeGreaterThan(1.5);
    expect(run.result.time).toBeLessThan(3);
  });

  it('collision: hitting a stopped car fails the run, naming the object', async () => {
    const scenario = scenarioWith((s) => {
      s.start.speed = 50 / 3.6;
      s.objects = [
        { kind: 'cone', road: 'main', station: 150, offset: -3 },
        { kind: 'stoppedCar', road: 'main', station: 30, offset: 1.75, relativeHeading: 0 },
      ];
    });
    const run = await runScenario(scenario);
    expect(run.result).toMatchObject({
      reason: 'collision',
      outcome: 'failed',
      endCondition: { index: 3 },
      objectsHit: [{ objectIndex: 1, object: 'stoppedCar' }],
    });
    expect(lastState(run).collision).toBe(true);
  });

  it('time limit: a car left at rest fails at the limit, with no end condition', async () => {
    const scenario = scenarioWith((s) => {
      s.run.timeLimit = 0.5;
    });
    const run = await runScenario(scenario);
    expect(run.result).toMatchObject({
      reason: 'timeLimit',
      outcome: 'failed',
      endCondition: null,
      step: 500,
    });
  });

  it('posts runStart first and the recorded events before runEnd', async () => {
    const scenario = scenarioWith((s) => {
      s.start.speed = 15;
      (s.markers[1] as { station: number }).station = 80;
    });
    const run = await runScenario(scenario);
    const types = run.messages.map((m) => (m.type === 'runEvent' ? `runEvent:${m.kind}` : m.type));
    expect(types.indexOf('runEvent:runStart')).toBeLessThan(
      types.indexOf('runEvent:markerCrossed'),
    );
    const tail = types.filter((t) => t !== 'snapshot').slice(-3);
    expect(tail).toEqual(['runEvent:endCondition', 'runEnd', 'replay']);
    // Every event but runStart is in the replay, in the order posted.
    const posted = run.messages.flatMap((m) =>
      m.type === 'runEvent' && m.kind !== 'runStart'
        ? [{ kind: m.kind, time: m.time, value: m.value }]
        : [],
    );
    expect(run.record.events).toEqual(posted);
  });
});

describe('scenario runtime: never acts on the car (Product Rule 1)', () => {
  it('a run with the run rules follows the same trajectory as one without them', async () => {
    // A car that crosses the braking line and drifts into a guard rail, with every rule checking.
    const scenario = scenarioWith((s) => {
      s.start.speed = 60 / 3.6;
      s.start.station = 40;
      s.start.relativeHeading = 0.08;
      s.objects = [
        { kind: 'guardRail', road: 'main', stationStart: 20, stationEnd: 120, offset: 4.5 },
      ];
      s.run.endConditions = [
        { kind: 'stopped', speedThreshold: 0.2, holdTime: 1, outcome: 'completed' },
        { kind: 'crossedLine', marker: 'finish', outcome: 'completed' },
        { kind: 'leftRoad', outcome: 'failed' },
        { kind: 'collision', outcome: 'failed' },
      ];
    });
    const input = drive({ brake: 0.1, steer: 0.02 });
    const withRules = await runScenario(scenario, input);
    expect(withRules.result.reason).toBe('collision');
    expect(withRules.result.markersCrossed.map((c) => c.marker)).toEqual(['brakingLine']);

    // The same run with a monitor that only ends it at the same step.
    const endStep = withRules.result.step;
    const bare = (): RunMonitor => ({
      check: (state) => (state.step >= endStep ? 'timeLimit' : null),
    });
    const without = await runScenario(scenario, input, { createRunMonitor: bare });
    expect(without.record.end.step).toBe(endStep);
    expect(without.record.inputs).toEqual(withRules.record.inputs);
    expect(without.record.snapshots).toEqual(withRules.record.snapshots);
  });
});
