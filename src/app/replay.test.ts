import { beforeAll, describe, expect, it } from 'vitest';
import { drillResult, reportDrillPart, type DrillResult } from '../coach/drillResult';
import { telemetryMarkers, type ReferenceInputTrace } from '../coach/telemetry';
import type { DriverInput, VehicleState } from '../physics/types';
import { ABS_STOP_ID } from '../scenarios/drill2AbsStop';
import { DRILLS, type DrillEntry } from '../scenarios/drills';
import { RUN_EVENT } from '../scenarios/run';
import { runRecordedDrill, type RecordedDrillRun } from '../../tests/validation/harness';
import { replaySource } from './replay';

const drill = DRILLS.get(ABS_STOP_ID) as DrillEntry;

describe('replaySource', () => {
  let run: RecordedDrillRun;
  let result: DrillResult;
  beforeAll(async () => {
    run = await runRecordedDrill(drill, {
      reset: () => undefined,
      sample(state: Readonly<VehicleState>, out: DriverInput) {
        out.steer = 0;
        out.throttle = 0;
        out.brake = state.time > 1 ? 1 : 0;
        out.handbrake = false;
        out.aids = { ...drill.scenario.start.aids };
      },
    });
    const part = reportDrillPart(drill, 0, run.record);
    if (!part.ok) throw new Error(part.message);
    result = drillResult(drill, [part.part]);
  }, 60_000);

  it('replays each part driven from its recorded snapshots, with its markers', () => {
    const partId = drill.parts[0]?.id as string;
    const source = replaySource(drill, result, [{ partId, record: run.record }], 'Drill 2');
    expect(source?.title).toBe('Drill 2');
    expect(source?.parts).toHaveLength(1);
    const part = source?.parts[0];
    expect(part?.id).toBe(partId);
    // The very snapshots of the record, not a copy or a re-simulation (W6).
    expect(part?.snapshots).toBe(run.record.snapshots);
    const report = result.parts[0]?.report;
    expect(part?.markers).toEqual(
      telemetryMarkers(report?.events ?? [], report?.result.objectsHit ?? []),
    );
    expect(part?.collisions).toEqual(
      run.record.events
        .filter((e) => e.kind === RUN_EVENT.collision)
        .map((e) => ({ time: e.time, objectIndex: e.value })),
    );
    // Drill 2's own reference trace (#51).
    expect(part?.reference).toBe(drill.parts[0]?.referenceTrace);
    expect(part?.reference?.samples.length).toBeGreaterThan(1);
  });

  it('is null when no part left a record', () => {
    expect(replaySource(drill, result, [], 'Drill 2')).toBeNull();
  });

  it("passes the drill part's reference trace on, or none (#51)", () => {
    const trace: ReferenceInputTrace = {
      note: 'test',
      samples: [{ time: 0, steer: 0, throttle: 0, brake: 0 }],
    };
    const first = drill.parts[0] as DrillEntry['parts'][number];
    const withTrace: DrillEntry = { ...drill, parts: [{ ...first, referenceTrace: trace }] };
    const source = replaySource(
      withTrace,
      result,
      [{ partId: first.id, record: run.record }],
      'Drill 2',
    );
    expect(source?.parts[0]?.reference).toBe(trace);
    const bare: DrillEntry['parts'][number] = { id: first.id, start: first.start };
    const without = replaySource(
      { ...drill, parts: [bare] },
      result,
      [{ partId: first.id, record: run.record }],
      'Drill 2',
    );
    expect(without?.parts[0]?.reference).toBeNull();
  });
});
