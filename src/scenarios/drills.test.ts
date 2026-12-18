import { describe, expect, it } from 'vitest';
import { createDrillRegistry, DRILLS, successCriteria } from './drills';
import { tinyScenario } from './examples/tiny';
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

  it('holds the drills of the app, each a validated drill', () => {
    expect(DRILLS.drills.length).toBeGreaterThan(0);
    for (const drill of DRILLS.drills) expect(drill.scenario.kind).toBe('drill');
  });
});
