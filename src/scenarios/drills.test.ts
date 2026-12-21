import { describe, expect, it } from 'vitest';
import { DRILL_FAILED_TOTAL_CAP } from '../coach/score';
import { FEEL_THE_GRIP_ID, FEEL_THE_GRIP_REFERENCE_STOP } from './drill1FeelTheGrip';
import {
  createDrillRegistry,
  DRILLS,
  SINGLE_PART_ID,
  successCriteria,
  withReferenceTraces,
  type DrillPart,
} from './drills';
import { tinyScenario } from './examples/tiny';
import { TRAINING_STARTS } from './trainingArea';
import type { Scenario } from './types';

const clone = (change: (s: Scenario) => void = () => undefined): Scenario => {
  const s = structuredClone(tinyScenario);
  change(s);
  return s;
};

describe('drill registry', () => {
  it('lists drills in order with their title key and success criteria', () => {
    const second = clone((s) => (s.id = 'second'));
    const registry = createDrillRegistry([
      { scenario: clone(), titleKey: 'feelTheGrip' },
      { scenario: second, titleKey: 'absStop' },
    ]);
    expect(registry.drills.map((d) => [d.id, d.titleKey])).toEqual([
      ['tiny', 'feelTheGrip'],
      ['second', 'absStop'],
    ]);
    expect(registry.get('second')?.scenario).toEqual(second);
    expect(registry.get('missing')).toBeUndefined();
    expect(registry.get('tiny')?.successCriteria).toEqual(successCriteria(tinyScenario));
  });

  it('keeps a validated copy, not the source object', () => {
    const source = clone();
    const entry = createDrillRegistry([{ scenario: source, titleKey: 'absStop' }]).get('tiny');
    source.start.speed = 30;
    expect(entry?.scenario.start.speed).toBe(0);
  });

  it('reads the success criteria off the run rules and scoring hooks', () => {
    expect(successCriteria(tinyScenario)).toEqual({
      completeWhen: [
        { kind: 'stopped', speedThreshold: 0.2, holdTime: 1, outcome: 'completed' },
        { kind: 'crossedLine', marker: 'finish', outcome: 'completed' },
      ],
      failWhen: [
        { kind: 'leftRoad', outcome: 'failed' },
        { kind: 'collision', outcome: 'failed' },
      ],
      timeLimit: 60,
      safeSpeed: 50 / 3.6,
      safeSpeedZone: { road: 'main', stationStart: 40, stationEnd: 50 },
      techniqueChecks: ['pressAndHoldWithAbs', 'noAbsPumping'],
    });
  });

  it('refuses an invalid scenario, free drive and a repeated id', () => {
    expect(() =>
      createDrillRegistry([{ scenario: clone((s) => (s.start.speed = -1)), titleKey: 'absStop' }]),
    ).toThrow(/drill "tiny": .*start\.speed/);
    const free = clone((s) => {
      s.kind = 'freeDrive';
      s.scoring = null;
      s.run = { timeLimit: null, endConditions: [] };
    });
    expect(() => createDrillRegistry([{ scenario: free, titleKey: 'absStop' }])).toThrow(
      /not a drill/,
    );
    expect(() =>
      createDrillRegistry([
        { scenario: clone(), titleKey: 'absStop' },
        { scenario: clone(), titleKey: 'absStop' },
      ]),
    ).toThrow(/listed twice/);
  });

  it('gives a drill that lists no parts one part, from its start, and the default scoring', () => {
    const entry = createDrillRegistry([{ scenario: clone(), titleKey: 'absStop' }]).get('tiny');
    expect(entry?.parts).toEqual([{ id: SINGLE_PART_ID, start: tinyScenario.start }]);
    // The default scoring, with the failed-run cap of every drill (owner-review R51).
    expect(entry?.scoreOptions).toEqual({ failedTotalCap: DRILL_FAILED_TOTAL_CAP });
  });

  it('caps a failed run of every registered drill at the same total (owner-review R51)', () => {
    expect(DRILL_FAILED_TOTAL_CAP).toBe(60);
    expect(DRILLS.drills.length).toBe(7);
    for (const drill of DRILLS.drills) {
      expect(drill.scoreOptions.failedTotalCap, drill.id).toBe(DRILL_FAILED_TOTAL_CAP);
    }
    // A source may still set its own (none does).
    const own = createDrillRegistry([
      { scenario: clone(), titleKey: 'absStop', scoreOptions: { failedTotalCap: 40 } },
    ]).get('tiny');
    expect(own?.scoreOptions.failedTotalCap).toBe(40);
  });

  it("starts a drill of several parts from its first part's start, and checks every part", () => {
    const second = { ...tinyScenario.start, offset: 1, speed: 10 };
    const entry = createDrillRegistry([
      {
        scenario: clone(),
        titleKey: 'feelTheGrip',
        parts: [
          { id: 'a', start: { ...tinyScenario.start, speed: 5 } },
          { id: 'b', start: second, stoppingDistanceReference: 20 },
        ],
        scoreOptions: { calibration: { wheelLockSlip: 0.9 } },
      },
    ]).get('tiny');
    expect(entry?.scenario.start.speed).toBe(5);
    expect(entry?.parts.map((p) => p.id)).toEqual(['a', 'b']);
    expect(entry?.parts[1]).toEqual({ id: 'b', start: second, stoppingDistanceReference: 20 });
    expect(entry?.scoreOptions).toEqual({
      failedTotalCap: DRILL_FAILED_TOTAL_CAP,
      calibration: { wheelLockSlip: 0.9 },
    });

    const withParts = (parts: readonly DrillPart[]) => () =>
      createDrillRegistry([{ scenario: clone(), titleKey: 'feelTheGrip', parts }]);
    expect(withParts([])).toThrow(/no parts/);
    const start = tinyScenario.start;
    expect(
      withParts([
        { id: 'a', start },
        { id: 'a', start },
      ]),
    ).toThrow(/listed twice/);
    expect(
      withParts([
        { id: 'a', start },
        { id: 'b', start: { ...start, speed: -1 } },
      ]),
    ).toThrow(/part "b": .*start\.speed/);
    expect(withParts([{ id: 'a', start, stoppingDistanceReference: 0 }])).toThrow(/reference/);
    // A part's stop line must be one of the scenario's markers (issue #167).
    expect(withParts([{ id: 'a', start, stopLine: 'no-such-line' }])).toThrow(/stop line/);
  });

  it('lists drill 1: the same stop on the dry strip, then on the snow beside it', () => {
    const drill = DRILLS.get(FEEL_THE_GRIP_ID);
    expect(drill?.titleKey).toBe('feelTheGrip');
    expect(drill?.scenario.kind).toBe('drill');
    expect(drill?.parts.map((p) => [p.id, p.start, p.stoppingDistanceReference])).toEqual([
      ['dry', TRAINING_STARTS.drill1Dry, FEEL_THE_GRIP_REFERENCE_STOP.dry],
      ['snow', TRAINING_STARTS.drill1Snow, FEEL_THE_GRIP_REFERENCE_STOP.snow],
    ]);
    expect(drill?.scenario.start).toEqual(TRAINING_STARTS.drill1Dry);
    // V1's upper bound (48 m from 100 km/h) at 50 km/h, and V2's (33 m).
    expect(FEEL_THE_GRIP_REFERENCE_STOP.dry).toBeCloseTo(12, 9);
    expect(drill?.successCriteria.completeWhen.map((c) => c.kind)).toEqual(['stopped']);
    expect(drill?.successCriteria.failWhen.map((c) => c.kind)).toEqual(['leftRoad', 'collision']);
    expect(drill?.successCriteria.techniqueChecks).toEqual(['progressiveBraking']);
  });

  it('lists the drills whose scenarios have landed', () => {
    expect(DRILLS.get(FEEL_THE_GRIP_ID)?.titleKey).toBe('feelTheGrip');
    expect(DRILLS.get('drill-2-abs-stop')?.titleKey).toBe('absStop');
  });

  it('joins each part to its reference trace, and refuses a trace for no part or a bad one', () => {
    const trace = {
      note: 'test',
      samples: [
        { time: 0, steer: 0, throttle: 0.2, brake: 0 },
        { time: 1, steer: 0.1, throttle: 0, brake: 1 },
      ],
    };
    const one = withReferenceTraces({ scenario: clone(), titleKey: 'absStop' }, { run: trace });
    const entry = createDrillRegistry([one]).get('tiny');
    expect(entry?.parts.map((p) => [p.id, p.start, p.referenceTrace])).toEqual([
      [SINGLE_PART_ID, tinyScenario.start, trace],
    ]);
    // No traces: the source unchanged.
    const plain = { scenario: clone(), titleKey: 'absStop' } as const;
    expect(withReferenceTraces(plain, undefined)).toBe(plain);
    expect(() =>
      withReferenceTraces({ scenario: clone(), titleKey: 'absStop' }, { other: trace }),
    ).toThrow(/no part "other"/);
    const bad = { ...trace, samples: [trace.samples[1], trace.samples[0]] } as typeof trace;
    const badSource = withReferenceTraces({ scenario: clone(), titleKey: 'absStop' }, { run: bad });
    expect(() => createDrillRegistry([badSource])).toThrow(/reference trace/);
  });

  it('gives every part of drills 1 to 7 its reference trace (issue #51)', () => {
    expect(DRILLS.drills).toHaveLength(7);
    for (const drill of DRILLS.drills) {
      for (const part of drill.parts) {
        expect(part.referenceTrace?.samples.length, `${drill.id}.${part.id}`).toBeGreaterThan(1);
      }
    }
    expect(DRILLS.get(FEEL_THE_GRIP_ID)?.parts.map((p) => p.id)).toEqual(['dry', 'snow']);
  });
});
