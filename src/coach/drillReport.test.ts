import { describe, expect, it } from 'vitest';
import { createVehicleState } from '../physics/vehicle';
import { tinyScenario } from '../scenarios/examples/tiny';
import { encodeInto, ReplayRecorder } from '../worker/recorder';
import { STATE_SLOT_COUNT } from '../worker/stateCodec';
import { drillRunReport } from './drillReport';
import { decodeReplay } from './replay';

/** A short run of the tiny drill that the time limit ended: 0.1 s at rest, no input. */
function timedOut(scenarioId = tinyScenario.id): ArrayBuffer {
  const recorder = new ReplayRecorder({
    scenarioId,
    scenarioFormatVersion: tinyScenario.formatVersion,
    physicsStep: 0.001,
    start: tinyScenario.start,
  });
  const slots = new Float64Array(STATE_SLOT_COUNT);
  const state = createVehicleState();
  recorder.recordSnapshot(encodeInto(state, slots));
  for (let k = 1; k <= 100; k++) {
    recorder.recordInput({
      steer: 0,
      throttle: 0,
      brake: 0,
      handbrake: false,
      aids: { abs: true, tcs: true, esc: true },
    });
  }
  state.step = 100;
  state.time = 0.1;
  recorder.recordSnapshot(encodeInto(state, slots));
  return recorder.finish('timeLimit', 0.1);
}

const tiny = { scenario: tinyScenario, scoreOptions: {} };

describe('drill run report', () => {
  it('builds the result, events, score and feedback from the encoded replay', () => {
    const built = drillRunReport(tiny, timedOut());
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    const { result, events, score, feedback } = built.report;
    expect(result).toMatchObject({ scenarioId: 'tiny', reason: 'timeLimit', outcome: 'failed' });
    expect(events).toEqual([]);
    expect(score.outcome).toBe('failed');
    expect(feedback.map((l) => l.key)).toContain('components.failed');
  });

  it('gives the same report from the decoded record', () => {
    const buffer = timedOut();
    const decoded = decodeReplay(buffer.slice(0));
    if (!decoded.ok) throw new Error(decoded.error.message);
    expect(drillRunReport(tiny, decoded.record)).toEqual(drillRunReport(tiny, buffer));
  });

  it("uses the drill's scoring options", () => {
    const weights = {
      technique: 0,
      prevention: 0,
      reactionTime: 0,
      smoothness: 0,
      overcorrection: 0,
      outcome: 100,
    };
    const built = drillRunReport({ ...tiny, scoreOptions: { weights } }, timedOut());
    expect(built.ok && built.report.score.total).toBe(0);
  });

  it("words the checks for the drill's ABS setting (drill 1 with ABS on, drill 3 off)", () => {
    // The tiny run never brakes, so the no-locked-wheel check scores 0 and gets its line.
    const withCheck = (abs: boolean) => ({
      scenario: {
        ...tinyScenario,
        start: { ...tinyScenario.start, aids: { ...tinyScenario.start.aids, abs } },
        scoring: {
          ...(tinyScenario.scoring as NonNullable<typeof tinyScenario.scoring>),
          techniqueChecks: ['progressiveBraking' as const],
        },
      },
      scoreOptions: {},
    });
    const keys = (abs: boolean) => {
      const built = drillRunReport(withCheck(abs), timedOut());
      return built.ok ? built.report.feedback.map((l) => l.key) : [];
    };
    expect(keys(true)).toContain('checksWithAbs.progressiveBraking');
    expect(keys(true)).not.toContain('checks.progressiveBraking');
    expect(keys(false)).toContain('checks.progressiveBraking');
  });

  it('fails on a record that does not decode, of another scenario, or of free drive', () => {
    expect(drillRunReport(tiny, new ArrayBuffer(8)).ok).toBe(false);
    expect(drillRunReport(tiny, timedOut('other')).ok).toBe(false);
    const free = { ...tinyScenario, kind: 'freeDrive' as const, scoring: null };
    expect(drillRunReport({ scenario: free, scoreOptions: {} }, timedOut()).ok).toBe(false);
  });
});
