import { describe, expect, it } from 'vitest';
import type { ReplayEvent, ReplayRecord } from '../coach/replay';
import { tinyScenario } from './examples/tiny';
import { OUTCOME_WITHOUT_CONDITION, RUN_END_REASONS, runResult } from './run';

/** A record of a tiny-scenario run that ended with `reason` after `events`. */
function record(reason: string, events: ReplayEvent[], scenarioId = 'tiny'): ReplayRecord {
  return {
    header: {
      scenarioId,
      scenarioFormatVersion: 1,
      physicsStep: 0.001,
      start: structuredClone(tinyScenario.start),
    },
    inputs: [],
    snapshots: [],
    events,
    end: { reason, time: 4.2, step: 4200 },
  };
}

describe('runResult', () => {
  it('takes the outcome of the end condition named by the endCondition event', () => {
    const built = runResult(
      tinyScenario,
      record('crossedLine', [
        { kind: 'markerCrossed', time: 1, value: 0 },
        { kind: 'collision', time: 2, value: 0 },
        { kind: 'lateInputs', time: 4.2, value: 3 },
        { kind: 'markerCrossed', time: 4.2, value: 1 },
        { kind: 'endCondition', time: 4.2, value: 1 },
      ]),
    );
    expect(built).toEqual({
      ok: true,
      result: {
        scenarioId: 'tiny',
        reason: 'crossedLine',
        outcome: 'completed',
        endCondition: { index: 1, condition: tinyScenario.run.endConditions[1] },
        time: 4.2,
        step: 4200,
        markersCrossed: [
          { marker: 'brakingLine', time: 1 },
          { marker: 'finish', time: 4.2 },
        ],
        objectsHit: [{ objectIndex: 0, object: 'cone', time: 2 }],
        events: expect.any(Array) as unknown,
      },
    });
    if (built.ok) expect(built.result.events).toHaveLength(5);
  });

  it('fails the time limit and the recording cap without an end condition', () => {
    for (const reason of ['timeLimit', 'recordLimit']) {
      const built = runResult(tinyScenario, record(reason, []));
      expect(built.ok && built.result).toMatchObject({
        reason,
        outcome: OUTCOME_WITHOUT_CONDITION,
        endCondition: null,
      });
    }
    expect(OUTCOME_WITHOUT_CONDITION).toBe('failed');
  });

  it('knows every end reason', () => {
    expect(RUN_END_REASONS).toEqual([
      'stopped',
      'crossedLine',
      'leftRoad',
      'collision',
      'timeLimit',
      'recordLimit',
    ]);
  });

  it.each([
    ['another scenario', record('timeLimit', [], 'other'), /scenario "other"/],
    ['an unknown reason', record('teleported', []), /unknown end reason/],
    ['a condition reason without its event', record('collision', []), /without its end condition/],
    [
      'a time limit with an end condition',
      record('timeLimit', [{ kind: 'endCondition', time: 1, value: 0 }]),
      /without its end condition/,
    ],
    [
      'a reason that is not the condition kind',
      record('leftRoad', [{ kind: 'endCondition', time: 1, value: 0 }]),
      /condition 0 is "stopped"/,
    ],
    [
      'two end conditions',
      record('stopped', [
        { kind: 'endCondition', time: 1, value: 0 },
        { kind: 'endCondition', time: 1, value: 0 },
      ]),
      /not one end condition/,
    ],
    [
      'a marker index out of range',
      record('timeLimit', [{ kind: 'markerCrossed', time: 1, value: 2 }]),
      /no marker 2/,
    ],
    [
      'an object index that is not an integer',
      record('timeLimit', [{ kind: 'collision', time: 1, value: 0.5 }]),
      /no object 0.5/,
    ],
    [
      'an end condition without a value',
      record('stopped', [{ kind: 'endCondition', time: 1 }]),
      /not one end condition/,
    ],
  ])('refuses %s', (_name, rec, message) => {
    const built = runResult(tinyScenario, rec);
    expect(built.ok).toBe(false);
    if (!built.ok) expect(built.message).toMatch(message);
  });
});
