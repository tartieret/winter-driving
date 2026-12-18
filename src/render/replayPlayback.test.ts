import { beforeAll, describe, expect, it } from 'vitest';
import { encodeReplay, decodeReplay, type ReplayRecord } from '../coach/replay';
import type { DriverInput, VehicleState } from '../physics/types';
import { ABS_STOP_ID } from '../scenarios/drill2AbsStop';
import { DRILLS, type DrillEntry } from '../scenarios/drills';
import { runRecordedDrill, type RecordedDrillRun } from '../../tests/validation/harness';
import { circleDriveState } from './devStream';
import { cloneVehicleState } from './interpolation';
import { objectsHitBy, ReplayPlayback, replayFrameAt, snapshotIndexAt } from './replayPlayback';
import { GENERIC_SEDAN_DIMENSIONS } from './sedan';

/** A 60 Hz synthetic recording on a 1 ms step grid. */
function synthetic(seconds: number): VehicleState[] {
  const out: VehicleState[] = [];
  for (let i = 0; i * (1 / 60) <= seconds; i++) {
    const step = Math.round((i * 1000) / 60);
    out.push(circleDriveState(step / 1000, step, GENERIC_SEDAN_DIMENSIONS));
  }
  return out;
}

describe('snapshotIndexAt', () => {
  const snaps = synthetic(1);
  it('finds the last snapshot at or before t', () => {
    expect(snapshotIndexAt(snaps, -1)).toBe(-1);
    expect(snapshotIndexAt(snaps, 0)).toBe(0);
    snaps.forEach((s, i) => {
      expect(snapshotIndexAt(snaps, s.time)).toBe(i);
      expect(snapshotIndexAt(snaps, s.time + 1e-4)).toBe(i);
    });
    expect(snapshotIndexAt(snaps, 99)).toBe(snaps.length - 1);
    expect(snapshotIndexAt([], 0)).toBe(-1);
  });
});

/**
 * Done when of issue #49: "The replay frame at time t matches the snapshot recorded at t". A real
 * drill run (drill 2, braking hard from the start state with ABS), recorded as the worker records
 * it, encoded at the stored precision and decoded as the app decodes it.
 */
describe('a replay plays the recorded snapshots (W6)', () => {
  let run: RecordedDrillRun;
  beforeAll(async () => {
    const drill = DRILLS.get(ABS_STOP_ID) as DrillEntry;
    const brakeHard = {
      reset: () => undefined,
      sample(state: Readonly<VehicleState>, out: DriverInput) {
        out.steer = 0;
        out.throttle = 0;
        out.brake = state.time > 1 ? 1 : 0;
        out.handbrake = false;
        out.aids = { ...drill.scenario.start.aids };
      },
    };
    run = await runRecordedDrill(drill, brakeHard);
  }, 60_000);

  it('shows, at each snapshot time, exactly the snapshot recorded there', () => {
    const snapshots = run.record.snapshots;
    expect(snapshots.length).toBeGreaterThan(60);
    const out = cloneVehicleState(snapshots[0] as VehicleState);
    for (const s of snapshots) expect(replayFrameAt(snapshots, s.time, out)).toEqual(s);
  });

  it('matches the live state of the same step, to the stored precision', () => {
    const playback = new ReplayPlayback(run.record.snapshots);
    for (const s of run.record.snapshots.filter((_, i) => i % 30 === 0)) {
      playback.seek(s.time);
      const frame = playback.frame();
      const live = run.states.find((x) => x.step === s.step) ?? run.states[0];
      if (s.step === 0) continue;
      expect(frame.step).toBe(live?.step);
      expect(frame.position.x).toBeCloseTo(live?.position.x ?? NaN, 3);
      expect(frame.position.z).toBeCloseTo(live?.position.z ?? NaN, 3);
      expect(frame.speed).toBeCloseTo(live?.speed ?? NaN, 4);
    }
  });

  it('blends between snapshots, never past either', () => {
    const snapshots = run.record.snapshots;
    const out = cloneVehicleState(snapshots[0] as VehicleState);
    for (let i = 0; i + 1 < snapshots.length; i += 17) {
      const a = snapshots[i] as VehicleState;
      const b = snapshots[i + 1] as VehicleState;
      const f = replayFrameAt(snapshots, (a.time + b.time) / 2, out);
      expect(f.time).toBeGreaterThan(a.time);
      expect(f.time).toBeLessThan(b.time);
      expect(f.speed).toBeGreaterThanOrEqual(Math.min(a.speed, b.speed) - 1e-9);
      expect(f.speed).toBeLessThanOrEqual(Math.max(a.speed, b.speed) + 1e-9);
    }
  });

  it('never changes the record', () => {
    const before = structuredClone(run.record.snapshots);
    const playback = new ReplayPlayback(run.record.snapshots);
    playback.play();
    for (let i = 0; i < 200; i++) {
      playback.advance(1 / 60);
      playback.frame();
    }
    expect(run.record.snapshots).toEqual(before);
  });
});

describe('replayFrameAt', () => {
  it('clamps to the first and last snapshots', () => {
    const snaps = synthetic(0.5);
    const out = cloneVehicleState(snaps[0] as VehicleState);
    expect(replayFrameAt(snaps, -3, out)).toEqual(snaps[0]);
    expect(replayFrameAt(snaps, 99, out)).toEqual(snaps[snaps.length - 1]);
  });

  it('gives the same frames from an encoded and decoded record', () => {
    const snaps = synthetic(1);
    const last = snaps[snaps.length - 1] as VehicleState;
    const record: ReplayRecord = {
      header: {
        scenarioId: 'x',
        scenarioFormatVersion: DRILLS.drills[0]?.scenario.formatVersion ?? 1,
        physicsStep: 0.001,
        start: (DRILLS.drills[0] as DrillEntry).scenario.start,
      },
      inputs: [{ stepCount: last.step, input: snaps[0]?.input as DriverInput }],
      snapshots: snaps,
      events: [],
      end: { reason: 'timeLimit', time: last.step / 1000, step: last.step },
    };
    const decoded = decodeReplay(encodeReplay(record));
    if (!decoded.ok) throw new Error(decoded.error.message);
    const stored = decoded.record.snapshots;
    const out = cloneVehicleState(stored[0] as VehicleState);
    for (const s of stored) expect(replayFrameAt(stored, s.time, out)).toEqual(s);
  });
});

describe('ReplayPlayback', () => {
  const snaps = synthetic(10);

  it('starts paused at the first snapshot, at real time', () => {
    const p = new ReplayPlayback(snaps);
    expect(p.time).toBe(0);
    expect(p.playing).toBe(false);
    expect(p.speed).toBe(1);
    expect(p.duration).toBeCloseTo(snaps[snaps.length - 1]?.time ?? NaN, 9);
  });

  it('plays at its speed and stops at the end', () => {
    const p = new ReplayPlayback(snaps);
    p.play();
    p.advance(1);
    expect(p.time).toBeCloseTo(1, 9);
    p.setSpeed(0.25);
    p.advance(1);
    expect(p.time).toBeCloseTo(1.25, 9);
    p.setSpeed(0.5);
    p.advance(2);
    expect(p.time).toBeCloseTo(2.25, 9);
    p.setSpeed(1);
    p.advance(100);
    expect(p.time).toBe(p.endTime);
    expect(p.playing).toBe(false);
    // Play at the end starts again from the beginning.
    p.play();
    expect(p.time).toBe(p.startTime);
    expect(p.playing).toBe(true);
  });

  it('does not move while paused', () => {
    const p = new ReplayPlayback(snaps);
    p.advance(1);
    expect(p.time).toBe(0);
  });

  it('seeks within the recording and counts the jumps', () => {
    const p = new ReplayPlayback(snaps);
    p.seek(4.2);
    expect(p.time).toBe(4.2);
    expect(p.jumps).toBe(1);
    p.seek(4.2);
    expect(p.jumps).toBe(1);
    p.seek(-5);
    expect(p.time).toBe(p.startTime);
    p.seek(Number.NaN);
    expect(p.time).toBe(p.startTime);
    p.seek(1e6);
    expect(p.time).toBe(p.endTime);
    expect(p.frame().time).toBe(p.endTime);
  });

  it('needs snapshots', () => {
    expect(() => new ReplayPlayback([])).toThrow(RangeError);
  });
});

describe('objectsHitBy', () => {
  it('lists the cones hit by then, once each', () => {
    const hits = [
      { time: 1, objectIndex: 3 },
      { time: 2, objectIndex: 5 },
      { time: 3, objectIndex: 3 },
    ];
    expect(objectsHitBy(hits, 0.5)).toEqual([]);
    expect(objectsHitBy(hits, 1)).toEqual([3]);
    expect(objectsHitBy(hits, 10)).toEqual([3, 5]);
  });
});
